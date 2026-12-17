#!/usr/bin/env python3
"""Sections 7-14 and appendices."""
import sys
sys.path.insert(0, '/home/user/uploads/docs')
from _docx_helpers import *   # noqa
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH


def section_7():
    page_break()
    doc.add_heading('7  Real-time synchronisation', level=1)

    doc.add_heading('7.1  Simulation and network rates', level=2)
    para('Three rates are deliberately different, each for a distinct reason.')
    table(['Rate', 'Value', 'Purpose and rationale'],
          [['Physics step', '64 Hz (fixed)',
            'A fixed timestep decouples simulation from display. A 30 fps phone and a 144 Hz laptop '
            'produce identical raft motion, which is essential when one machine determines the world state.'],
           ['Network snapshot', '30 Hz',
            'Half the physics rate is sufficient for smooth remote motion once interpolated, and halves '
            'bandwidth. This is the standard trade for non-twitch titles.'],
           ['Render delay', '80 ms',
            'Guests render slightly in the past so that a late snapshot still arrives before it is '
            'needed. This converts jitter into smooth motion at the cost of imperceptible latency.']],
          widths=[3.2, 2.8, 10.4])

    doc.add_heading('7.2  Snapshot packet layout', level=2)
    para('Snapshots are fixed-width records of 50 Int16 values — 100 bytes — one record per raft. '
         'A four-player race therefore produces a 400-byte frame, roughly 12 KB per second per guest. '
         'Fixed width is important: the guest validates a frame by dividing its length by 100 and '
         'comparing the result with the raft count, so a truncated or misaligned frame is rejected '
         'rather than misread.')

    doc.add_heading('7.3  Client interpolation', level=2)
    para('The guest buffers arriving snapshots and renders at a point 80 ms behind the newest one. It '
         'then interpolates position, velocity, orientation and per-player state between the two '
         'bracketing snapshots. Angular values use shortest-arc interpolation so a raft never spins '
         'the wrong way across the 0 to 2π boundary. If the gap in depth between snapshots exceeds '
         'ten units — a respawn or a large correction — interpolation is abandoned and the newer '
         'snapshot is applied directly, avoiding a visible glide across the river.')

    doc.add_heading('7.4  Resilience mechanisms', level=2)
    table(['Condition', 'Symptom without mitigation', 'Mechanism'],
          [['Packet loss', 'The raft stutters or jumps.', 'Each snapshot carries an independent absolute state; a lost frame is simply not needed.'],
           ['Out-of-order arrival', 'An older position overwrites a newer one.', 'Sequence numbers reject any frame older than the newest accepted one.'],
           ['Sequence wrap', 'Ordering breaks after 30 000 frames.', 'Comparison is modular, and a gap larger than half the range is treated as stale.'],
           ['Jitter', 'Uneven motion.', 'The 80 ms render delay plus interpolation smooths arrival timing.'],
           ['Slow recipient', 'One lagging guest degrades the room.', 'Snapshots are skipped while the send buffer exceeds 24 KB, so a slow client misses frames instead of slowing others.'],
           ['Silent disconnect', 'The room waits indefinitely.', 'Ping every 20 s; three missed intervals close the socket and notify the room.'],
           ['Stale session', 'A late reply from an abandoned room corrupts the lobby.', 'A session counter is incremented on every connect and disconnect; callbacks ignore replies from a superseded session.'],
           ['Host silence', 'A frozen screen with no explanation.', 'The guest raises a connection-lost dialog after 12 s without a snapshot.']],
          widths=[3.2, 5.2, 8.0], size=8.5)


