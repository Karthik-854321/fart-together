// Raft Together room relay.
//
// Why this exists: WebRTC/PeerJS needs direct peer-to-peer UDP or a TURN relay on
// non-standard ports. College, office and hotel networks block both, which is why
// "room code" play fails there while other browser games (Skribbl, Jackbox, Gartic)
// work fine -- those games only ever talk WSS on port 443, exactly like normal HTTPS.
//
// This server gives the game that same path: every player opens one WebSocket to us,
// and the room host's messages are forwarded to the guests in the room. No peer-to-peer
// connection is required, so it works on any network that can load the game itself.
//
// It also serves the static game files, so a single deploy runs both the site and the
// relay. Zero npm dependencies.
//
// Run locally:   node server/relay.mjs            (http://localhost:8787)
// Behind TLS:    put a reverse proxy (Caddy/nginx/Vercel/Render/Fly) in front and set
//                PUBLIC_ORIGIN=https://your.domain so invite links are correct.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';

const MAX_MEMBERS = 16;
const MAX_MESSAGE = 64 * 1024;      // a state snapshot is ~100 bytes/raft; plenty of room
const HEARTBEAT_MS = 20_000;
const RATE_WINDOW_MS = 1000;
// Per-socket budget. Voice frames arrive ~25/s per speaker and every guest->host frame
// costs two messages (sender tag + payload), so four talking players peak near 330
// messages/s at the host. 512 keeps headroom while still bounding abuse.
const RATE_LIMIT = 512;
const RATE_BYTES = 3 * 1024 * 1024; // 3 MB/s per socket (voice peaks ~100 KB/s per stream)
const ROOM_IDLE_MS = 60 * 60 * 1000;
const CODE_RE = /^[A-Z0-9]{6}$/;

// code -> { host: socket, guests: Map<id, socket>, members: Map<id, meta>, touched: number }
const rooms = new Map();
const sockets = new Set();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

// ---------------------------------------------------------------- websocket plumbing
// A tiny RFC 6455 implementation (text + binary frames, ping/pong, close). Writing this
// by hand keeps the deploy dependency-free so it can be dropped on any static host.

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
}

function encodeFrame(payload, opcode = 0x1) {
  const len = payload.length;
  let header;
  // Server -> client frames must NOT set the mask bit (0x80); browsers reject them.
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode;   // FIN + opcode
  return Buffer.concat([header, payload]);
}

