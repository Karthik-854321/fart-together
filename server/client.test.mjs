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
const guestClosed = await Promise.race([guestSawClose, sleep(2500).then(() => false)]);
ok('guest sees the host go away', guestClosed);
const disconnected = await Promise.race([guestSawDisconnect, sleep(1500).then(() => false)]);
ok('guest peer emits disconnected', disconnected);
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

prober.destroy();
probeHost.destroy();
lostPeer.destroy();
guestPeer.destroy();

console.log(`\n${failures === 0 ? 'ALL CLIENT CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
server.kill();
process.exit(failures === 0 ? 0 : 1);