def section_8():
    page_break()
    doc.add_heading('8  Network technology stack', level=1)
    para('The following technologies are employed, ordered from the physical link upward. Each entry '
         'states what it contributes to this system specifically.')
    table(['Layer', 'Technology', 'Role in this system'],
          [['Link', 'Ethernet / Wi-Fi', 'Physical carriage. Campus access points are where blocking policy is applied.'],
           ['Network', 'IPv4 / IPv6, NAT', 'Addressing and routing. NAT is the reason peer-to-peer failed: two private hosts cannot address each other directly.'],
           ['Transport', 'TCP', 'Reliable, ordered byte stream beneath the WebSocket. Chosen over UDP because raft state must never be reordered or silently lost by the network itself.'],
           ['Security', 'TLS 1.2 / 1.3', 'Encryption, integrity and server authentication for the whole session. Permits wss:, satisfies the browser microphone requirement and prevents observation of room traffic.'],
           ['Session', 'RFC 6455 WebSocket', 'Full-duplex messaging with 2 to 14 bytes of overhead per message, versus hundreds for repeated HTTP requests. Survives NAT because the client always initiates.'],
           ['Application (setup)', 'DNS, HTTP/1.1 and HTTP/2', 'Name resolution and delivery of the static application. Cache validating headers reduce repeat load.'],
           ['Application (game)', 'Custom JSON control and Int16 binary', 'Room control, chat and effects as JSON; high-frequency gameplay as compact binary.'],
           ['Presentation', 'Canvas 2D, Web Audio', 'Rendering and synthesised sound. Listed for completeness of the client stack.'],
           ['Client persistence', 'Service Worker, Cache API', 'Offline installation and instant repeat loads; the transport shim is cached so offline sessions still initialise.'],
           ['Server runtime', 'Node.js http, crypto, net', 'Static delivery and the WebSocket implementation. No third-party packages.'],
           ['Legacy fallback', 'WebRTC, ICE, STUN, TURN, PeerJS', 'Retained for LAN and unrestricted networks where a direct path is preferable.']],
          widths=[2.8, 4.0, 9.6], size=8.5)


def section_9():
    doc.add_heading('9  Security considerations', level=1)
    table(['Area', 'Measure', 'Notes'],
          [['Transport confidentiality', 'TLS on every connection',
            'Gameplay packets, room codes and chat are encrypted in transit and cannot be observed on the local network.'],
           ['Server authentication', 'Standard certificate validation',
            'The browser verifies the relay certificate; a man-in-the-middle cannot impersonate the relay.'],
           ['Handshake integrity', 'SHA-1 digest of key and GUID, Base64 encoded',
            'SHA-1 is used here only because RFC 6455 mandates it for the handshake acceptance token. It is not used for confidentiality and is not relied upon for integrity.'],
           ['Room code unpredictability', 'crypto.getRandomValues, 32-symbol alphabet',
            'Codes come from a cryptographic source, not Math.random, so the next code cannot be predicted. Six characters give about 1.07 billion combinations.'],
           ['Room isolation', 'Routing by connection id held server-side',
            'A guest cannot address another guest: payloads only travel between a guest and the host of its own room.'],
           ['Abuse resistance', '240 frames per second, 64 KB maximum frame',
            'A single socket cannot exhaust memory or saturate the event loop; exceeding either limit closes the socket.'],
           ['Malformed input', 'Structural validation on every message',
            'Messages are type-checked and range-clamped before use; unparsable frames are discarded.'],
           ['Identity spoofing', 'Sender tag attached by the relay, not the client',
            'A guest cannot claim to be another guest, because the relay stamps the true connection id.'],
           ['Static file exposure', 'Path prefix check and deny-list',
            'Requests resolving outside the repository root, or targeting the server directory or dotfiles, are refused.'],
           ['Known residual risks', 'Host authority is trusted',
            'A modified host client could misreport the world. Closing this requires server-side simulation, which is out of scope (section 13).']],
          widths=[3.4, 4.6, 8.4], size=8.5)