function decodeFrames(buffer, onFrame) {
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let len = second & 0x7f;
    let cursor = offset + 2;
    if (len === 126) {
      if (cursor + 2 > buffer.length) break;
      len = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (len === 127) {
      if (cursor + 8 > buffer.length) break;
      len = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    const maskOffset = cursor;
    if (masked) cursor += 4;
    if (len > MAX_MESSAGE) return { error: 'too-large', offset: buffer.length };
    if (cursor + len > buffer.length) break;
    let payload = buffer.subarray(cursor, cursor + len);
    if (masked) {
      const mask = buffer.subarray(maskOffset, maskOffset + 4);
      const out = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
      payload = out;
    }
    onFrame(opcode, payload);
    offset = cursor + len;
  }
  return { offset };
}

/** Minimal server-side WebSocket connection wrapper matching the browser surface we use. */
class Conn {
  constructor(socket, request) {
    this.socket = socket;
    this.request = request;
    this.id = crypto.randomBytes(9).toString('base64url');
    this.alive = true;
    this.lastSeen = Date.now();
    this.closed = false;
    this.room = null;
    this.bucket = { start: Date.now(), count: 0, bytes: 0 };
    this.voiceTarget = null;        // guest id set by a voice-route tag, consumed by the next binary frame
    this.onmessage = null;
    this.onclose = null;
    this.buffer = Buffer.alloc(0);

    socket.on('data', (chunk) => {
      this.lastSeen = Date.now();
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      const result = decodeFrames(this.buffer, (opcode, payload) => {
        if (opcode === 0x1) this.deliver(payload.toString('utf8'));
        else if (opcode === 0x2) this.deliver(payload);
        else if (opcode === 0x8) this.close(1000);
        else if (opcode === 0x9) this.write(encodeFrame(payload, 0xA));
        else if (opcode === 0xA) this.lastSeen = Date.now();
      });
      if (result.error === 'too-large') { this.close(1009); return; }
      this.buffer = offsetSlice(this.buffer, result.offset);
      if (this.buffer.length > MAX_MESSAGE * 2) this.close(1009);
    });
    socket.on('error', () => this.close(1011));
    socket.on('close', () => this.finish());
    socket.setTimeout(0);
  }

  write(frame) {
    if (this.closed) return;
    try { this.socket.write(frame); } catch { this.close(1011); }
  }

  deliver(payload) {
    if (this.closed) return;
    const now = Date.now();
    if (now - this.bucket.start > RATE_WINDOW_MS) { this.bucket.start = now; this.bucket.count = 0; this.bucket.bytes = 0; }
    const size = typeof payload === 'string' ? Buffer.byteLength(payload) : payload.length;
    this.bucket.bytes += size;
    if (++this.bucket.count > RATE_LIMIT || this.bucket.bytes > RATE_BYTES) { this.close(1008); return; }
    // Note: never write the payload back to this socket. An echo here makes every client
    // receive its own messages, which corrupts the game's room state.
    try { this.onmessage?.(payload); } catch (error) { console.error('[relay] handler', error); }
  }

  send(data) {
    if (typeof data === 'string') { this.write(encodeFrame(Buffer.from(data, 'utf8'), 0x1)); return; }
    if (data instanceof ArrayBuffer) { this.write(encodeFrame(Buffer.from(data), 0x2)); return; }
    if (ArrayBuffer.isView(data)) {
      this.write(encodeFrame(Buffer.from(data.buffer, data.byteOffset, data.byteLength), 0x2));
      return;
    }
    // Plain object (already-unwrapped payload): serialize it as a text frame.
    try { this.write(encodeFrame(Buffer.from(JSON.stringify(data), 'utf8'), 0x1)); }
    catch { /* not serializable; drop */ }
  }

  close(code = 1000) {
    if (this.closed) return;
    try {
      const payload = Buffer.alloc(2);
      payload.writeUInt16BE(code, 0);
      this.write(encodeFrame(payload, 0x8));
    } catch { /* ignore */ }
    this.finish();
    try { this.socket.end(); } catch { /* ignore */ }
  }

  finish() {
    if (this.closed) return;
    this.closed = true;
    sockets.delete(this);
    try { this.onclose?.(); } catch (error) { console.error('[relay] close handler', error); }
  }
}

function offsetSlice(buffer, offset) {
  return offset >= buffer.length ? Buffer.alloc(0) : buffer.subarray(offset);
}

// ---------------------------------------------------------------- room logic

function roomSummary(room) {
  return { type: 'room', members: [...room.members.values()], count: room.guests.size + (room.host ? 1 : 0) };
}

function broadcastRoom(code) {
  const room = rooms.get(code);
  if (!room) return;
  const summary = JSON.stringify(roomSummary(room));
  for (const guest of room.guests.values()) guest.send(summary);
}

function detach(conn, reason = '') {
  const code = conn.room;
  conn.room = null;
  if (!code) return;
  const room = rooms.get(code);
  if (!room) return;
  room.touched = Date.now();
  if (room.host === conn) {
    // Host gone: tell everyone, then retire the room so its code can be reused.
    const note = JSON.stringify({ type: 'host-left', message: 'The host closed the room.' });
    for (const guest of room.guests.values()) { guest.send(note); }
    for (const guest of room.guests.values()) guest.room = null;
    rooms.delete(code);
    return;
  }
  room.guests.delete(conn.id);
  room.members.delete(conn.id);
  if (reason) {
    const note = JSON.stringify({ type: 'peer-left', id: conn.id, message: reason });
    room.host?.send(note);
  }
  broadcastRoom(code);
}

function handleHello(conn, message) {
  const code = String(message.code || '').toUpperCase();
  if (!CODE_RE.test(code)) { conn.send(JSON.stringify({ type: 'error', code: 'bad-code', message: 'Room codes are six letters or digits.' })); return; }
  const meta = {
    name: String(message.name || 'Rafter').slice(0, 18),
    species: Number(message.species) || 0,
    skin: Number(message.skin) || 0,
    fc: Number(message.fc) || 0,
    pid: typeof message.pid === 'string' ? message.pid.slice(0, 64) : '',
    label: message.label === 'probe' ? 'probe' : 'rivercade-v1',
  };

  if (message.role === 'host') {
    const existing = rooms.get(code);
    if (existing && existing.host && !existing.host.closed) {
      conn.send(JSON.stringify({ type: 'error', code: 'room-taken', message: 'That room code is already in use.' }));
      return;
    }
    const room = { host: conn, guests: new Map(), members: new Map(), touched: Date.now() };
    room.members.set(conn.id, { slot: 0, name: meta.name, species: meta.species, skin: meta.skin, fc: meta.fc, pid: meta.pid, id: conn.id, label: meta.label });
    rooms.set(code, room);
    conn.room = code;
    conn.send(JSON.stringify({ type: 'ready', role: 'host', code, id: conn.id }));
    return;
  }

  // guest
  const room = rooms.get(code);
  if (!room || !room.host || room.host.closed) {
    conn.send(JSON.stringify({ type: 'error', code: 'peer-unavailable', message: 'No host was found for that code.' }));
    return;
  }
  if (room.guests.size + 1 >= MAX_MEMBERS) {
    conn.send(JSON.stringify({ type: 'error', code: 'room-full', message: 'That room is full.' }));
    return;
  }
  conn.room = code;
  room.guests.set(conn.id, conn);
  room.members.set(conn.id, { name: meta.name, species: meta.species, skin: meta.skin, fc: meta.fc, pid: meta.pid, id: conn.id, label: meta.label });
  room.touched = Date.now();
  conn.send(JSON.stringify({ type: 'ready', role: 'guest', code, id: conn.id }));
  room.host.send(JSON.stringify({ type: 'peer-joined', id: conn.id, meta }));
  broadcastRoom(code);
}

function handleMessage(conn, data) {
  const code = conn.room;
  if (!code) { conn.send(JSON.stringify({ type: 'error', code: 'no-room', message: 'Join a room first.' })); return; }
  const room = rooms.get(code);
  if (!room) { conn.send(JSON.stringify({ type: 'error', code: 'room-gone', message: 'That room has closed.' })); return; }
  room.touched = Date.now();

  // Guest -> host: forward untouched so the host sees exactly what the guest sent
  // (JSON control packets, chat, or a raw binary input frame).
  if (room.host !== conn) {
    if (!room.host || room.host.closed) return;
    // Tag the sender first, then forward the original frame untouched. WebSocket
    // delivery is ordered, so the host pairs the tag with the frame that follows it.
    room.host.send(JSON.stringify({ type: 'payload', from: conn.id, kind: typeof data === 'string' ? 'text' : 'binary' }));
    room.host.send(data);
    return;
  }

  // Host -> guests: either a bare payload (broadcast) or { to, payload } for one guest.
  let target = null;
  let body = data;
  if (typeof data === 'string') {
    // Any host JSON clears a pending voice target: voice-route is always immediately
    // followed by its binary frame, so a target still pending here is stale.
    conn.voiceTarget = null;
    let message;
    try { message = JSON.parse(data); } catch { message = null; }
    if (message && typeof message === 'object') {
      if (message.type === 'kick') { kickGuest(room, message.target); return; }
      if (Object.prototype.hasOwnProperty.call(message, 'payload')) {
        body = message.payload;
        target = typeof message.to === 'string' ? message.to : null;
      }
    }
  } else if (conn.voiceTarget) {
    // Voice frame following a voice-route tag: send it to that guest only.
    target = conn.voiceTarget;
    conn.voiceTarget = null;
  }
  for (const [id, guest] of room.guests) {
    if (target && target !== id) continue;
    if (!guest.closed) guest.send(body);
  }
}

/** Host asked the relay to drop a guest (e.g. the lobby probe finished). */
function kickGuest(room, id) {
  if (typeof id !== 'string') return;
  const guest = room.guests.get(id);
  if (!guest) return;
  try { guest.send(JSON.stringify({ type: 'kick' })); } catch { /* ignore */ }
  guest.close(1000);
}

function handleControl(conn, message) {
  switch (message.type) {
    case 'hello': handleHello(conn, message); break;
    case 'whoami': conn.send(JSON.stringify({ type: 'ready', id: conn.id, code: conn.room })); break;
    case 'leave': detach(conn, 'left the room'); break;
    case 'room':  broadcastRoom(conn.room); break;
    // The host used to announce its id after 'ready'. Nothing consumes it any more
    // (voice and the lobby route by connection id), and forwarding it would overwrite
    // each guest's own local id — absorb it here instead.
    case 'identify': break;
    // Voice frames are binary and must reach one guest; the tag names the target for
    // the binary frame that immediately follows on the same (ordered) socket.
    case 'voice-route': {
      const room = rooms.get(conn.room);
      if (room && room.host === conn && typeof message.to === 'string' && room.guests.has(message.to)) {
        conn.voiceTarget = message.to;
      }
      break;
    }
    case 'kick': {
      const room = rooms.get(conn.room);
      if (room && room.host === conn) kickGuest(room, message.target);
      break;
    }
    default:
      if (message.type === 'ping') conn.send(JSON.stringify({ type: 'pong' }));
      break;
  }
}

function onConnection(conn) {
  sockets.add(conn);
  conn.onmessage = (payload) => {
    if (typeof payload !== 'string') {          // guest binary input packet
      handleMessage(conn, payload);
      return;
    }
    let message;
    try { message = JSON.parse(payload); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (message.type && ['hello', 'whoami', 'leave', 'room', 'ping', 'kick', 'identify', 'voice-route'].includes(message.type)) handleControl(conn, message);
    // Forward the original bytes, not the parsed copy: guests must receive exactly what
    // the host sent, and the host must receive exactly what the guest sent.
    else handleMessage(conn, payload);
  };
  conn.onclose = () => detach(conn, 'lost connection');
}

// ---------------------------------------------------------------- http / static

const STATIC_BLOCK = new Set(['.env', '.git', 'node_modules', 'package-lock.json']);

function serveStatic(req, res) {
  const url = new URL(req.url, 'http://localhost');
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, sockets: sockets.size, uptime: Math.round(process.uptime()) }));
    return;
  }
  if (pathname.startsWith('/server/')) { res.writeHead(404); res.end('Not found'); return; }
  const target = path.join(ROOT, pathname);
  if (!target.startsWith(ROOT)) { res.writeHead(403); res.end('Forbidden'); return; }
  if (STATIC_BLOCK.has(path.basename(target))) { res.writeHead(404); res.end('Not found'); return; }

  fs.stat(target, (error, stat) => {
    if (error || !stat.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return; }
    const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
    const headers = { 'content-type': type, 'cache-control': 'no-cache' };
    res.writeHead(200, headers);
    fs.createReadStream(target).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const origin = req.headers.origin;
  res.setHeader('access-control-allow-origin', origin || '*');
  res.setHeader('access-control-allow-headers', 'content-type');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  serveStatic(req, res);
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!req.url?.startsWith('/relay') || !key) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }
  const headers = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${acceptKey(key)}`,
  ];
  socket.write(headers.join('\r\n') + '\r\n\r\n');
  socket.setNoDelay(true);
  onConnection(new Conn(socket, req));
});

// Drop sockets that vanish without a close frame (common on flaky college wifi).
setInterval(() => {
  const now = Date.now();
  for (const conn of sockets) {
    // Browsers answer a ping frame with a pong automatically, so any live socket
    // refreshes lastSeen. Three silent intervals means the socket is dead.
    if (now - conn.lastSeen > HEARTBEAT_MS * 3) { conn.close(1001); continue; }
    conn.write(encodeFrame(Buffer.alloc(0), 0x9));
  }
  for (const [code, room] of rooms) {
    if (now - room.touched > ROOM_IDLE_MS) {
      room.host?.close(1001);
      for (const guest of room.guests.values()) guest.close(1001);
      rooms.delete(code);
    }
  }
}, HEARTBEAT_MS).unref?.();

server.listen(PORT, HOST, () => {
  console.log(`Raft Together relay listening on http://${HOST}:${PORT}`);
  console.log(`  room relay endpoint: ws(s)://<this host>/relay`);
});
