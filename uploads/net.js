//! Raft Together network layer.
//!
//! Two transports, picked automatically:
//!
//!   1. relay  -- one WebSocket per player to our own server (port 443, path /relay).
//!                Works on college/office/hotel wifi because it is the same channel
//!                that normal HTTPS browsing uses. Host state is forwarded by the server.
//!   2. peerjs -- the original WebRTC path, used when no relay endpoint is configured.
//!
//! The shim below exposes the small slice of the PeerJS API the game already calls --
//! new P(id, opts), peer.on('open'|'connection'|'error'|'disconnected'), peer.connect(),
//! peer.destroy(), peer.id, conn.on('open'|'data'|'close'|'error'), conn.send(), conn.open,
//! conn.close() -- so game code needs no rewrite. Binary is passed straight through.
(function (global) {
  'use strict';

  var PROTOCOL = 'rivercade-toot-v1-';
  var RELAY_PATH = '/relay';
  var HELLO_TIMEOUT = 12000;
  var CONNECT_TIMEOUT = 16000;

  // An explicit relay URL wins; otherwise a same-origin /relay is used whenever the page
  // is served over http(s) -- i.e. on Vercel/any host running server/relay.mjs.
  function relayEndpoint() {
    var meta = document.querySelector('meta[name="raft-relay-url"]');
    var configured = (meta && meta.content || '').trim();
    if (configured === 'off' || configured === 'none') return '';
    if (configured) return configured;
    var viaQuery = new URLSearchParams(location.search).get('relay');
    if (viaQuery) return viaQuery === 'off' ? '' : viaQuery;
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return '';
    return (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + RELAY_PATH;
  }

  // --------------------------------------------------------------- emitter
  function Events() { this._h = {}; }
  Events.prototype.on = function (name, fn) {
    (this._h[name] || (this._h[name] = [])).push(fn);
    return this;
  };
  Events.prototype.emit = function (name, a, b) {
    var list = this._h[name];
    if (!list) return;
    for (var i = 0; i < list.length; i++) {
      try { list[i](a, b); } catch (error) { console.error('[net] handler', name, error); }
    }
  };


  /**
   * PeerJS delivers objects for JSON payloads and an ArrayBuffer for binary ones. Mirror
   * that exactly -- the game's handlers do `typeof d !== 'object'` checks, so a raw JSON
   * string would be silently dropped.
   */
  function emitData(conn, data) {
    if (!conn || conn._closed) return;
    if (typeof data === 'string') {
      var parsed;
      try { parsed = JSON.parse(data); } catch (error) { return; }
      if (!parsed || typeof parsed !== 'object') return;
      conn.emit('data', parsed);
      return;
    }
    if (data instanceof ArrayBuffer) {
      if (isVoiceFrame(data)) { conn.emit('voice', data); return; }
      conn.emit('data', data);
      return;
    }
    if (ArrayBuffer.isView(data)) {
      var copy = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      if (isVoiceFrame(copy)) { conn.emit('voice', copy); return; }
      conn.emit('data', copy);
      return;
    }
    if (typeof data === 'object' && data !== null) conn.emit('data', data);
  }

  /** Voice packets: [0x56][flags u8][seq u32 LE][int16 PCM …]. See voice.js. */
  var VOICE_MAGIC = 0x56;
  function isVoiceFrame(buf) {
    return !!buf && buf.byteLength >= 8 && new Uint8Array(buf, 0, 1)[0] === VOICE_MAGIC;
  }

  // --------------------------------------------------------------- connection
  // Mirrors the PeerJS DataConnection surface. `open` is a boolean property there and a
  // method on the real object, so we expose it as a getter-backed boolean and keep the
  // internal test elsewhere in the game (c?.open is truthy only once connected).
  function RelayConnection(opts) {
    Events.call(this);
    this.peer = opts.peer || '';
    this.label = opts.label || 'rivercade-v1';
    this.metadata = opts.metadata || {};
    this.reliable = true;
    this.open = false;
    this.remoteId = opts.remoteId || '';
    this._socket = null;
    this._queue = [];
    this._closed = false;
    this._timer = opts.autoConnect === false ? 0 : setTimeout(this._connect.bind(this), 0);
  }
  RelayConnection.prototype = Object.create(Events.prototype);

  RelayConnection.prototype._socketUrl = function () {
    var base = relayEndpoint();
    if (!base) throw new Error('No relay endpoint');
    return base + (base.indexOf('?') === -1 ? '?' : '&') + 'room=' + encodeURIComponent(this.peer) +
      '&role=' + (this._role || 'guest') + '&code=' + encodeURIComponent(this._code || '');
  };

  RelayConnection.prototype._connect = function () { /* replaced by RelayPeer */ };

  RelayConnection.prototype.send = function (data) {
    if (this._closed) return;
    if (!this.open) {
      // Queue small game packets while a reconnect is in flight; drop anything huge
      // so a long outage can never grow the queue without bound.
      if (this._queue.length < 256) this._queue.push(data);
      return;
    }
    this._flush(data);
  };

  /**
   * Send one binary voice frame. Voice is never queued: a dropped40 ms frame is
   * silence, a stale one is a stutter. On the host side each guest connection names
   * its target with a voice-route tag first (the relay pairs tag+frame in order).
   */
  RelayConnection.prototype.sendVoice = function (data) {
    if (this._closed || !this.open) return;
    try {
      if (this._peer && this._peer._socket) {
        this._peer._socket.send(JSON.stringify({ type: 'voice-route', to: this.remoteId }));
        this._peer._socket.send(data);
      } else if (this._socket) {
        this._socket.send(data);
      }
    } catch (error) { /* connection hiccup: drop the frame */ }
  };

  RelayConnection.prototype._flush = function (data) {
    try {
      if (typeof data === 'string') this._socket.send(data);
      else if (data instanceof ArrayBuffer) this._socket.send(data);
      else if (ArrayBuffer.isView(data)) this._socket.send(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
      else this._socket.send(JSON.stringify(data));
    } catch (error) {
      this.emit('error', error);
    }
  };

  /** Server told us this side is gone; emit close once. */
  RelayConnection.prototype._remoteClose = function () {
    if (this._closed) return;
    this._closed = true;
    this.open = false;
    clearTimeout(this._timer);
    this.emit('close');
  };

  RelayConnection.prototype._remoteClose = RelayConnection.prototype._remoteClose;

  RelayConnection.prototype.close = function () {
    if (this._closed) return;
    this._closed = true;
    this.open = false;
    clearTimeout(this._timer);
    try { this._socket && this._socket.close(); } catch (error) { /* ignore */ }
    this.emit('close');
  };

  // --------------------------------------------------------------- peer
  function RelayPeer(id, opts) {
    Events.call(this);
    // PeerJS allows `new Peer(options)` with no id — the game's joinRoom and
    // quickMatch both construct it that way. Detect the options-in-id-position form
    // or the id becomes an object and everything downstream (id.indexOf) throws.
    if (id && typeof id === 'object') { opts = id; id = undefined; }
    this.id = id || '';
    this._opts = opts || {};
    this._role = 'guest';
    this._code = '';
    this._destroyed = false;
    this._conns = [];
    this._hostConn = null;
    this._socket = null;
    this._socketOpen = false;
    this._queue = [];
    this._meta = {};
    this._opened = false;        // peer 'open' has been emitted (host room established)
    this._reopenTries = 0;
    this._reopenTimer = 0;
    this._discNoted = false;     // 'disconnected' emitted for the current outage
    this._failed = false;        // reopen attempts exhausted
    var self = this;
    // Announce asynchronously so callers can attach listeners first (PeerJS behaviour).
    setTimeout(function () { self._boot(); }, 0);
  }
  RelayPeer.prototype = Object.create(Events.prototype);

  /** createRoom(): a peer with an id becomes the relay room host. */
  RelayPeer.prototype._boot = function () {
    if (this._destroyed) return;
    if (!relayEndpoint()) { this._fallback(); return; }
    if (this.id) {
      this._role = 'host';
      this._code = this.id.indexOf(PROTOCOL) === 0 ? this.id.slice(PROTOCOL.length) : this.id;
      this._openHost();
      return;
    }
    // Guest (no id): mirror PeerJS and announce immediately so the game's
    // `peer.on('open', … connect(…) …)` sequence proceeds. This id is only our local
    // pid for the lobby; the room connection itself is made by connect().
    // (Without this the guest never emitted 'open' and every room-code join hung
    //  until the game's timeout — the "can't join" bug.)
    this.id = 'R' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    var self = this;
    setTimeout(function () {
      if (self._destroyed || self._opened) return;
      self._opened = true;
      self.emit('open', self.id);
    }, 0);
  };

  RelayPeer.prototype._fallback = function () {
    // Relay not configured/reachable -> hand the role back to PeerJS untouched.
    var self = this;
    loadPeerConstructor().then(function (P) {
      if (self._destroyed) return;
      var real = new P(self.id, self._opts);
      self._real = real;
      real.on('open', function (peerId) { self.id = peerId; self._opened = true; self.emit('open', peerId); });
      real.on('connection', function (c) { self._conns.push(c); self.emit('connection', c); });
      real.on('call', function (call) { self.emit('call', call); });
      real.on('error', function (e) { self.emit('error', e); });
      real.on('disconnected', function () { self.emit('disconnected'); });
    }).catch(function () {
      self.emit('error', { type: 'network', message: 'Room service could not load' });
    });
  };

  RelayPeer.prototype._openHost = function () {
    this._reopenTries = 0;
    this._openHostSocket();
  };

  /** Open (or re-open) the host socket for `this._code` and wire its lifecycle. */
  RelayPeer.prototype._openHostSocket = function () {
    var self = this;
    if (this._destroyed) return;
    var socket;
    try {
      socket = new WebSocket((function () {
        var base = relayEndpoint();
        return base + (base.indexOf('?') === -1 ? '?' : '&') + 'room=' + encodeURIComponent(self._code);
      })());
    } catch (error) {
      if (!this._opened) this._fallback();
      else this._scheduleHostReopen();
      return;
    }
    this._socket = socket;
    socket.binaryType = 'arraybuffer';
    var settled = false;
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      try { socket.close(); } catch (error) { /* ignore */ }
      // First attempt never reached the relay: this deployment may not run one, so
      // hand the role back to PeerJS (open networks still work without our server).
      if (!self._opened) self._fallback();
      // If we had a room before, the onclose below continues the reopen chain.
    }, HELLO_TIMEOUT);

    socket.onopen = function () {
      self._socketOpen = true;
      socket.send(JSON.stringify({
        type: 'hello', role: 'host', code: self._code,
        name: self._meta.name || 'Host', species: self._meta.species | 0,
        skin: self._meta.skin | 0, fc: self._meta.fc | 0, pid: self.id, label: 'rivercade-v1',
      }));
    };

    socket.onmessage = function (event) {
      var data = event.data;
      if (typeof data === 'string') {
        var message;
        try { message = JSON.parse(data); } catch (error) { return; }
        // The relay prefixes every guest payload with who sent it, because a single
        // host socket carries traffic for all guests.
        if (message && message.type === 'payload') {
          var fromConn = self._conns.filter(function (c) { return c.remoteId === message.from; })[0];
          self._pendingFrom = fromConn || null;
          return;
        }
        if (message && message.type === 'ready') {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (!self._opened) {
            self._opened = true;
            self.emit('open', self.id);
          } else {
            // Re-opened after an outage: the room exists again under the same code.
            self._reopenTries = 0;
            if (self._discNoted) {
              self._discNoted = false;
              self.emit('reconnected');
            }
          }
          return;
        }
        if (message && message.type === 'error') {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            try { socket.close(); } catch (error) { /* ignore */ }
            if (!self._opened) self._fallback();
            else self._hostFail(message.code === 'room-taken' ? 'unavailable-id' : 'network', message.message);
            return;
          }
          self.emit('error', { type: message.code === 'room-taken' ? 'unavailable-id' : 'network', message: message.message });
          return;
        }
        if (message && message.type === 'peer-joined') {
          var conn = self._acceptConn(message.id, message.meta || {});
          self.emit('connection', conn);
          return;
        }
        if (message && message.type === 'peer-left') {
          var gone = self._conns.filter(function (c) { return c.remoteId === message.id; })[0];
          if (gone) gone._remoteClose();
          return;
        }
        if (message && message.type === 'room') { self.emit('room', message); return; }
        if (message && message.type === 'pong') return;
        if (message && message.type === 'host-left') {
          self._conns.forEach(function (c) { c._remoteClose(); });
          return;
        }
      }
      // A guest's payload exactly as it arrived: JSON string or binary frame.
      if (self._role === 'host') self._routeTagged(data);
      else self._routeFrom(null, data);
    };

    socket.onclose = function () {
      clearTimeout(timer);
      self._socketOpen = false;
      if (!settled) {
        settled = true;
        if (!self._opened) { self._fallback(); return; }
        // A reopen attempt died before the relay accepted us — fall through and
        // schedule the next attempt below.
      }
      if (self._destroyed || !self._opened) return;
      // We had a room and the socket died (flaky wifi). Drop the guest wrappers so
      // the game sees the crew leave, tell the player, and reopen with the SAME code
      // so waiting guests can rejoin without a new code.
      self._conns.forEach(function (c) { try { c._remoteClose(); } catch (error) { /* ignore */ } });
      if (!self._discNoted) {
        self._discNoted = true;
        self.emit('disconnected');
      }
      self._scheduleHostReopen();
    };

    socket.onerror = function () {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (!self._opened) self._fallback();
        // Otherwise onclose continues the reopen chain.
      }
    };
  };

  RelayPeer.prototype._scheduleHostReopen = function () {
    var self = this;
    if (this._destroyed) return;
    var delays = [1000, 2000, 4000];
    if (this._reopenTries >= delays.length) { this._hostFail('network', 'The room service connection was lost.'); return; }
    clearTimeout(this._reopenTimer);
    this._reopenTimer = setTimeout(function () {
      if (self._destroyed) return;
      self._openHostSocket();
    }, delays[this._reopenTries++]);
  };

  /** Reopen attempts exhausted: surface a game-level error (dialog with retry). */
  RelayPeer.prototype._hostFail = function (type, message) {
    if (this._destroyed || this._failed) return;
    this._failed = true;
    clearTimeout(this._reopenTimer);
    this._conns.forEach(function (c) { try { c._remoteClose(); } catch (error) { /* ignore */ } });
    this.emit('error', { type: type, message: message });
  };

  /** Host side: wrap a guest that joined the relay room into a PeerJS-style connection. */
  RelayPeer.prototype._acceptConn = function (remoteId, meta) {
    var self = this;
    // A guest that lost its socket rejoins with the same connection id. Retire any
    // previous wrapper for that id first so routing never hits a dead connection.
    for (var i = this._conns.length - 1; i >= 0; i--) {
      var stale = this._conns[i];
      if (stale.remoteId !== remoteId) continue;
      this._conns.splice(i, 1);
      if (!stale._closed) {
        stale._closed = true;
        stale.open = false;
        try { stale.emit('close'); } catch (error) { /* ignore */ }
      }
    }
    var conn = new RelayConnection({ peer: remoteId, label: meta.label === 'probe' ? 'probe' : 'rivercade-v1', metadata: meta, autoConnect: false });
    conn.remoteId = remoteId;
    conn._socket = this._socket;
    conn._role = 'guest';
    conn._code = this._code;
    conn._peer = this;
    conn._openNow = function () {
      conn.open = true;
      conn.emit('open');
      var queued = conn._queue.splice(0, conn._queue.length);
      queued.forEach(function (item) { conn._flush(item); });
    };
    conn._remoteClose = function () {
      if (conn._closed) return;
      conn._closed = true;
      conn.open = false;
      conn.emit('close');
    };
    conn.close = function () {
      if (conn._closed) return;
      conn._closed = true;
      conn.open = false;
      try { self._socket && self._socket.send(JSON.stringify({ type: 'kick', target: remoteId })); } catch (error) { /* ignore */ }
      self._conns = self._conns.filter(function (c) { return c !== conn; });
      conn.emit('close');
    };
    conn._flush = function (data) {
      try {
        if (typeof data === 'string') {
          self._socket.send(JSON.stringify({ to: remoteId, payload: JSON.parse(data) }));
        } else if (data instanceof ArrayBuffer) {
          self._socket.send(data);
        } else if (ArrayBuffer.isView(data)) {
          self._socket.send(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        } else {
          self._socket.send(JSON.stringify({ to: remoteId, payload: data }));
        }
      } catch (error) { conn.emit('error', error); }
    };
    setTimeout(function () { if (!self._destroyed) conn._openNow(); }, 0);
    this._conns.push(conn);
    return conn;
  };

  /** Deliver an inbound payload to the connection it came from (host) or to hostConn (guest). */
  RelayPeer.prototype._routeFrom = function (fromId, data) {
    emitData(this._hostConn, data);
  };

  /** Host side: deliver a payload to whichever guest the relay tagged. */
  RelayPeer.prototype._routeTagged = function (data) {
    var target = this._pendingFrom;
    this._pendingFrom = null;
    // With a single guest an untagged frame can only be theirs; with several we drop it
    // rather than risk applying one player's input to another player's rafter.
    if (!target && this._conns.length === 1) target = this._conns[0];
    if (!target || target._closed) return;
    emitData(target, data);
  };

  /** joinRoom(): guest connects to a room code over the relay. */
  RelayPeer.prototype.connect = function (remoteId, options) {
    options = options || {};
    var code = remoteId.indexOf(PROTOCOL) === 0 ? remoteId.slice(PROTOCOL.length) : remoteId;
    var self = this;

    if (!relayEndpoint()) return this._fallbackConnect(remoteId, options);

    var conn = new RelayConnection({ peer: remoteId, label: options.label, metadata: options.metadata, autoConnect: false });
    var meta = options.metadata || {};
    conn._role = 'guest';
    conn._code = code;
    this._hostConn = conn;

    var hello = {
      type: 'hello', role: 'guest', code: code,
      name: meta.name || 'Rafter', species: meta.species | 0,
      skin: meta.skin | 0, fc: meta.fc | 0,
      label: options.label === 'probe' ? 'probe' : 'rivercade-v1',
    };
    conn._hello = hello;

    var settled = false;     // the first attempt resolved (open or error)
    var everReady = false;   // the relay has accepted us at least once
    var resuming = false;
    var resumeTries = 0;
    var resumeTimer = 0;
    var waitTimer = 0;
    var firstTimer = setTimeout(function () {
      if (settled) return;
      settled = true;
      try { conn._socket && conn._socket.close(); } catch (error) { /* ignore */ }
      self.emit('error', { type: 'peer-unavailable', message: 'The host did not answer in time.' });
    }, CONNECT_TIMEOUT);

    function socketUrl() {
      var base = relayEndpoint();
      return base + (base.indexOf('?') === -1 ? '?' : '&') + 'room=' + encodeURIComponent(code);
    }

    function sendHello(socket) {
      hello.pid = self.id;
      try { socket.send(JSON.stringify(hello)); } catch (error) { /* handled via close */ }
    }

    // -- reconnect -------------------------------------------------------
    // Two outages are survivable: the host's socket dying (room closed under us)
    // and our own socket dying (flaky wifi). In both cases we quietly re-join the
    // same room; the game only ever sees a close if we ultimately fail.
    var RESUME_DELAYS = [700, 1200, 2000, 3000, 4500];

    function giveUp() {
      resuming = false;
      clearTimeout(resumeTimer);
      clearTimeout(waitTimer);
      conn._remoteClose();
      if (!self._destroyed) self.emit('disconnected');
    }

    function scheduleResume() {
      if (conn._closed || self._destroyed) { resuming = false; return; }
      if (resumeTries >= RESUME_DELAYS.length) { giveUp(); return; }
      clearTimeout(resumeTimer);
      resumeTimer = setTimeout(attemptResume, RESUME_DELAYS[resumeTries++]);
    }

    function beginResume() {
      if (conn._closed || self._destroyed) return;
      if (!resuming) {
        resuming = true;
        resumeTries = 0;
        conn.open = false; // game sends queue until we are back
        if (!self._discNoted) {
          self._discNoted = true;
          self.emit('disconnected');
        }
        attemptResume();
      } else {
        scheduleResume();
      }
    }

    function attemptResume() {
      if (conn._closed || self._destroyed) { resuming = false; return; }
      var socket = conn._socket;
      var alive = !!socket && socket.readyState === 1; // WebSocket.OPEN
      if (alive) {
        sendHello(socket);
        clearTimeout(waitTimer);
        waitTimer = setTimeout(scheduleResume, 5000);
        return;
      }
      try { socket && socket.close(); } catch (error) { /* ignore */ }
      var fresh;
      try { fresh = new WebSocket(socketUrl()); } catch (error) { scheduleResume(); return; }
      attach(fresh); // onopen re-sends the hello; onclose reschedules the retry
    }

    function onReady() {
      clearTimeout(waitTimer);
      if (!settled) { settled = true; clearTimeout(firstTimer); }
      everReady = true;
      var wasResuming = resuming;
      resuming = false;
      conn.open = true;
      if (wasResuming) {
        var queued = conn._queue.splice(0, conn._queue.length);
        for (var i = 0; i < queued.length; i++) conn._flush(queued[i]);
        self._discNoted = false;
        self.emit('reconnected');
      } else {
        conn.emit('open');
      }
    }

    function attach(socket) {
      conn._socket = socket;
      self._socket = socket;
      socket.binaryType = 'arraybuffer';

      socket.onopen = function () { sendHello(socket); };

      socket.onmessage = function (event) {
        var data = event.data;
        if (typeof data === 'string') {
          var message;
          try { message = JSON.parse(data); } catch (error) { return self._routeFrom(null, data); }
          if (!message || typeof message !== 'object') return self._routeFrom(null, data);
          if (message.type === 'ready') { onReady(); return; }
          if (message.type === 'error') {
            var type = message.code === 'peer-unavailable' ? 'peer-unavailable'
              : message.code === 'room-full' ? 'room-full' : 'network';
            if (!settled) {
              settled = true;
              clearTimeout(firstTimer);
              try { socket.close(); } catch (error) { /* ignore */ }
              self.emit('error', { type: type, message: message.message });
              return;
            }
            if (resuming) {
              // The host may not have recreated the room yet — keep trying — but a
              // real room problem (full/bad code) should stop us.
              if (type === 'room-full') giveUp();
              else scheduleResume();
              return;
            }
            return;
          }
          if (message.type === 'host-left') {
            if (conn._closed) return;
            if (!everReady) {
              clearTimeout(firstTimer);
              conn._remoteClose();
              return;
            }
            beginResume();
            return;
          }
          if (message.type === 'kick') { conn._remoteClose(); return; }
          if (message.type === 'identify' || message.type === 'peer-left'
            || message.type === 'room' || message.type === 'pong') return;
        }
        // Host payload (JSON control message, binary snapshot or voice frame).
        self._routeFrom(null, data);
      };

      socket.onclose = function () {
        if (conn._closed) return;
        if (!everReady) {
          if (!settled) {
            settled = true;
            clearTimeout(firstTimer);
            self.emit('error', { type: 'peer-unavailable', message: 'No host was found for that code.' });
          }
          return;
        }
        if (resuming) { scheduleResume(); return; }
        beginResume();
      };

      socket.onerror = function () {
        if (!everReady && !settled) {
          settled = true;
          clearTimeout(firstTimer);
          self.emit('error', { type: 'peer-unavailable', message: 'The room service could not be reached.' });
        }
      };
    }

    var firstSocket;
    try {
      firstSocket = new WebSocket(socketUrl());
    } catch (error) {
      clearTimeout(firstTimer);
      return this._fallbackConnect(remoteId, options);
    }
    attach(firstSocket);

    conn.close = function () {
      if (conn._closed) return;
      conn._closed = true;
      conn.open = false;
      clearTimeout(firstTimer);
      clearTimeout(resumeTimer);
      clearTimeout(waitTimer);
      try { conn._socket && conn._socket.send(JSON.stringify({ type: 'leave' })); } catch (error) { /* ignore */ }
      try { conn._socket && conn._socket.close(); } catch (error) { /* ignore */ }
      conn.emit('close');
    };

    return conn;
  };

  RelayPeer.prototype._fallbackConnect = function (remoteId, options) {
    var self = this;
    var conn = new RelayConnection({ peer: remoteId, label: options.label, metadata: options.metadata, autoConnect: false });
    loadPeerConstructor().then(function (P) {
      if (self._destroyed) { conn.emit('close'); return; }
      if (!self._real) {
        var real = new P(self.id, self._opts);
        self._real = real;
        real.on('open', function (id) { self.id = id; self.emit('open', id); });
        real.on('connection', function (c) { self.emit('connection', c); });
        real.on('call', function (call) { self.emit('call', call); });
        real.on('error', function (e) { self.emit('error', e); });
      }
      var inner = self._real.connect(remoteId, options);
      self._hostConn = inner;
      conn.proxy = inner;
      inner.on('open', function () { conn.open = true; conn.emit('open'); });
      inner.on('data', function (d) {
        // Same voice framing as the relay path, just carried over the data channel.
        if (d instanceof ArrayBuffer && isVoiceFrame(d)) { conn.emit('voice', d); return; }
        conn.emit('data', d);
      });
      inner.on('close', function () { conn.open = false; conn.emit('close'); });
      inner.on('error', function (e) { conn.emit('error', e); });
      conn.close = function () { try { inner.close(); } catch (error) { /* ignore */ } conn.open = false; conn.emit('close'); };
      conn.send = function (data) { try { inner.send(data); } catch (error) { conn.emit('error', error); } };
      conn.sendVoice = function (data) { if (!conn.open) return; try { inner.send(data); } catch (error) { /* drop */ } };
    }).catch(function () {
      self.emit('error', { type: 'network', message: 'Room library could not load' });
    });
    return conn;
  };

  RelayPeer.prototype.destroy = function () {
    this._destroyed = true;
    clearTimeout(this._reopenTimer);
    this._failed = true;
    this._conns.forEach(function (c) { try { c._remoteClose(); } catch (error) { /* ignore */ } });
    try { this._socket && this._socket.close(); } catch (error) { /* ignore */ }
    try { this._real && this._real.destroy(); } catch (error) { /* ignore */ }
  };

  RelayPeer.prototype.disconnect = function () {
    try { this._real && this._real.disconnect(); } catch (error) { /* ignore */ }
  };

  /** Exposed so the game can advertise the active transport in the lobby UI. */
  RelayPeer.prototype.transport = function () { return relayEndpoint() ? 'relay' : 'peerjs'; };

  // --------------------------------------------------------------- peerjs loader
  var loading = null;
  function loadPeerConstructor() {
    if (global.Peer) return Promise.resolve(global.Peer);
    if (loading) return loading;
    loading = new Promise(function (resolve, reject) {
      var urls = [
        './vendor/peerjs.min.js',
        'https://unpkg.com/peerjs@1.5.5/dist/peerjs.min.js',
        'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js',
        'https://cdnjs.cloudflare.com/ajax/libs/peerjs/1.3.2/peer.min.js',
      ];
      var timer = setTimeout(function () { loading = null; reject(new Error('Room service timed out')); }, 12000);
      var next = function (i) {
        if (i >= urls.length) {
          clearTimeout(timer); loading = null;
          reject(new Error('Room library could not load'));
          return;
        }
        var script = document.createElement('script');
        script.src = urls[i];
        script.async = true;
        script.onload = function () {
          if (global.Peer) { clearTimeout(timer); resolve(global.Peer); } else next(i + 1);
        };
        script.onerror = function () { script.remove(); next(i + 1); };
        document.head.appendChild(script);
      };
      next(0);
    });
    return loading;
  }

  global.RaftNet = {
    Peer: RelayPeer,
    endpoint: relayEndpoint,
    loadPeer: loadPeerConstructor,
    PROTOCOL: PROTOCOL,
  };
})(window);