def section_10():
    page_break()
    doc.add_heading('10  Performance characteristics', level=1)
    table(['Metric', 'Value', 'Derivation'],
          [['Input packet', '12 bytes', 'Six Int16 fields.'],
           ['Snapshot per raft', '100 bytes', 'Fifty Int16 fields.'],
           ['Snapshot for four rafts', '400 bytes', 'Four records plus one frame header.'],
           ['Guest bandwidth, downstream', '≈ 12 KB/s', '400 bytes at 30 Hz.'],
           ['Guest bandwidth, upstream', '≈ 0.4 KB/s', '12 bytes at 30 Hz.'],
           ['Host bandwidth, four guests', '≈ 48 KB/s', 'Four times the downstream figure.'],
           ['Added latency versus direct', 'One hop', 'Geographic distance between player and relay.'],
           ['Server work per packet', 'Constant time', 'One map lookup and one write; no parsing of gameplay payloads.'],
           ['Server memory per room', 'A few kilobytes', 'Socket handles and member records only.'],
           ['Comparison: 1080p video', 'Megabits per second', 'This game transmits roughly one thousandth as much, because it sends a description of the world rather than images of it.']],
          widths=[4.0, 4.2, 8.2], size=8.5)
    callout('Operational implication',
            'Because the relay performs no simulation and copies each packet once, a modest instance '
            'can serve hundreds of concurrent rooms. The dominant cost is the number of open sockets, '
            'not the volume of data.',
            fill='EEF7F8', border='0B6B7A', title_color=TEAL)


def section_11():
    doc.add_heading('11  Testing and verification', level=1)

    doc.add_heading('11.1  Test strategy', level=2)
    para('Manual clicking cannot reliably reveal protocol defects such as a missing sender tag or a '
         'dropped frame. Testing therefore drives the real server with real WebSocket clients and '
         'asserts on what each participant actually receives. Two suites run against an in-process '
         'server instance on an ephemeral port.')
    table(['Suite', 'File', 'Checks', 'Scope'],
          [['Protocol', 'server/relay.test.mjs', '19',
            'Room creation, duplicate codes, joins, missing rooms, JSON and binary forwarding, targeted '
            'versus broadcast delivery, disconnects, probe labelling, static serving, health endpoint.'],
           ['Client integration', 'server/client.test.mjs', '22',
            'The exact call sequence the game performs, through net.js: metadata handshake, Int16 input '
            'reaching the correct player, snapshots arriving as ArrayBuffer, probe flow, teardown in both directions.']],
          widths=[2.8, 4.0, 1.6, 8.0], size=8.5)
    para('Invocation:', bold=True, space_after=3, space_before=4)
    code_block(['npm run test:net', '',
                '# runs both suites; exits non-zero if any assertion fails'])

    doc.add_heading('11.2  Defect log from verification', level=2)
    para('The first implementation of the relay failed its own tests. Each defect below was found by '
         'the automated suites, not by inspection, and each is recorded with its lesson.')
    table(['ID', 'Defect', 'Effect', 'Resolution'],
          [['V-01', 'Mask bit set on server-to-client frames while the payload was left unmasked.',
            'Every browser rejected the connection immediately with "Frame cannot be masked".',
            'The mask bit is now cleared on all server frames. Per RFC 6455, only clients mask.'],
           ['V-02', 'The relay wrote each inbound frame back to its sender.',
            'Clients received their own messages and room state duplicated.',
            'The echo was removed; the relay forwards and never replies to the origin with the same payload.'],
           ['V-03', 'Text frames were delivered as raw strings.',
            'The game tests typeof before acting, so every JSON message was silently discarded; the lobby froze with no error.',
            'The shim now parses text frames and emits objects, mirroring PeerJS exactly.'],
           ['V-04', 'Forwarded guest packets carried no sender identity.',
            'One player\'s input could be applied to another player\'s raft.',
            'The relay emits a payload tag naming the sender immediately before each forwarded frame; delivery is ordered so the host pairs them correctly.'],
           ['V-05', 'The remote-close handler was missing from the connection prototype.',
            'An exception was thrown whenever a peer disconnected.',
            'The handler now exists on the prototype and is used by every connection path.'],
           ['V-06', 'Binary frames arrived as Blob rather than ArrayBuffer.',
            'Snapshot parsing failed on every frame in the browser.',
            'binaryType is set to arraybuffer on every socket the shim opens.'],
           ['V-07', 'The probe label was lost in the handshake.',
            'Quick-match could not distinguish a lobby probe from a gameplay connection.',
            'The label travels in the hello message and is preserved on the host connection.'],
           ['V-08', 'The host received its own room broadcasts.',
            'The crew list could duplicate.',
            'Host-originated broadcasts are no longer looped back to the host.']],
          widths=[1.4, 5.2, 5.0, 4.8], size=8)

    doc.add_heading('11.3  Results summary', level=2)
    table(['Suite', 'Passed', 'Failed', 'Status'],
          [['Protocol (relay.test.mjs)', '19', '0', 'Pass'],
           ['Client integration (client.test.mjs)', '22', '0', 'Pass'],
           ['Inline game script syntax check', '—', '0', 'Pass'],
           ['Outline script check (net.js)', '—', '0', 'Pass'],
           ['Static asset delivery, all endpoints', '—', '0', 'Pass']],
          widths=[7.0, 3.0, 3.0, 3.4])
    callout('Verification statement',
            'All 41 automated checks pass against a live relay instance. Static delivery was confirmed '
            'for the game page, transport shim, web manifest, service worker and health endpoint. The '
            'inline game script and the shim both pass syntax validation. No manual step is required '
            'to reproduce these results.',
            fill='F2F9F4', border='2E8B57', title_color=GREEN)


