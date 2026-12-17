// Integration test for net.js: drives the exact call sequence the game uses, against the
// real relay server. Validates the PeerJS-compatible shim end to end.
//
//   host:  new Peer(PROTOCOL+code, opts) -> on('open') -> on('connection', c)
//   guest: new Peer(opts) -> on('open') -> p.connect(PROTOCOL+code, ...) -> on('open')
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = Number(process.env.TEST_PORT || (19000 + Math.floor(Math.random() * 800)));
const PROTOCOL = 'rivercade-toot-v1-';

const server = spawn('node', ['server/relay.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', (d) => process.stderr.write('[srv!] ' + d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

/** Load net.js into a fake browser context that points at the local relay. */
function makeClient(label) {
  const source = fs.readFileSync(path.join(ROOT, 'net.js'), 'utf8');
  const metas = { 'raft-relay-url': `ws://127.0.0.1:${PORT}/relay` };
  const fakeDocument = {
    querySelector(sel) {
      const m = /raft-relay-url/.exec(sel);
      return m ? { content: metas['raft-relay-url'] } : null;
    },
    createElement: () => ({ set src(v) {}, remove() {}, onload: null, onerror: null }),
    head: { appendChild() {} },
  };
  const fakeLocation = { protocol: 'http:', host: `127.0.0.1:${PORT}`, search: '', hostname: '127.0.0.1' };
  const fakeWindow = {};
  const factory = new Function(
    'window', 'document', 'location', 'URLSearchParams', 'WebSocket', 'console', 'setTimeout', 'clearTimeout',
    source + '\nreturn window.RaftNet;'
  );
  const RaftNet = factory(fakeWindow, fakeDocument, fakeLocation, URLSearchParams, WebSocket, console, setTimeout, clearTimeout);
  return RaftNet;
}

async function waitPort(port, tries = 60) {
  for (let i = 0; i < tries; i++) {
    const up = await new Promise((resolve) => {
      const s = net.connect(port, '127.0.0.1');
      s.on('connect', () => { s.destroy(); resolve(true); });
      s.on('error', () => resolve(false));
    });
    if (up) return true;
    await sleep(100);
  }
  return false;
}

await waitPort(PORT);
console.log('\n— net.js client shim —');

/** Fresh module instance per peer, sharing the browser globals it needs. */
function newPeerFactory(label) {
  const RaftNet = makeClient(label);
  return RaftNet.Peer;
}
const RaftNetHost = makeClient('host');
const RaftNetGuest = makeClient('guest');

// ---------------------------------------------------------------- host creates a room
const hostPeer = new (newPeerFactory('host'))(PROTOCOL + 'RIV234', {
  secure: true, debug: 0, config: { iceServers: [] },
});

let hostOpenId = null;
let hostOpenCount = 0;
hostPeer.on('open', (id) => { hostOpenId = id; hostOpenCount++; });
hostPeer.on('error', (e) => console.log('  [host error]', e && e.type, e && e.message));

const hostConnPromise = new Promise((resolve) => hostPeer.on('connection', resolve));
await sleep(600);
ok('host peer opens', !!hostOpenId, hostOpenId);
ok('host peer id is the room id', hostOpenId === PROTOCOL + 'RIV234');
ok("host opened exactly once (no double-'open')", hostOpenCount === 1, 'count=' + hostOpenCount);

// ---------------------------------------------------------------- guest joins that room
const guestPeer = new (newPeerFactory('guest'))();
let guestOpen = false;
let guestErr = null;
guestPeer.on('error', (e) => { guestErr = e; });
guestPeer.on('open', () => { guestOpen = true; });

const guestConn = guestPeer.connect(PROTOCOL + 'RIV234', {
  label: 'rivercade-v1',
  reliable: true,
  serialization: 'binary',
  metadata: { name: 'GuestPerson', species: 2, skin: 1, fc: 0, version: 1 },
});

const hostConn = await Promise.race([hostConnPromise, sleep(4000).then(() => null)]);
ok('host receives the connection', !!hostConn);
ok('host connection carries guest metadata', !!hostConn && hostConn.metadata && hostConn.metadata.name === 'GuestPerson',
  hostConn && hostConn.metadata && hostConn.metadata.name);

const guestIsOpen = await new Promise((resolve) => {
  if (guestConn.open) return resolve(true);
  guestConn.on('open', () => resolve(true));
  setTimeout(() => resolve(false), 4000);
});
ok('guest connection opens', guestIsOpen);
ok('guest peer emitted open', guestOpen);

// ---------------------------------------------------------------- guest -> host data
const hostInbox = [];
hostConn.on('data', (d) => hostInbox.push(d));
hostConn.on('open', () => { /* game attaches open handler too */ });

guestConn.send({ t: 'ping' });
guestConn.send({ t: 'chat', text: 'hello raft' });
guestConn.send(new Int16Array([1901, 250, -125, 45, 1, 9]).buffer);
await sleep(400);

ok('host received JSON ping', hostInbox.some((d) => d && d.t === 'ping'));
ok('host received chat', hostInbox.some((d) => d && d.t === 'chat' && d.text === 'hello raft'));
const inputFrame = hostInbox.find((d) => d instanceof ArrayBuffer);
ok('host received binary input frame', !!inputFrame && inputFrame.byteLength === 12,
  inputFrame ? `magic=${new Int16Array(inputFrame)[0]} x=${new Int16Array(inputFrame)[1]}` : 'missing');

// ---------------------------------------------------------------- host -> guest data
const guestInbox = [];
guestConn.on('data', (d) => guestInbox.push(d));

hostConn.send({ t: 'welcome', slot: 1, code: 'RIV234', members: [] });
hostConn.send({ t: 'room', members: [{ slot: 0, name: 'Host' }] });
const snapshot = new Int16Array(100).fill(0);
snapshot[0] = 1701; snapshot[1] = 5; snapshot[2] = 1;
hostConn.send(snapshot.buffer);
await sleep(400);

ok('guest received welcome', guestInbox.some((d) => d && d.t === 'welcome' && d.slot === 1));
ok('guest received room update', guestInbox.some((d) => d && d.t === 'room'));
const snapIn = guestInbox.find((d) => d instanceof ArrayBuffer && d.byteLength === 200);
ok('guest received binary snapshot as ArrayBuffer', !!snapIn,
  snapIn ? `magic=${new Int16Array(snapIn)[0]}` : 'missing');
ok('snapshot is not a Blob', !guestInbox.some((d) => typeof Blob !== 'undefined' && d instanceof Blob));

// ---------------------------------------------------------------- guest leaves
let guestClose = false;
guestConn.on('close', () => { guestClose = true; });
const hostSawClose = new Promise((resolve) => hostConn.on('close', () => resolve(true)));
guestConn.close();
const hostClosed = await Promise.race([hostSawClose, sleep(2500).then(() => false)]);
ok('guest close event fires', guestClose);
ok('host sees the guest disconnect', hostClosed);

// ---------------------------------------------------------------- host leaves
// Use a fresh guest: the previous one closed itself, so it can no longer observe the host.
const guest2Peer = new (newPeerFactory('guest2'))();
const guest2Conn = guest2Peer.connect(PROTOCOL + 'RIV234', { label: 'rivercade-v1', metadata: { name: 'Guest2' } });
await new Promise((resolve) => {
  if (guest2Conn.open) return resolve();
  guest2Conn.on('open', resolve);
  setTimeout(resolve, 3000);
});
ok('second guest connects before the host leaves', guest2Conn.open);
const guestSawClose = new Promise((resolve) => guest2Conn.on('close', () => resolve(true)));
const guestSawDisconnect = new Promise((resolve) => guest2Peer.on('disconnected', () => resolve(true)));
hostPeer.destroy();
// The guest now treats a vanished host as a survivable outage: it reports the
// disconnect immediately (the game toasts "rejoining") and silently tries to rejoin
// for several seconds before finally giving up and closing the connection.
const disconnected = await Promise.race([guestSawDisconnect, sleep(2500).then(() => false)]);
ok('guest peer emits disconnected', disconnected);
const guestClosed = await Promise.race([guestSawClose, sleep(14000).then(() => false)]);
ok('guest connection closes once rejoin attempts are exhausted', guestClosed);
guest2Peer.destroy();

// ---------------------------------------------------------------- joining a dead room
const lostPeer = new (newPeerFactory('lost'))();
const lostErr = await new Promise((resolve) => {
  lostPeer.on('error', resolve);
  lostPeer.connect(PROTOCOL + 'NOPE99', { label: 'rivercade-v1' });
  setTimeout(() => resolve(null), 4000);
});
ok('missing room reports peer-unavailable', !!lostErr && lostErr.type === 'peer-unavailable',
  lostErr && (lostErr.type + ': ' + lostErr.message));

// ---------------------------------------------------------------- probe label (quickMatch)
const probeHost = new (newPeerFactory('probehost'))(PROTOCOL + 'PUBZ01', {});
const probeConnAtHost = new Promise((resolve) => probeHost.on('connection', resolve));
await sleep(500);
const prober = new (newPeerFactory('prober'))();
prober.connect(PROTOCOL + 'PUBZ01', { label: 'probe', reliable: true, serialization: 'binary' });
const probeHostConn = await Promise.race([probeConnAtHost, sleep(3000).then(() => null)]);
ok('probe connection reaches host with label "probe"', !!probeHostConn && probeHostConn.label === 'probe',
  probeHostConn && probeHostConn.label);

const probeAnswer = await new Promise((resolve) => {
  if (!probeHostConn) return resolve(null);
  probeHostConn.on('open', () => {
    probeHostConn.send({ t: 'probe', open: true });
    setTimeout(() => resolve('sent'), 100);
  });
  setTimeout(() => resolve(null), 2500);
});
ok('host can answer a probe', probeAnswer === 'sent');

// ---------------------------------------------------------------- the game's join sequence
// The game does `new Peer(opts)` then waits for 'open' BEFORE calling connect().
// The guest shim must announce itself without a connection (this was the bug that
// made every room-code join hang until the game's timeout).
const seqPeer = new (newPeerFactory('seq'))();
const seqOpen = await new Promise((resolve) => {
  seqPeer.on('open', (id) => resolve(id));
  setTimeout(() => resolve(null), 2000);
});
ok("guest peer emits 'open' before connect() is called", !!seqOpen, seqOpen || 'never fired');
if (seqOpen) {
  const seqConn = seqPeer.connect(PROTOCOL + 'RIV234', { label: 'rivercade-v1', metadata: { name: 'SeqGuest' } });
  // RIV234's host is gone by now, so this reports peer-unavailable rather than
  // opening — what matters is that connect() ran instead of deadlocking.
  const seqErr = await new Promise((resolve) => {
    seqPeer.on('error', resolve);
    setTimeout(() => resolve(null), 4000);
  });
  ok('connect() after the early open reaches the relay', !!seqErr, seqErr && seqErr.type);
  seqConn.close();
}
seqPeer.destroy();

// ---------------------------------------------------------------- voice frames over the room connection
const vHost = new (newPeerFactory('vhost'))(PROTOCOL + 'VOX234', {});
const vHostConns = [];
vHost.on('connection', (c) => vHostConns.push(c));
await sleep(500);
const vG1 = new (newPeerFactory('vg1'))();
const vg1Conn = vG1.connect(PROTOCOL + 'VOX234', { label: 'rivercade-v1', metadata: { name: 'VoxOne' } });
const vG2 = new (newPeerFactory('vg2'))();
const vg2Conn = vG2.connect(PROTOCOL + 'VOX234', { label: 'rivercade-v1', metadata: { name: 'VoxTwo' } });
await Promise.all([vg1Conn, vg2Conn].map((c) => new Promise((resolve) => {
  if (c.open) return resolve();
  c.on('open', resolve);
  setTimeout(resolve, 4000);
})));
await sleep(300);
ok('two guests joined the voice room', vg1Conn.open && vg2Conn.open && vHostConns.length === 2,
  `conns=${vHostConns.length}`);
const voxConn = (name) => vHostConns.find((c) => c.metadata && c.metadata.name === name);
const voiceFrame = (n) => {
  const b = new ArrayBuffer(6 + 640 * 2);
  new Uint8Array(b)[0] = 0x56;
  new DataView(b).setUint32(2, n, true);
  return b;
};
const hostVoice = [], hostData = [];
vHostConns.forEach((c) => {
  c.on('voice', (b) => hostVoice.push(b));
  c.on('data', (d) => hostData.push(d));
});
vg1Conn.sendVoice(voiceFrame(1));
await sleep(350);
ok('guest voice frame arrives at the host as a voice event',
  hostVoice.length === 1 && hostVoice[0].byteLength === 1286, `frames=${hostVoice.length}`);
ok('voice frame never reaches the game data handler',
  !hostData.some((d) => d instanceof ArrayBuffer && new Uint8Array(d)[0] === 0x56));
const g1Voice = [], g2Voice = [], g1Data = [], g2Data = [];
vg1Conn.on('voice', (b) => g1Voice.push(b));
vg2Conn.on('voice', (b) => g2Voice.push(b));
vg1Conn.on('data', (d) => g1Data.push(d));
vg2Conn.on('data', (d) => g2Data.push(d));
const targetConn = voxConn('VoxOne');
if (targetConn) targetConn.sendVoice(voiceFrame(2));
await sleep(350);
ok('host voice reaches only the targeted guest',
  g1Voice.length === 1 && g2Voice.length === 0, `g1=${g1Voice.length} g2=${g2Voice.length}`);
const broadcastSnap = new Int16Array(50).fill(0); broadcastSnap[0] = 1701;
if (targetConn) targetConn.send(broadcastSnap.buffer);
await sleep(350);
ok('host binary broadcast still reaches both guests',
  g1Data.some((d) => d instanceof ArrayBuffer && d.byteLength === 100) &&
  g2Data.some((d) => d instanceof ArrayBuffer && d.byteLength === 100));

// ---------------------------------------------------------------- host socket dies -> room reopens -> guest rejoins
const rHost = new (newPeerFactory('rhost'))(PROTOCOL + 'RCV234', {});
const rHostConnEvents = [];
rHost.on('connection', (c) => rHostConnEvents.push(c));
const rReconnected = new Promise((resolve) => rHost.on('reconnected', () => resolve(true)));
await sleep(500);
const rGuest = new (newPeerFactory('rguest'))();
const rgConn = rGuest.connect(PROTOCOL + 'RCV234', { label: 'rivercade-v1', metadata: { name: 'Rejoiner' } });
await new Promise((resolve) => {
  if (rgConn.open) return resolve();
  rgConn.on('open', resolve);
  setTimeout(resolve, 4000);
});
await sleep(300); // let the host process peer-joined
ok('reconnect guest joins', rgConn.open && rHostConnEvents.length === 1,
  `open=${rgConn.open} conns=${rHostConnEvents.length}`);
let rgClosed = false;
rgConn.on('close', () => { rgClosed = true; });
rHost._socket.close(4000);
const wasReconnected = await Promise.race([rReconnected, sleep(9000).then(() => false)]);
ok('host reopens the same room after its socket dies', wasReconnected === true);
const rejoined = await new Promise((resolve) => {
  const started = Date.now();
  (function check() {
    if (rHostConnEvents.length >= 2) return resolve(true);
    if (Date.now() - started > 6000) return resolve(false);
    setTimeout(check, 100);
  })();
});
ok('guest automatically rejoins the reopened room', rejoined === true, `connections=${rHostConnEvents.length}`);
ok('guest connection never closed during the host blip', !rgClosed);
const afterHostBlip = [];
rHostConnEvents[rHostConnEvents.length - 1].on('data', (d) => afterHostBlip.push(d));
await sleep(200);
rgConn.send({ t: 'ping' });
await sleep(400);
ok('game data flows again after the host reconnect',
  afterHostBlip.some((d) => d && d.t === 'ping'));

// ---------------------------------------------------------------- guest socket dies -> transparent rejoin
const beforeGuestBlip = rHostConnEvents.length;
rgConn._socket.close(4000);
const guestReturned = await new Promise((resolve) => {
  const started = Date.now();
  (function check() {
    if (rHostConnEvents.length > beforeGuestBlip) return resolve(true);
    if (Date.now() - started > 8000) return resolve(false);
    setTimeout(check, 100);
  })();
});
ok('host sees the guest return after the guest socket dies', guestReturned === true,
  `connections=${rHostConnEvents.length}`);
ok('guest connection object survived its own socket death', !rgClosed && rgConn.open);
const afterGuestBlip = [];
rHostConnEvents[rHostConnEvents.length - 1].on('data', (d) => afterGuestBlip.push(d));
await sleep(200);
rgConn.send({ t: 'chat', text: 'still here' });
await sleep(400);
ok('game data flows again after the guest reconnect',
  afterGuestBlip.some((d) => d && d.t === 'chat'));

// ---------------------------------------------------------------- identify is absorbed by the relay
const idHost = new (newPeerFactory('idhost'))(PROTOCOL + 'IDX234', {});
await sleep(400);
const idGuestPeer = new (newPeerFactory('idguest'))();
const idConn = idGuestPeer.connect(PROTOCOL + 'IDX234', { label: 'rivercade-v1', metadata: { name: 'IdGuest' } });
await new Promise((resolve) => {
  if (idConn.open) return resolve();
  idConn.on('open', resolve);
  setTimeout(resolve, 3000);
});
const idInbox = [];
idConn.on('data', (d) => idInbox.push(d));
await sleep(300);
ok('guest never receives the legacy identify message',
  !idInbox.some((d) => d && d.type === 'identify'));

rGuest.destroy();
rgConn.close && !rgConn._closed && rgConn.close();
rHost.destroy();
idGuestPeer.destroy();
idConn.close && !idConn._closed && idConn.close();
idHost.destroy();
vG1.destroy(); vG2.destroy(); vHost.destroy();
vg1Conn.close(); vg2Conn.close();

prober.destroy();
probeHost.destroy();
lostPeer.destroy();
guestPeer.destroy();

console.log(`\n${failures === 0 ? 'ALL CLIENT CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
server.kill();
process.exit(failures === 0 ? 0 : 1);
