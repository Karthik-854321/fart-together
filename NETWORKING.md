# Online play: why it failed on restricted Wi-Fi, and how it works now

## The diagnosis

The game used **WebRTC/PeerJS**. That needs three things, and a college/office/hotel
network blocks the last two:

1. a signalling service (PeerJS's public server),
2. a **direct UDP hole-punch** between players, or
3. a **TURN relay** on port 3478 or similar.

Games like Skribbl, Gartic Phone and Jackbox work on those networks because they never do
any of that. Their "room code" is just a row in a database, and every packet travels over
**WSS (secure WebSocket) on port 443** — the same channel as normal HTTPS browsing. A
firewall cannot block it without breaking the entire web.

That was the whole difference. No amount of extra STUN/TURN servers can fix it, because
the blocked thing is the transport itself.

## The fix

A small relay server (`server/relay.mjs`) plus a transport shim (`net.js`).

```
before:  player <--WebRTC/UDP/TURN--> player          (blocked on campus wifi)
after:   player <--WSS :443--> relay <--WSS :443--> player   (works everywhere)
```

- The **host** keeps authority: it simulates the physics and broadcasts snapshots.
- The relay forwards packets between host and guests. It never runs game logic.
- Binary frames (input, snapshots) are passed through untouched, so the wire format and
  the game loop are unchanged.
- `net.js` exposes the same surface the game already called (`new Peer(...)`,
  `peer.connect()`, `conn.send()`, `on('data')`), so `index.html` needed no rewrite.
- If no relay endpoint is configured, it falls back to the original PeerJS/WebRTC path
  automatically. Nothing is lost, the new route is just preferred.

## Running it

Locally:

```bash
npm run dev          # http://localhost:8787  (serves the game AND the relay)
```

Open the printed URL on both machines. Room codes now travel over the relay.

The server has **zero npm dependencies** — it implements the WebSocket handshake and
framing itself, so it runs on any Node 18+ host.

### Deploying to a host that runs Node

Render, Railway, Fly.io, Replit, a VPS, Docker — anything that can run `node`:

```bash
node server/relay.mjs          # PORT and HOST come from env vars (default 8787 / 0.0.0.0)
```

It serves the static game files *and* the `/relay` WebSocket endpoint on one port, so one
service is enough. Health check: `GET /healthz`.

### Deploying to Vercel

Vercel's static hosting cannot hold a WebSocket open, so the relay must live elsewhere.
Two options:

1. **Ordered setup (recommended):** deploy the game to Vercel as before, and deploy
   `server/relay.mjs` to any Node host. Then point the game at it by filling in the meta
   tag near the top of `index.html`:

   ```html
   <meta name="raft-relay-url" content="wss://your-relay.onrender.com/relay">
   ```

2. Run everything on the Node host and skip Vercel.

You can also override at runtime without redeploying: `?relay=wss://host/relay`, or
`?relay=off` to force the old PeerJS path.

## What still does not work

- **Voice chat** needs WebRTC media, which the relay cannot carry. On a network that
  blocks WebRTC, text chat works and voice does not. `toggleMic()` degrades gracefully
  instead of throwing.
- **A single relay process** is a single point of failure. For a class or a group of
  friends that is fine. For public scale you would want sticky sessions or a shared
  pub/sub layer, which is out of scope here.

## Verifying

```bash
npm run test:net
```

Runs two suites against a real server instance:

- `server/relay.test.mjs` — 19 checks: room creation, duplicate codes, joins, missing
  rooms, JSON and binary forwarding, targeted vs broadcast messages, disconnects,
  probe labelling, static serving.
- `server/client.test.mjs` — 22 checks: the exact call sequence the game makes, through
  `net.js`, including metadata handshake, `Int16Array` input packets reaching the right
  player, snapshots arriving as `ArrayBuffer`, and host/guest teardown.

## Files added or changed

| File | Change |
| --- | --- |
| `server/relay.mjs` | new — relay + static server, zero dependencies |
| `net.js` | new — transport shim, relay first with PeerJS fallback |
| `index.html` | loads `net.js`, adds `raft-relay-url` meta, `loadPeer()` prefers the relay, voice calls guarded, error copy updated |
| `sw.js` | caches `net.js`, cache bumped to v7 |
| `package.json` | `dev`/`serve`/`test:net` scripts, `net.js` in the electron build |
| `manifest.webmanifest` | added earlier (was referenced but missing) |