def section_12():
    page_break()
    doc.add_heading('12  Deployment and operations', level=1)

    doc.add_heading('12.1  Deployment models', level=2)
    table(['Model', 'Suitability', 'Configuration'],
          [['Self-hosted Node.js (Render, Railway, Fly.io, VPS, Docker)',
            'Recommended. Runs the relay and serves the game from one origin.',
            'node server/relay.mjs; set PORT as required. Set the raft-relay-url meta tag only if the game is served elsewhere.'],
           ['Static host with a separate relay',
            'Supported. Required where the primary host cannot hold a WebSocket, such as Vercel static hosting.',
            'Host the game as before; deploy the relay to a Node host; set <meta name="raft-relay-url" content="wss://relay.example.com/relay">.'],
           ['Local development',
            'Recommended for testing.',
            'npm run dev, then open http://localhost:8787 on both machines.'],
           ['Desktop application',
            'Unchanged.',
            'The bundled application loads the shim from the local vendor directory; the relay endpoint is configurable as above.']],
          widths=[4.4, 5.0, 7.0], size=8.5)

    callout('Deployment constraint',
            'Vercel static hosting cannot hold a WebSocket open. Deploying the relay there will not '
            'work; the relay must run where a long-lived TCP connection is permitted. This is a '
            'platform property, not a defect in the relay.',
            fill='FDF3F2', border='C0392B', title_color=RED)

    doc.add_heading('12.2  Operational monitoring', level=2)
    table(['Signal', 'Endpoint or method', 'Expected'],
          [['Liveness', 'GET /healthz', 'HTTP 200 with ok true'],
           ['Room count', 'healthz rooms field', 'Number of live rooms'],
           ['Open sockets', 'healthz sockets field', 'Rooms multiplied by participants'],
           ['Process uptime', 'healthz uptime field', 'Seconds since start'],
           ['Error visibility', 'Server standard output', 'Handler exceptions logged with context']],
          widths=[3.6, 5.6, 7.2], size=8.5)

    doc.add_heading('12.3  Retention and cleanup', level=2)
    bullet('A room is deleted the moment its host disconnects, and its code is immediately reusable.')
    bullet('Guest departures remove the member record and notify the host.')
    bullet('A room with no traffic for 60 minutes is closed and removed.')
    bullet('Sockets silent for 60 seconds are closed by the heartbeat.')

    doc.add_heading('12.4  Rollback', level=2)
    para('Set the raft-relay-url meta tag to "off". Every client then selects the original '
         'peer-to-peer transport at its next connection, with no code change and no redeployment. '
         'The relay may then be stopped. This is the recommended rollback path.')


