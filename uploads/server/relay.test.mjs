// End-to-end relay test: a host peer + two guest peers, exercising the exact message
// shapes the game uses (JSON control packets and Int16Array binary frames).
// Runs the real server in-process, so it validates the WebSocket framing too.
import { spawn } from 'node:child_process';
import net from 'node:net';

const PORT = Number(process.env.TEST_PORT || (19000 + Math.floor(Math.random() * 800)));
const server = spawn('node', ['server/relay.mjs'], {
  cwd: new URL('..', import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (d) => process.stdout.write('  [srv] ' + d));
server.stderr.on('data', (d) => process.stderr.write('  [srv!] ' + d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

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

/** Thin client mirroring net.js semantics: records everything it receives. */
class Client {
  constructor(role, code, name) {
    this.role = role; this.code = code; this.name = name;
    this.got = []; this.ready = false; this.ids = [];
    this.url = `ws://127.0.0.1:${PORT}/relay?room=${code}`;
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.binaryType = 'arraybuffer';
      this.ws.onopen = () => {
        this.ws.send(JSON.stringify({ type: 'hello', role: this.role, code: this.code, name: this.name, pid: 'peer-' + this.name, label: 'rivercade-v1' }));
      };
      this.ws.onmessage = (ev) => {
        const data = ev.data;
        if (typeof data === 'string') {
          let m; try { m = JSON.parse(data); } catch { this.got.push(data); return; }
          if (m.type === 'ready') { this.ready = true; this.id = m.id; resolve(this); return; }
          if (m.type === 'error') { reject(new Error(m.code + ': ' + m.message)); return; }
          if (m.type === 'pong' || m.type === 'room' || m.type === 'identify') { this.got.push(m); return; }
          this.got.push(m);
          return;
        }
        this.got.push(data);
      };
      this.ws.onerror = () => reject(new Error('socket error'));
    });
  }
  send(o) { this.ws.send(typeof o === 'string' ? o : JSON.stringify(o)); }
  sendBinary(arr) { this.ws.send(new Int16Array(arr).buffer); }
  close() { try { this.ws.close(); } catch {} }
}

await waitPort(PORT);
console.log('\n— relay end-to-end —');

// 1. host creates a room
const host = new Client('host', 'ABC234', 'HostPerson').connect ? await new Client('host', 'ABC234', 'HostPerson').connect() : null;
ok('host opens room ABC234', host.ready);

// 2. duplicate host code is rejected
let dupErr = '';
try { await new Client('host', 'ABC234', 'Imposter').connect(); } catch (e) { dupErr = e.message; }
ok('duplicate room code rejected', dupErr.includes('room-taken'), dupErr);

// 3. guest joins, host is told
const g1 = await new Client('guest', 'ABC234', 'GuestOne').connect();
ok('guest joins room', g1.ready);
await sleep(120);
const joined = host.got.find((m) => m && m.type === 'peer-joined');
ok('host receives peer-joined', !!joined, joined && joined.meta && joined.meta.name);

// 4. unknown room is reported as peer-unavailable
let missErr = '';
try { await new Client('guest', 'ZZZ999', 'Nobody').connect(); } catch (e) { missErr = e.message; }
ok('missing room -> peer-unavailable', missErr.includes('peer-unavailable'), missErr);

// 5. guest -> host JSON control packet
g1.send({ t: 'ping' });
await sleep(100);
ok('guest->host JSON forwarded', host.got.some((m) => m && m.t === 'ping'));

// 6. guest -> host chat
g1.send({ t: 'chat', text: 'ahoy' });
await sleep(100);
ok('guest->host chat forwarded', host.got.some((m) => m && m.t === 'chat' && m.text === 'ahoy'));

// 7. guest -> host BINARY input frame (12 bytes, magic 1901)
g1.sendBinary([1901, 500, -250, 90, 1, 7]);
await sleep(120);
const bin = host.got.find((d) => d instanceof ArrayBuffer);
ok('guest->host binary input forwarded', !!bin && bin.byteLength === 12,
  bin ? `magic=${new Int16Array(bin)[0]} x=${new Int16Array(bin)[1]}` : 'nothing');

// 8. host -> all guests, broadcast (bare payload)
host.send({ to: g1.id, payload: { t: 'welcome', slot: 1, code: 'ABC234' } });
await sleep(120);
ok('host->specific guest unwrapped', g1.got.some((m) => m && m.t === 'welcome' && m.slot === 1));

// 9. second guest gets broadcasts but not the targeted message
const g2 = await new Client('guest', 'ABC234', 'GuestTwo').connect();
await sleep(120);
host.send({ t: 'paused' });                       // bare broadcast
await sleep(120);
ok('broadcast reaches both guests', g1.got.some((m) => m && m.t === 'paused') && g2.got.some((m) => m && m.t === 'paused'));
ok('targeted message did not leak to guest two', !g2.got.some((m) => m && m.t === 'welcome' && m.slot === 1));

// 10. host -> guest BINARY snapshot passthrough
const snap = new Int16Array(50).fill(0); snap[0] = 1701; snap[1] = 3;
host.ws.send(snap.buffer);
await sleep(150);
const gsnap = g1.got.filter((d) => d instanceof ArrayBuffer && d.byteLength === 100)[0];
ok('host->guest binary snapshot forwarded', !!gsnap, gsnap ? `magic=${new Int16Array(gsnap)[0]}` : 'nothing');

// 11. guest leaves -> host notified, other guest still connected
g2.close();
await sleep(200);
ok('host told a guest left', host.got.some((m) => m && m.type === 'peer-left'));

// 12. host leaves -> guests told
host.close();
await sleep(200);
ok('guest told host left', g1.got.some((m) => m && m.type === 'host-left'));

// 13. room is gone afterwards
let goneErr = '';
try { await new Client('guest', 'ABC234', 'Late').connect(); } catch (e) { goneErr = e.message; }
ok('closed room no longer joinable', goneErr.includes('peer-unavailable'), goneErr);

// 14. probe label travels to the host
const host2 = await new Client('host', 'PRB111', 'ProbeHost').connect();
const probe = new Client('guest', 'PRB111', 'Prober');
probe.ws = null;
const probeConn = await (async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/relay?room=PRB111`);
  await new Promise((r) => (ws.onopen = r));
  ws.send(JSON.stringify({ type: 'hello', role: 'guest', code: 'PRB111', name: 'Prober', label: 'probe' }));
  await sleep(150);
  return ws;
})();
await sleep(150);
const pj = host2.got.find((m) => m && m.type === 'peer-joined');
ok('probe label reaches host', !!pj && pj.meta.label === 'probe', pj && pj.meta.label);

// 15. voice-route targeting: tag + binary reaches only the named guest
const ws = (url) => new Promise((resolve, reject) => {
  const s = new WebSocket(url);
  s.binaryType = 'arraybuffer';
  s.onopen = () => resolve(s);
  s.onerror = () => reject(new Error('socket error'));
});
const vHostRaw = await ws(`ws://127.0.0.1:${PORT}/relay?room=VOX999`);
const vJoined = [];
vHostRaw.onmessage = (ev) => { if (typeof ev.data === 'string') { try { const m = JSON.parse(ev.data); if (m.type === 'peer-joined') vJoined.push(m.id); } catch {} } };
vHostRaw.send(JSON.stringify({ type: 'hello', role: 'host', code: 'VOX999', name: 'VHost' }));
await sleep(150);
const vG1Raw = await ws(`ws://127.0.0.1:${PORT}/relay?room=VOX999`);
const vG1Inbox = [];
vG1Raw.onmessage = (ev) => { if (typeof ev.data !== 'string') vG1Inbox.push(ev.data); };
vG1Raw.send(JSON.stringify({ type: 'hello', role: 'guest', code: 'VOX999', name: 'VG1' }));
await sleep(150);
const vG2Raw = await ws(`ws://127.0.0.1:${PORT}/relay?room=VOX999`);
const vG2Inbox = [];
vG2Raw.onmessage = (ev) => { if (typeof ev.data !== 'string') vG2Inbox.push(ev.data); };
vG2Raw.send(JSON.stringify({ type: 'hello', role: 'guest', code: 'VOX999', name: 'VG2' }));
await sleep(250);
// Host names guest 1 for the next binary frame, then sends an untagged broadcast.
const target = vJoined[0];
ok('host learned guest ids for voice routing', vJoined.length >= 1, `joined=${vJoined.length}`);
if (target) {
  vHostRaw.send(JSON.stringify({ type: 'voice-route', to: target }));
  const voicePayload = new Uint8Array(1286); voicePayload[0] = 0x56;
  vHostRaw.send(voicePayload.buffer);
  await sleep(250);
  ok('voice-route frame reaches only the targeted guest',
    vG1Inbox.length === 1 && vG2Inbox.length === 0, `g1=${vG1Inbox.length} g2=${vG2Inbox.length}`);
  const plain = new Uint8Array(100); plain[0] = 0x11;
  vHostRaw.send(plain.buffer);
  await sleep(250);
  ok('untagged host binary still broadcasts after voice-route',
    vG1Inbox.length === 2 && vG2Inbox.length === 1, `g1=${vG1Inbox.length} g2=${vG2Inbox.length}`);
}
// identify is consumed by the relay, never forwarded to guests
const g1Strings = [];
const vG1Text = await ws(`ws://127.0.0.1:${PORT}/relay?room=VOX999`);
vG1Text.onmessage = (ev) => { if (typeof ev.data === 'string') g1Strings.push(ev.data); };
vG1Text.send(JSON.stringify({ type: 'hello', role: 'guest', code: 'VOX999', name: 'VG3' }));
await sleep(150);
vHostRaw.send(JSON.stringify({ type: 'identify', id: 'host-legacy-id', label: 'rivercade-v1' }));
await sleep(250);
ok('identify message is absorbed by the relay',
  !g1Strings.some((s) => s.includes('"identify"')), `${g1Strings.length} messages seen`);
vG1Raw.close(); vG2Raw.close(); vG1Text.close(); vHostRaw.close();

// 16. per-socket rate limit still bounds abusive floods
const flood = await ws(`ws://127.0.0.1:${PORT}/relay?room=VOX999`);
const floodClosed = new Promise((resolve) => { flood.onclose = (ev) => resolve(ev.code); });
flood.send(JSON.stringify({ type: 'hello', role: 'guest', code: 'VOX999', name: 'Flood' }));
await sleep(150);
for (let i = 0; i < 600; i++) flood.send(JSON.stringify({ t: 'spam', i }));
const floodCode = await Promise.race([floodClosed, sleep(3000).then(() => 0)]);
ok('socket flooding is cut off with 1008', floodCode === 1008, `close code=${floodCode}`);

// 17. static file serving + health
const health = await fetch(`http://127.0.0.1:${PORT}/healthz`).then((r) => r.json()).catch(() => null);
ok('health endpoint', !!health && health.ok === true, JSON.stringify(health));
const page = await fetch(`http://127.0.0.1:${PORT}/`).then((r) => r.text()).catch(() => '');
ok('relay serves the game html', page.includes('raft-together') || page.includes('<canvas'), page.length + ' bytes');
const netjs = await fetch(`http://127.0.0.1:${PORT}/net.js`).then((r) => r.text()).catch(() => '');
ok('relay serves net.js', netjs.includes('RaftNet'));

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
probeConn.close(); host2.close(); g1.close();
server.kill();
process.exit(failures === 0 ? 0 : 1);
