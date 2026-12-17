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

## Voice chat on the same path

WebRTC *media* needs UDP or a TURN relay — the exact thing restricted networks block —
so voice does not use it. Instead (`voice.js`):

```
mic → AudioContext → resample to 16 kHz mono → 40 ms int16 frames
    → the SAME room connection (relay WS or data channel) → host → other guests
```

- Frames are `[0x56][flags][seq][PCM…]`, intercepted in `net.js` so the game loop
  never sees them; the host forwards each frame to every *other* guest (`voice-route`
  tag on the relay names the target).
- Playback schedules frames ~80 ms ahead on the audio clock — a small jitter buffer.
  Late frames become silence, clock drift re-syncs instead of creeping.
- A silence gate skips quiet frames, so an open mic costs ~0 bandwidth when nobody
  talks (~32 KB/s per active speaker).
- Works on every network where the game itself works, including college wifi.

## Surviving flaky wifi

Both sides treat a dead socket as a recoverable outage, not a disconnect:

- **Guest:** if the host's socket dies (or its own does), it re-hellos the same room
  code with backoff for ~7 s. The connection object survives, so the game never sees
  a close unless rejoining ultimately fails.
- **Host:** reopens the same room code (1 s / 2 s / 4 s backoff). Waiting guests
  rejoin automatically under their existing connection ids.
- Mid-race recovery (rejoining *during* a run) is not supported yet: the host rejects
  joins while the crew is on the river, exactly as before.

## What still does not work

- **Mid-game reconnect:** a player dropped during a run must return to the dock and
  rejoin a new run (lobby reconnects are automatic).
- **A single relay process** is a single point of failure. For a class or a group of
  friends that is fine. For public scale you would want sticky sessions or a shared
  pub/sub layer, which is out of scope here.

## Verifying

```bash
npm run test:net       # server suites (Node 18+ with --experimental-websocket on 18/20)
npm run test:browser   # two real Chromium pages against a real relay (Playwright)
npm run test           # both
```

- `server/relay.test.mjs` — 24 checks: rooms, duplicate codes, joins, JSON/binary
  forwarding, targeted vs broadcast, `voice-route` targeting, `identify` absorption,
  flood cut-off (1008), probe labelling, static serving.
- `server/client.test.mjs` — 38 checks: the exact call sequence the game makes through
  `net.js` — including the guest announcing itself *before* `connect()` (the bug that
  hung every room-code join), voice frames arriving as `voice` events and never as
  game data, targeted host→guest voice, host socket death → room reopen → automatic
  guest rejoin, guest socket death → transparent rejoin, and teardown.
- `server/browser_test.py` — 17 checks in real Chromium: create room → join by code →
  chat → both mics live with voice frames in both directions → graphics tier applied
  (SwiftShader lands on tier 0: 1× resolution, no shadows, 30 fps cap, grain off) →
  launch → both pages playing with live snapshots → zero page errors.

## Files added or changed

| File | Change |
| --- | --- |
| `server/relay.mjs` | relay + static server, zero dependencies; voice-route targeting, identify absorbed, 512 msg/s + 3 MB/s budgets |
| `net.js` | transport shim: relay first with PeerJS fallback, guest self-announce, `new Peer(options)` detection, voice frame routing, transparent host/guest reconnect |
| `voice.js` | microphone capture, 16 kHz resampling, silence gate, jitter-buffered playout over the room connection |
| `index.html` | loads `net.js` + `voice.js`, graphics tier detection (low/mid/high) with per-tier renderer settings and adaptive degrade, mic UI rewired to `Voice`, test hook `window.__test` |
| `sw.js` | caches `voice.js`, cache bumped to v8 |
| `package.json` | `dev`/`serve`/`test:net`/`test:browser`/`test` scripts, `net.js`+`voice.js` in the electron build |
| `server/browser_test.py` | new — Playwright end-to-end test |