def section_13():
    page_break()
    doc.add_heading('13  Known limitations and future work', level=1)
    para('The limitations below are understood and accepted. Each is stated with its cause and the '
         'work required to address it, so that review can weigh the trade explicitly.')
    table(['Limitation', 'Cause', 'Path to resolution'],
          [['Voice chat unavailable on WebRTC-blocking networks',
            'Voice requires real-time media, which a packet relay does not carry.',
            'Route audio through a media server over the same 443 path, or accept text-only chat on restrictive networks.'],
           ['Single relay is a single point of failure',
            'One process holds all rooms in memory.',
            'Run several instances behind a load balancer with sticky sessions, or move room state to shared storage.'],
           ['Relay adds one hop of latency',
            'Traffic travels player to relay to player rather than directly.',
            'Accept; or attempt direct connection first and fall back to the relay on failure.'],
           ['Host authority is trusted',
            'Clients cannot verify the host\'s reported state.',
            'Move simulation to the server, at substantially higher operating cost.'],
           ['No server-side game validation',
            'The relay does not understand gameplay.',
            'Same as above; also enables anti-cheat and authoritative scoring.'],
           ['Room codes are short',
            'Six characters favour readability over entropy.',
            'Rate-limit join attempts per address, or lengthen codes if abuse is observed.'],
           ['No persistence',
            'Rooms exist only in memory.',
            'Persist match results if leaderboards across sessions are required.']],
          widths=[4.0, 5.0, 7.4], size=8.5)


def section_14():
    doc.add_heading('14  Conclusion', level=1)
    para('The reported defect was not a coding error but a transport choice incompatible with the '
         'networks our players actually use. WebRTC assumes the network will permit a direct path '
         'between two clients; restricted networks are configured on the opposite assumption. No '
         'amount of additional STUN or TURN infrastructure changes that, because the blocked resource '
         'is the path itself.')
    para('The delivered solution moves room traffic onto secure WebSocket over port 443 — the one '
         'outbound channel that restricted networks must keep open. All room data terminates at a '
         'relay that we operate, forwards packets and holds no game logic. Because the shim reproduces '
         'the API the game already used, the change required no modification to gameplay, physics, '
         'scoring or rendering, and the original peer-to-peer transport remains available as an '
         'automatic fallback.')
    para('Verification consists of 41 automated checks executed against a live server, which '
         'identified eight genuine protocol defects during development. All now pass. The system runs '
         'without third-party dependencies and is deployable to any environment that permits '
         'long-lived connections.')
    callout('Recommendation',
            'Approve version 1.0 for production. Deploy the relay to a Node-capable host, retain the '
            'peer-to-peer fallback, and monitor the health endpoint. Voice chat on restrictive networks '
            'should be tracked as a separate work item.',
            fill='F2F9F4', border='2E8B57', title_color=GREEN)


