//! Raft Together voice chat.
//!
//! Microphone audio travels over the SAME room connection the game already uses —
//! the relay WebSocket (port 443) or the WebRTC data channel — as small binary
//! frames, star-routed through the host. That is deliberate: WebRTC *media* needs
//! UDP or a TURN relay, which college/office wifi blocks, while this path is the
//! one that already carries the game on every network.
//!
//! Pipeline:  mic → AudioContext → ScriptProcessor → resample to 16 kHz mono
//!            → 40 ms int16 frames (with a silence gate) → conn.sendVoice()
//! Playback:  frames → schedule on the audio clock ~80 ms ahead (jitter buffer)
//!            → destination. Late frames insert silence, clock drift is re-synced.
//!
//! Frame layout: [0x56][flags u8][seq u32 LE][int16 PCM little-endian …]
(function (global) {
  'use strict';

  var RATE = 16000;            // 16 kHz mono: speech-grade, 32 KB/s per stream
  var FRAME = 640;             // 40 ms per packet
  var HDR = 6;                 // magic + flags + seq
  var MAGIC = 0x56;
  var VAD_GATE = 0.004;        // peak below this = silence: don't spend bandwidth
  var LEAD = 0.08;             // schedule playout 80 ms ahead to absorb jitter
  var MAX_SCHEDULE_AHEAD = 0.5;

  var ctx = null;
  var capNode = null, capGain = null, outGain = null, sink = null;
  var micStream = null;
  var active = false;          // capture pipeline running
  var muted = false;
  var micVol = 1, outVol = 0.8;

  var conns = new Set();       // room connections we are attached to
  var playback = new Map();    // conn -> { gain, nextStart }
  var res = { pos: 0, prev: 0 };
  var pending = new Int16Array(FRAME), pendingCount = 0, pendingPeak = 0;
  var seq = 0;
  var gestureBound = false;

  var stats = { sent: 0, received: 0, played: 0 };

  // ------------------------------------------------------------------ context
  function bindGesture() {
    if (gestureBound || !global.document) return;
    gestureBound = true;
    var resume = function () {
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(function () {});
    };
    ['pointerdown', 'keydown', 'touchstart'].forEach(function (name) {
      global.document.addEventListener(name, resume, { passive: true });
    });
  }

  function ensureCtx() {
    var A = global.AudioContext || global.webkitAudioContext;
    if (!A) throw { name: 'NotSupportedError', message: 'Web Audio is not available.' };
    if (!ctx || ctx.state === 'closed') {
      ctx = new A();
      outGain = ctx.createGain();
      outGain.gain.value = outVol;
      outGain.connect(ctx.destination);
      playback.clear(); // per-connection audio nodes belonged to the old context
      bindGesture();
    }
    if (ctx.state === 'suspended') ctx.resume().catch(function () {});
    return ctx;
  }

  // ------------------------------------------------------------------ capture
  function resampleBlock(block) {
    // Linear resampler with carry-over state so frames stay continuous across blocks.
    var step = ctx.sampleRate / RATE;
    var out = [];
    var p = res.pos;
    var n = block.length;
    while (p < n - 1) {
      var i = Math.floor(p);
      var a, b, f;
      if (i > 0) { a = block[i]; b = block[i + 1]; f = p - i; }
      else { a = res.prev; b = block[0]; f = p + 1; } // p in [-1,0): between prev and block[0]
      out.push(a + (b - a) * f);
      p += step;
    }
    if (n > 0) res.prev = block[n - 1];
    res.pos = p - n;
    return out;
  }

  function flushFrame(send) {
    if (pendingCount < FRAME) return;
    if (!muted && pendingPeak >= VAD_GATE) {
      var buf = new ArrayBuffer(HDR + FRAME * 2);
      var view = new DataView(buf);
      var u8 = new Uint8Array(buf);
      u8[0] = MAGIC;
      u8[1] = 0;
      view.setUint32(2, seq >>> 0, true);
      seq = (seq + 1) >>> 0;
      var pcm = new Int16Array(buf, HDR, FRAME);
      pcm.set(pending.subarray(0, FRAME));
      send(buf);
    }
    pendingCount = 0;
    pendingPeak = 0;
  }

  function sendFrame(buf) {
    conns.forEach(function (c) {
      if (typeof c.sendVoice === 'function' && c.open !== false) c.sendVoice(buf);
    });
    stats.sent++;
  }

  function onCapture(event) {
    if (!active || muted) return;
    var block = event.inputBuffer.getChannelData(0);
    var samples = resampleBlock(block);
    for (var k = 0; k < samples.length; k++) {
      var s = samples[k];
      if (s > 1) s = 1; else if (s < -1) s = -1;
      var peak = s < 0 ? -s : s;
      if (peak > pendingPeak) pendingPeak = peak;
      pending[pendingCount++] = s < 0 ? (s * 0x8000) | 0 : (s * 0x7FFF) | 0;
      if (pendingCount >= FRAME) flushFrame(sendFrame);
    }
  }

  // ------------------------------------------------------------------ playback
  function onVoiceFrame(conn, buf) {
    if (!buf || buf.byteLength < HDR + 2) return;
    if (new Uint8Array(buf, 0, 1)[0] !== MAGIC) return;
    stats.received++;
    try {
      ensureCtx();
    } catch (error) {
      return;
    }
    if (!ctx || ctx.state !== 'running') return; // suspended: drop, a gesture will resume us

    var st = playback.get(conn);
    if (!st) {
      st = { gain: ctx.createGain(), nextStart: 0 };
      st.gain.gain.value = 1;
      st.gain.connect(outGain);
      playback.set(conn, st);
    }

    var pcm = new Int16Array(buf, HDR, (buf.byteLength - HDR) >> 1);
    var data = new Float32Array(pcm.length);
    for (var i = 0; i < pcm.length; i++) data[i] = pcm[i] / 32768;

    var audioBuf = ctx.createBuffer(1, data.length, RATE);
    audioBuf.getChannelData(0).set(data);

    var source = ctx.createBufferSource();
    source.buffer = audioBuf;
    source.connect(st.gain);

    var now = ctx.currentTime;
    // Drift guards: a sender on a different clock slowly walks our queue either
    // way. Re-sync instead of letting latency creep or gaps accumulate.
    if (st.nextStart < now - 0.2 || st.nextStart > now + MAX_SCHEDULE_AHEAD) {
      st.nextStart = now + LEAD;
    }
    var start = Math.max(st.nextStart, now + LEAD);
    source.start(start);
    st.nextStart = start + data.length / RATE;
    stats.played++;
  }

  // ------------------------------------------------------------------ public
  function attach(conn) {
    if (!conn || conns.has(conn)) return;
    conns.add(conn);
    if (typeof conn.on !== 'function') return;
    if (typeof conn.sendVoice === 'function') {
      conn.on('voice', function (buf) { onVoiceFrame(conn, buf); });
    } else {
      // Real PeerJS DataConnection (no native voice hook): watch 'data' and pull
      // voice frames out; the game's own data handler ignores binary it can't read.
      conn.on('data', function (d) {
        if (d instanceof ArrayBuffer) onVoiceFrame(conn, d);
      });
    }
  }

  function detach(conn) {
    conns.delete(conn);
    playback.delete(conn);
  }

  function start() {
    if (active) return Promise.resolve();
    if (!global.navigator || !global.navigator.mediaDevices || !global.navigator.mediaDevices.getUserMedia) {
      return Promise.reject({ name: 'NotSupportedError', message: 'Microphone capture is not supported in this browser.' });
    }
    return global.navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    }).then(function (stream) {
      ensureCtx();
      micStream = stream;
      capGain = ctx.createGain();
      capGain.gain.value = muted ? 0 : micVol;
      var source = ctx.createMediaStreamSource(stream);
      // ScriptProcessor is deprecated but universally supported, including on the
      // older laptops this game must run on — AudioWorklet is not everywhere yet.
      capNode = ctx.createScriptProcessor(2048, 1, 1);
      capNode.onaudioprocess = onCapture;
      sink = ctx.createGain();
      sink.gain.value = 0;
      source.connect(capGain);
      capGain.connect(capNode);
      capNode.connect(sink);
      sink.connect(ctx.destination); // required so the processor is pulled
      res = { pos: 0, prev: 0 };
      pendingCount = 0;
      pendingPeak = 0;
      active = true;
      if (ctx.state === 'suspended') ctx.resume().catch(function () {});
    });
  }

  function stop() {
    active = false;
    if (micStream) {
      micStream.getTracks().forEach(function (t) { t.stop(); });
      micStream = null;
    }
    try { capNode && capNode.disconnect(); } catch (error) { /* ignore */ }
    try { capGain && capGain.disconnect(); } catch (error) { /* ignore */ }
    try { sink && sink.disconnect(); } catch (error) { /* ignore */ }
    if (capNode) { capNode.onaudioprocess = null; }
    capNode = null; capGain = null; sink = null;
    playback.clear();
    var old = ctx;
    ctx = null; outGain = null;
    if (old) old.close().catch(function () {});
  }

  function setMuted(value) {
    muted = !!value;
    if (capGain && ctx) capGain.gain.setTargetAtTime(muted ? 0 : micVol, ctx.currentTime, 0.025);
  }

  function setMicVolume(value) {
    micVol = typeof value === 'number' ? value : 1;
    if (capGain && ctx && !muted) capGain.gain.setTargetAtTime(micVol, ctx.currentTime, 0.025);
  }

  function setVolume(value) {
    outVol = typeof value === 'number' ? value : 0.8;
    if (outGain) outGain.gain.value = outVol;
  }

  global.Voice = {
    start: start,
    stop: stop,
    setMuted: setMuted,
    setMicVolume: setMicVolume,
    setVolume: setVolume,
    attach: attach,
    detach: detach,
    stats: stats,
    get active() { return active; },
    get muted() { return muted; },
  };
})(window);