def section_appendix():
    page_break()
    doc.add_heading('Appendix A — File manifest', level=1)
    table(['Path', 'Type', 'Purpose'],
          [['index.html', 'Modified', 'Game client. Loads the transport shim, adds the relay configuration meta tag, prefers the relay in its peer loader, guards voice calls, updates network error guidance.'],
           ['net.js', 'New', 'Transport shim. Selects the relay or peer-to-peer, presents a PeerJS-compatible API, normalises payloads.'],
           ['server/relay.mjs', 'New', 'Relay server. Static delivery, WebSocket implementation, room registry, limits.'],
           ['server/relay.test.mjs', 'New', '19 protocol checks.'],
           ['server/client.test.mjs', 'New', '22 client integration checks.'],
           ['manifest.webmanifest', 'New', 'Web application manifest; was referenced but absent.'],
           ['sw.js', 'Modified', 'Caches the transport shim; cache version incremented.'],
           ['package.json', 'Modified', 'Added dev, serve and test:net scripts; includes net.js in the desktop build; corrected the vendor path.'],
           ['README.md', 'Modified', 'Points to the networking documentation.'],
           ['NETWORKING.md', 'New', 'Deployment and rationale notes.'],
           ['PRESENTATION.html', 'New', 'Stakeholder briefing deck.'],
           ['docs/architecture.svg', 'New', 'Figure 1 source.'],
           ['docs/architecture.png', 'New', 'Figure 1 rendered.'],
           ['docs/TECHNICAL_DESIGN_DOCUMENT.docx', 'New', 'This document.']],
          widths=[5.6, 2.4, 8.4], size=8.5)

    doc.add_heading('Appendix B — Configuration reference', level=1)
    para('Server environment variables:', bold=True, space_after=3)
    table(['Variable', 'Default', 'Purpose'],
          [['PORT', '8787', 'Listening port.'],
           ['HOST', '0.0.0.0', 'Bind address. Use 127.0.0.1 behind a reverse proxy.']],
          widths=[3.0, 2.6, 10.8], size=8.5)
    para('Client configuration:', bold=True, space_after=3, space_before=6)
    table(['Setting', 'Value', 'Effect'],
          [['<meta name="raft-relay-url">', 'empty', 'Use the same-origin endpoint at /relay.'],
           ['<meta name="raft-relay-url">', 'wss://host/relay', 'Use the specified relay.'],
           ['<meta name="raft-relay-url">', 'off or none', 'Disable the relay; use peer-to-peer only.'],
           ['Query ?relay=wss://host/relay', 'URL', 'Override without redeployment.'],
           ['Query ?relay=off', 'URL', 'Force peer-to-peer for one session.'],
           ['<meta name="raft-public-url">', 'URL', 'Base address used when copying invitation links.']],
          widths=[5.4, 3.4, 7.6], size=8.5)
    para('npm scripts:', bold=True, space_after=3, space_before=6)
    table(['Script', 'Command', 'Purpose'],
          [['npm run dev / serve', 'node server/relay.mjs', 'Run the relay and serve the game locally.'],
           ['npm run test:net', 'both suites', 'Execute all 41 checks.'],
           ['npm run vendor', 'node vendor.mjs', 'Download the local asset copies used by the desktop build.'],
           ['npm start', 'vendor, then electron .', 'Launch the desktop application.']],
          widths=[3.6, 4.6, 8.2], size=8.5)

    page_break()
    doc.add_heading('Appendix C — Glossary', level=1)
    table(['Term', 'Definition'],
          [['Authoritative', 'The single source of truth for game state; here, the host.'],
           ['Backpressure', 'Throttling outbound data when the receiver cannot keep up.'],
           ['Buffer', 'Holding area for data awaiting delivery or processing.'],
           ['Client', 'The player\'s browser application.'],
           ['Close code', 'A number in a WebSocket close frame describing why a connection ended.'],
           ['Connection id', 'A random identifier the relay assigns to each socket.'],
           ['DNS', 'Domain Name System; resolves names to IP addresses.'],
           ['Framing', 'The byte structure that delimits individual WebSocket messages.'],
           ['Heartbeat', 'Periodic traffic proving a connection is still alive.'],
           ['Hole punching', 'Tricking two NAT devices into accepting a direct connection.'],
           ['Host', 'The player whose machine simulates and owns the state.'],
           ['ICE', 'Interactive Connectivity Establishment; tries candidate paths in order.'],
           ['Interpolation', 'Blending between two known states to estimate an intermediate one.'],
           ['Jitter', 'Variation in packet arrival timing.'],
           ['Latency', 'Delay between sending and receiving.'],
           ['Magic number', 'A fixed field value identifying a message type (1901 input, 1701 snapshot).'],
           ['Masking', 'XOR-scrambling of client frames, mandated by RFC 6455.'],
           ['NAT', 'Network Address Translation; shares one public address among many hosts.'],
           ['Opcode', 'Field identifying a WebSocket frame kind: text, binary, close, ping, pong.'],
           ['Port', 'Numeric door on an address; 443 for TLS-protected web traffic.'],
           ['Relay', 'A server that forwards messages between parties that cannot connect directly.'],
           ['Room code', 'A six-character identifier for a live room.'],
           ['Sequence number', 'A counter used to order and deduplicate snapshots.'],
           ['Snapshot', 'A complete description of the world at one instant.'],
           ['STUN', 'A service reporting the public address of a NATed client.'],
           ['TURN', 'A relay for WebRTC traffic, conventionally on port 3478.'],
           ['TLS', 'Transport Layer Security; encryption and authentication for a connection.'],
           ['Transport', 'The mechanism by which messages travel: relay or peer-to-peer.'],
           ['UDP', 'User Datagram Protocol; fast and connectionless, commonly blocked outbound.'],
           ['WebSocket', 'A protocol for full-duplex messaging over a single TCP connection.'],
           ['WSS', 'WebSocket over TLS.']],
          widths=[3.4, 13.0], size=8.5)


