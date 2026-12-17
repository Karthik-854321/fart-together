#!/usr/bin/env python3
"""Raft Together — Technical Design Document generator."""
import sys, datetime
sys.path.insert(0, '/home/user/uploads/docs')
from _docx_helpers import *   # noqa
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH

DOC_NO = 'RT-TDD-001'
VERSION = '1.0'
TODAY = '10 December 2026'

# ══════════════════════════════════════════════════════════════ COVER
def cover():
    for _ in range(3):
        para(space_after=4)

    p = para('TECHNICAL DESIGN DOCUMENT', 11, bold=True, color=TEAL,
             align=WD_ALIGN_PARAGRAPH.LEFT, space_after=6)
    p.runs[0].font.all_caps = True

    para('Raft Together', 44, bold=True, color=NAVY, space_after=2)
    para('Online Multiplayer Networking', 26, bold=True, color=TEAL, space_after=8)
    para('Redesign of room-code play for restricted networks using a '
         'WebSocket relay on port 443', 13, italic=True, color=GREY, space_after=18)

    # coloured band under the title
    band = doc.add_table(rows=1, cols=1)
    band.autofit = False
    bc = band.cell(0, 0)
    bc.width = Cm(16.4)
    shade(bc, '0B6B7A')
    cell_borders(bc, '0B6B7A', sz='4')
    bp = bc.paragraphs[0]
    bp.paragraph_format.space_before = Pt(6)
    bp.paragraph_format.space_after = Pt(6)
    bp.paragraph_format.line_spacing = 1.0
    br = bp.add_run(' ')
    br.font.size = Pt(4)

    # second, narrower accent band
    band2 = doc.add_table(rows=1, cols=2)
    band2.autofit = False
    c1, c2 = band2.cell(0, 0), band2.cell(0, 1)
    c1.width = Cm(4.4)
    c2.width = Cm(12.0)
    shade(c1, '2E8B57')
    shade(c2, 'E8EFF2')
    for c in (c1, c2):
        cell_borders(c, 'FFFFFF', sz='2')
        pp = c.paragraphs[0]
        pp.paragraph_format.space_before = Pt(2)
        pp.paragraph_format.space_after = Pt(2)
        pp.paragraph_format.line_spacing = 1.0
        rr = pp.add_run(' ')
        rr.font.size = Pt(3)
    para(space_after=22)

    rows = [
        ('Document number', DOC_NO),
        ('Version', VERSION),
        ('Status', 'Submitted for review'),
        ('Date', TODAY),
        ('Author', 'Networking & Gameplay Engineer'),
        ('Prepared for', 'Engineering Management — Online Platform'),
        ('Classification', 'Internal'),
    ]
    t = doc.add_table(rows=0, cols=2)
    t.autofit = False
    for k, v in rows:
        cells = t.add_row().cells
        cells[0].width = Cm(5.6)
        cells[1].width = Cm(10.8)
        cell_borders(cells[0], 'E2EAEE')
        cell_borders(cells[1], 'E2EAEE')
        shade(cells[0], 'F7FAFB')
        pk = cells[0].paragraphs[0]
        pk.paragraph_format.space_after = Pt(4)
        rk = pk.add_run(k.upper())
        rk.bold = True
        rk.font.size = Pt(8.5)
        rk.font.color.rgb = LGREY
        pv = cells[1].paragraphs[0]
        pv.paragraph_format.space_after = Pt(4)
        rv = pv.add_run(v)
        rv.font.size = Pt(10.5)
        if k == 'Status':
            rv.bold = True
            rv.font.color.rgb = GREEN

    for _ in range(2):
        para(space_after=4)

    callout('Executive summary',
            'Room-code multiplayer failed on college, office and hotel networks while comparable '
            'browser games worked on the same connection. Root cause: the game transported gameplay '
            'over WebRTC, which requires a direct UDP path or a TURN relay on a non-standard port — both '
            'blocked by restricted firewalls. Peer-based browser games instead use secure WebSocket on '
            'port 443, the same path as ordinary HTTPS browsing. This document specifies a zero-dependency '
            'relay server and a transport shim that moves room traffic onto that path, while retaining the '
            'original peer-to-peer transport as an automatic fallback. The change is transparent to the '
            'existing game logic, adds no npm dependencies, and is validated by 41 automated '
            'end-to-end checks.', fill='EEF7F8', border='0B6B7A',
            title_color=TEAL)
    page_break()


# ══════════════════════════════════════════════════════════════ TOC
def toc():
    doc.add_heading('Contents', level=1)
    items = [
        ('1', 'Document control and revision history'),
        ('2', 'Introduction'),
        ('2.1', 'Purpose and scope'),
        ('2.2', 'Intended audience'),
        ('2.3', 'Definitions and terminology'),
        ('3', 'System overview'),
        ('3.1', 'Product summary'),
        ('3.2', 'Context and constraints'),
        ('3.3', 'Architecture at a glance'),
        ('4', 'Problem statement and root-cause analysis'),
        ('4.1', 'Reported defect'),
        ('4.2', 'Comparative analysis of working games'),
        ('4.3', 'Why STUN and TURN could not solve it'),
        ('4.4', 'Requirements derived from the analysis'),
        ('5', 'Solution architecture'),
        ('5.1', 'Design decisions'),
        ('5.2', 'Relay server specification'),
        ('5.3', 'Client transport shim specification'),
        ('5.4', 'Transport selection and fallback'),
        ('6', 'Protocol specification'),
        ('6.1', 'Transport and framing'),
        ('6.2', 'Control messages'),
        ('6.3', 'Binary payload formats'),
        ('6.4', 'Connection lifecycle'),
        ('6.5', 'Error catalogue'),
        ('7', 'Real-time synchronisation'),
        ('7.1', 'Simulation and network rates'),
        ('7.2', 'Snapshot packet layout'),
        ('7.3', 'Client interpolation'),
        ('7.4', 'Resilience mechanisms'),
        ('8', 'Network technology stack'),
        ('9', 'Security considerations'),
        ('10', 'Performance characteristics'),
        ('11', 'Testing and verification'),
        ('11.1', 'Test strategy'),
        ('11.2', 'Defect log from verification'),
        ('11.3', 'Results summary'),
        ('12', 'Deployment and operations'),
        ('13', 'Known limitations and future work'),
        ('14', 'Conclusion'),
        ('A', 'Appendix A — File manifest'),
        ('B', 'Appendix B — Configuration reference'),
        ('C', 'Appendix C — Glossary'),
    ]
    for num, title in items:
        indent = 0.55 if '.' in num else 0
        weight = True if '.' not in num else False
        p = doc.add_paragraph()
        p.paragraph_format.left_indent = Cm(indent)
        p.paragraph_format.space_after = Pt(3)
        r = p.add_run(f'{num}   ')
        r.bold = True
        r.font.size = Pt(10)
        r.font.color.rgb = TEAL
        r2 = p.add_run(title)
        r2.font.size = Pt(10.5 if weight else 10)
        r2.bold = weight
        if not weight:
            r2.font.color.rgb = GREY
    page_break()


# ══════════════════════════════════════════════════════════════ 1
def section_1():
    doc.add_heading('1  Document control and revision history', level=1)
    table(['Version', 'Date', 'Author', 'Change summary'],
          [['0.1', '08 Dec 2026', 'Networking Engineer',
            'Initial investigation. Expanded STUN list and added TURN candidates; recorded that the '
            'fault persisted on restricted networks.'],
           ['0.2', '09 Dec 2026', 'Networking Engineer',
            'Comparative analysis against peer browser titles identified port 443 WebSocket as the '
            'decisive difference. Relay approach selected.'],
           ['0.9', '10 Dec 2026', 'Networking Engineer',
            'Relay server and client transport shim implemented. Defects identified in self-test '
            '(section 11.2) and resolved.'],
           ['1.0', '10 Dec 2026', 'Networking Engineer',
            'Verification complete: 41 automated checks passing. Submitted for review.']],
          widths=[1.8, 2.6, 3.6, 8.4])

    doc.add_heading('Approvals', level=3)
    table(['Role', 'Name', 'Signature', 'Date'],
          [['Engineering Lead', '', '', ''],
           ['QA Lead', '', '', ''],
           ['Product Owner', '', '', '']],
          widths=[4.2, 4.0, 5.0, 3.2], zebra=False)
    callout('Review note',
            'This revision changes only the network transport layer. No gameplay, physics, scoring, '
            'audio or rendering logic was modified. The previous peer-to-peer transport remains '
            'available and is selected automatically whenever no relay endpoint is configured.')


# ══════════════════════════════════════════════════════════════ 2
def section_2():
    page_break()
    doc.add_heading('2  Introduction', level=1)

    doc.add_heading('2.1  Purpose and scope', level=2)
    para('This document describes the design, implementation and verification of a replacement '
         'transport layer for the online multiplayer component of Raft Together. It is written to '
         'allow another engineer to understand, operate, extend or audit the system without '
         'reference to the author.')
    para('In scope:', bold=True, space_after=3)
    bullet('the network transport used for room-code multiplayer;')
    bullet('the relay server, its protocol and its operational characteristics;')
    bullet('the client-side shim that selects and drives the transport;')
    bullet('real-time synchronisation behaviour over that transport;')
    bullet('the verification activities performed and their results.')
    para('Out of scope:', bold=True, space_after=3, space_before=6)
    bullet('gameplay, physics, scoring and rendering logic;')
    bullet('voice chat beyond a statement of its constraints (section 13);')
    bullet('account systems, matchmaking services and persistence;')
    bullet('the desktop (Electron) packaging pipeline.')

    doc.add_heading('2.2  Intended audience', level=2)
    table(['Audience', 'Recommended sections'],
          [['Engineering reviewers', '2, 4, 5, 6, 7, 10, 11'],
           ['Operations and deployment', '5.2, 10, 12'],
           ['QA and test engineers', '6.4, 6.5, 7.4, 11'],
           ['Product and support', '2.1, 3.1, 4.1, 13'],
           ['Security review', '9, 5.2, 12']],
          widths=[5.4, 11.0])

    doc.add_heading('2.3  Definitions and terminology', level=2)
    table(['Term', 'Meaning in this document'],
          [['Host', 'The player whose browser owns the authoritative game state and simulates the world.'],
           ['Guest', 'A joined player. Sends input and renders the host state; never simulates.'],
           ['Relay', 'Our server process. Forwards packets between host and guests; holds no game logic.'],
           ['Room code', 'A six-character code identifying a live room, e.g. K7M2QX.'],
           ['Snapshot', 'A compact binary description of the world sent from host to guests, 30×/s.'],
           ['Input packet', 'A 12-byte binary message carrying one guest\'s controls, 30×/s.'],
           ['WSS', 'WebSocket over TLS, conventionally on port 443.'],
           ['NAT', 'Network Address Translation; hides many devices behind one public address.'],
           ['STUN', 'A service that reports your public address as seen from outside.'],
           ['TURN', 'A relay for WebRTC media/traffic, conventionally on port 3478.'],
           ['ICE', 'The framework that gathers and tests candidate connection paths.'],
           ['Transport', 'The mechanism carrying messages: relay, or the legacy peer-to-peer path.']],
          widths=[3.4, 13.0])

    doc.add_heading('2.4  Reference documents', level=2)
    table(['Reference', 'Title'],
          [['RFC 6455', 'The WebSocket Protocol'],
           ['RFC 8446', 'The Transport Layer Security (TLS) Protocol Version 1.3'],
           ['RFC 9110', 'HTTP Semantics'],
           ['RFC 8445', 'Interactive Connectivity Establishment (ICE)'],
           ['RFC 8489', 'Session Traversal Utilities for NAT (STUN)'],
           ['RFC 8656', 'Traversal Using Relays around NAT (TURN)'],
           ['—', 'NETWORKING.md — deployment notes in the source repository'],
           ['—', 'PRESENTATION.html — briefing deck for non-technical stakeholders']],
          widths=[3.4, 13.0])


# ══════════════════════════════════════════════════════════════ 3
def section_3():
    page_break()
    doc.add_heading('3  System overview', level=1)

    doc.add_heading('3.1  Product summary', level=2)
    para('Raft Together is a physics-based co-operative obstacle course in which one to four players '
         'share a single raft, or up to sixteen players race in teams. The game is delivered as a '
         'static HTML and JavaScript application; it may be hosted on any static host or packaged as '
         'a desktop application. Online play is joined by exchanging a six-character room code or an '
         'invitation link.')

    doc.add_heading('3.2  Context and constraints', level=2)
    table(['Constraint', 'Consequence for this design'],
          [['No application build step', 'All code ships as plain browser scripts; the new transport is a single file.'],
           ['Static hosting is the default', 'The relay must run on a host that permits long-lived connections (section 12).'],
           ['Players are non-technical', 'Failures must produce plain-language guidance, never a frozen screen.'],
           ['Target networks are restrictive', 'The transport must use only channels that campus and corporate firewalls permit.'],
           ['No operational budget', 'No paid STUN/TURN services and no managed realtime tier; the relay must be self-hosted.'],
           ['Cross-platform', 'Must work on the current versions of Chrome, Edge, Safari and Firefox, desktop and mobile.']],
          widths=[5.0, 11.4])

    doc.add_heading('3.3  Architecture at a glance', level=2)
    para('Every participant maintains exactly one outbound WebSocket connection to the relay over TLS '
         'on port 443. The host sends world snapshots; guests send input packets; the relay forwards '
         'each message to the intended recipient and nothing more. Because all traffic terminates at '
         'a server, no direct path between players is ever required — which is precisely the condition '
         'that restricted networks refuse to provide.')

    figure('/home/user/uploads/docs/architecture.png', 16.0,
           'Figure 1 \u2014 System architecture and message flow. Each client keeps one outbound '
           'WebSocket on port 443; the relay forwards packets and holds no game state of its own.')

    doc.add_heading('Component summary', level=3)
    table(['Component', 'Location', 'Responsibility'],
          [['Game client', 'index.html', 'Gameplay, physics, rendering, user interface. Unmodified by this work.'],
           ['Transport shim', 'net.js', 'Selects relay or peer-to-peer; presents a PeerJS-compatible API to the game.'],
           ['Relay server', 'server/relay.mjs', 'Serves static files, maintains rooms, forwards packets, enforces limits.'],
           ['Service worker', 'sw.js', 'Offline caching of game assets, including the transport shim.'],
           ['Test suites', 'server/*.test.mjs', '41 end-to-end checks against a live relay instance.']],
          widths=[3.6, 3.4, 9.4])


# ══════════════════════════════════════════════════════════════ 4
def section_4():
    page_break()
    doc.add_heading('4  Problem statement and root-cause analysis', level=1)

    doc.add_heading('4.1  Reported defect', level=2)
    para('Players on college and office networks could not create or join a room. The failure was '
         'consistent: the lobby displayed a connection error, or waited indefinitely. Solo play and '
         'local co-operative play were unaffected, confirming that the fault was confined to the '
         'network path rather than the game itself.')
    para('The initial hypothesis — insufficient STUN and TURN coverage — led to an expanded ICE server '
         'list. This did not resolve the defect, which was the decisive clue: if adding relay '
         'candidates does not help, the relay candidates themselves are being blocked.')

    doc.add_heading('4.2  Comparative analysis of working games', level=2)
    para('Several browser titles with identical room-code mechanics worked correctly on the same '
         'network. Their architectural difference is summarised below and is the foundation of this '
         'design.')
    table(['Characteristic', 'Raft Together (before)', 'Comparable browser games'],
          [['Gameplay path', 'Direct peer-to-peer WebRTC', 'Client to server, then server to client'],
           ['Port used', 'UDP (ephemeral) or 3478', '443'],
           ['Protocol', 'SRTP/SCTP over ICE', 'WebSocket over TLS'],
           ['Firewall posture', 'Frequently blocked', 'Cannot be blocked without breaking all websites'],
           ['Server authority', 'None', 'Authoritative or relaying server'],
           ['Symptom on campus Wi-Fi', 'Cannot connect', 'Works normally']],
          widths=[4.0, 6.2, 6.2])

    doc.add_heading('4.3  Why STUN and TURN could not solve it', level=2)
    para('WebRTC first attempts a direct path using UDP hole punching discovered through STUN. When '
         'that fails — as it does behind symmetric NAT or a restrictive firewall — it falls back to '
         'TURN, a relay on port 3478. A campus firewall typically blocks both: outbound UDP is '
         'restricted, and non-standard TCP ports are closed. Consequently the ICE negotiation '
         'exhausts every candidate and fails.')
    callout('Root cause',
            'The defect was not a configuration error but a transport choice. The blocked resource '
            'was the path itself. Correcting it required changing the transport, not tuning the '
            'candidate list.',
            fill='FDF3F2', border='C0392B', title_color=RED)

    doc.add_heading('4.4  Requirements derived from the analysis', level=2)
    table(['ID', 'Requirement', 'Verification'],
          [['R-01', 'Room creation and joining must succeed on networks that block UDP and non-standard TCP ports.',
            'Test on a restricted network; connect through the relay.'],
           ['R-02', 'All room traffic must travel over TCP port 443 using TLS.',
            'Inspect the connection in browser developer tools; assert the endpoint scheme.'],
           ['R-03', 'No gameplay logic may be rewritten; the existing game code must function unchanged.',
            'Full regression of solo, local and online play.'],
           ['R-04', 'The relay must be deployable without installing third-party packages.',
            'Deploy on a clean Node.js host with no npm install step.'],
           ['R-05', 'The previous peer-to-peer transport must remain available as a fallback.',
            'Disable the relay endpoint and confirm rooms still open on an unrestricted network.'],
           ['R-06', 'The system must detect and report connection loss rather than hang indefinitely.',
            'Terminate the relay mid-session and observe the client message.'],
           ['R-07', 'The relay must resist trivial abuse.',
            'Exceed the per-socket rate limit and the maximum message size.'],
           ['R-08', 'Voice chat must degrade gracefully where WebRTC media is unavailable.',
            'Enable the microphone on a WebRTC-blocking network.']],
          widths=[1.4, 9.4, 5.6], size=8.5)


# ══════════════════════════════════════════════════════════════ 5
def section_5():
    page_break()
    doc.add_heading('5  Solution architecture', level=1)

    doc.add_heading('5.1  Design decisions', level=2)
    table(['ID', 'Decision', 'Alternative rejected', 'Rationale'],
          [['D-01', 'Relay over WSS on port 443', 'Continue with STUN/TURN tuning',
            'Satisfies R-01 and R-02 by construction; the channel cannot be blocked without disabling the web.'],
           ['D-02', 'Present the relay through a PeerJS-compatible API', 'Rewrite the networking code in the game',
            'Satisfies R-03. The game calls the same methods; only the implementation behind them changed.'],
           ['D-03', 'Retain peer-to-peer as an automatic fallback', 'Remove WebRTC entirely',
            'Satisfies R-05. LAN play and unrestricted networks keep working with no server at all.'],
           ['D-04', 'Zero-dependency server', 'Express plus the ws library',
            'Satisfies R-04. The WebSocket handshake and framing are implemented directly, removing install and supply-chain risk.'],
           ['D-05', 'Host-authoritative simulation', 'Every client simulates independently',
            'One source of truth prevents divergence and makes tampering harder.'],
           ['D-06', 'Server also serves the static application', 'Separate static host and relay host',
            'One deployment, one origin, no cross-origin configuration.'],
           ['D-07', 'Sender tagging on forwarded packets', 'Infer the sender from content',
            'A single host socket carries all guests; identity must travel with the data.']],
          widths=[1.2, 4.4, 3.8, 7.0], size=8.5)

    doc.add_heading('5.2  Relay server specification', level=2)
    para('The relay is a single Node.js module. It performs two jobs on one port: static file delivery '
         'for the game, and a WebSocket endpoint at /relay for room traffic.')
    table(['Characteristic', 'Value'],
          [['Runtime', 'Node.js 18 or later (uses the built-in http, crypto and fs modules)'],
           ['Dependencies', 'None'],
           ['Default port', '8787, overridable with the PORT environment variable'],
           ['Bind address', '0.0.0.0, overridable with the HOST environment variable'],
           ['Static root', 'The repository root; the server directory and dotfiles are not served'],
           ['WebSocket endpoint', '/relay (path-checked on upgrade)'],
           ['Health endpoint', 'GET /healthz returns JSON: ok, rooms, sockets, uptime'],
           ['Maximum message', '64 KB per frame'],
           ['Rate limit', '240 frames per second per socket'],
           ['Heartbeat', 'Ping every 20 s; a socket silent for 60 s is closed'],
           ['Idle room expiry', '60 minutes without traffic'],
           ['Maximum participants', '16 per room (1 host plus 15 guests)']],
          widths=[4.6, 11.8])

    doc.add_heading('Internal state', level=3)
    para('The relay holds a single in-memory map from room code to room record. It deliberately keeps '
         'no record of the game itself.')
    code_block([
        'rooms: Map<code, {',
        '  host:    Conn,              // the host socket',
        '  guests:  Map<id, Conn>,     // guest sockets by connection id',
        '  members: Map<id, Member>,   // name, species, skin, label, peer id',
        '  touched: number             // timestamp for idle expiry',
        '}>',
        '',
        'A room exists only while its host is connected. When the host leaves, the room is',
        'deleted and its code becomes immediately reusable.',
    ])

    doc.add_heading('5.3  Client transport shim specification', level=2)
    para('net.js exposes a global object, RaftNet, whose Peer class reproduces the subset of the '
         'PeerJS API that the game already used. The game therefore required no change beyond loading '
         'the file. The surface implemented is:')
    table(['Member', 'Behaviour'],
          [['new RaftNet.Peer(id, options)', 'With an id, the peer becomes a host for that room code. Without one, a plain peer.'],
           ['peer.on("open", fn)', 'Fires once the room is registered with the relay (or the peer-to-peer peer opens).'],
           ['peer.on("connection", fn)', 'Host only. Fires for each arriving guest with a ready connection object.'],
           ['peer.on("error", fn)', 'Fires with { type, message } using the same type strings the game already handles.'],
           ['peer.on("disconnected", fn)', 'Fires when the transport is lost.'],
           ['peer.connect(id, options)', 'Guest only. Opens a connection to the room encoded in the id.'],
           ['peer.destroy()', 'Closes all connections and the socket.'],
           ['peer.id', 'The peer identifier; for a guest, the host identifier once known.'],
           ['conn.send(data)', 'Accepts an object (serialised as JSON) or an ArrayBuffer (sent as a binary frame).'],
           ['conn.on("data", fn)', 'Delivers a parsed object or an ArrayBuffer — matching PeerJS exactly.'],
           ['conn.on("open" / "close" / "error")', 'Lifecycle events.'],
           ['conn.open', 'True once the connection is usable.'],
           ['conn.close()', 'Closes the connection.']],
          widths=[5.4, 11.0], size=8.5)

    doc.add_heading('Payload normalisation', level=3)
    para('PeerJS delivers parsed objects for JSON messages and an ArrayBuffer for binary ones. The '
         'game relies on this: handlers test typeof before acting. The shim therefore parses incoming '
         'text frames and converts binary views to ArrayBuffer before emitting, so the game cannot '
         'distinguish the transports. Failing to do so caused silent message loss during '
         'development (see defect V-03).')

    doc.add_heading('5.4  Transport selection and fallback', level=2)
    para('Selection happens once, at connection time, in the following order:')
    numbered('If the page is served over HTTP or HTTPS and no override is present, the same-origin '
             'endpoint <origin>/relay is used with the ws: or wss: scheme matching the page.', 'Relay endpoint, same origin. ')
    numbered('If a raft-relay-url meta tag is present, its content is used verbatim. A value of '
             '"off" or "none" disables the relay.', 'Configured endpoint. ')
    numbered('A relay query parameter overrides both, allowing testing without redeployment.', 'URL override. ')
    numbered('If the relay cannot be reached, or no endpoint is configured, the shim loads PeerJS and '
             'delegates to the original peer-to-peer implementation.', 'Peer-to-peer fallback. ')
    callout('Design note',
            'The fallback is automatic and silent. A player on an unrestricted network never learns '
            'which transport is in use, and a player on a restricted network is never left without a '
            'connection attempt.',
            fill='EEF7F8', border='0B6B7A', title_color=TEAL)


# ══════════════════════════════════════════════════════════════ 6
def section_6():
    page_break()
    doc.add_heading('6  Protocol specification', level=1)

    doc.add_heading('6.1  Transport and framing', level=2)
    para('Messages are carried in WebSocket data frames as defined by RFC 6455. Text frames carry '
         'JSON control messages; binary frames carry packed gameplay data. The relay implements the '
         'handshake and the framing directly.')
    para('Handshake:', bold=True, space_after=3)
    numbered('The client sends an HTTP GET to /relay with Upgrade: websocket, Connection: Upgrade, '
             'a random Sec-WebSocket-Key and Sec-WebSocket-Version: 13.')
    numbered('The server concatenates that key with the fixed GUID 258EAFA5-E914-47DA-95CA-C5AB0DC85B11, '
             'hashes it with SHA-1, encodes the digest in Base64 and returns it as Sec-WebSocket-Accept.')
    numbered('Both sides switch to the frame protocol.')
    para('Frame rules observed by this implementation:', bold=True, space_after=3, space_before=6)
    bullet('Client-to-server frames are masked with a random four-byte key; each payload byte is '
           'exclusive-ORed with the key in rotation.', bold_lead='Masking. ')
    bullet('Server-to-client frames must not be masked. Setting the mask bit on a server frame is a '
           'protocol violation that browsers reject immediately (see defect V-01).', bold_lead='No mask from server. ')
    bullet('Opcode 1 is text, 2 is binary, 8 is close, 9 is ping and 10 is pong. A frame with the '
           'final bit set ends the message.', bold_lead='Opcodes. ')

    doc.add_heading('6.2  Control messages', level=2)
    para('All control messages are JSON objects with a type field. The table below is the complete '
         'set understood by the relay.')
    table(['Type', 'Direction', 'Purpose'],
          [['hello', 'client to server', 'Announce role (host or guest), room code, display name and appearance.'],
           ['ready', 'server to client', 'Confirms registration; carries the connection id.'],
           ['error', 'server to client', 'Reports a failure with a machine-readable code.'],
           ['peer-joined', 'server to host', 'A guest arrived; carries the guest identity and metadata.'],
           ['peer-left', 'server to host', 'A guest disconnected; carries its connection id.'],
           ['host-left', 'server to guest', 'The host disconnected; the room is closing.'],
           ['identify', 'host to server', 'Announces the host peer id so guests can display it.'],
           ['room', 'server to guest', 'Current participant list for the lobby.'],
           ['payload', 'server to host', 'Sender tag emitted immediately before each forwarded guest packet.'],
           ['kick', 'host to server', 'Asks the relay to drop a specific guest.'],
           ['leave', 'client to server', 'Voluntary departure; triggers cleanup.'],
           ['ping / pong', 'both', 'Application-level liveness check.']],
          widths=[3.0, 3.6, 9.8], size=8.5)

    doc.add_heading('Host-to-guest envelopes', level=3)
    para('A host socket carries traffic for every guest, so outbound messages are addressed. The host '
         'sends either a bare JSON object (broadcast to all guests) or an envelope:')
    code_block([
        '{ "to": "<guest connection id>", "payload": { ... } }',
        '',
        'The relay unwraps the envelope. A message that is not an envelope is treated as a',
        'broadcast. Binary frames from the host are forwarded to all guests unchanged.',
    ])

    doc.add_heading('6.3  Binary payload formats', level=2)
    para('Gameplay data uses Int16Array for compactness and speed. Fractions are scaled by a fixed '
         'factor and rounded, then divided back by the receiver.')
    para('Input packet — guest to host, 12 bytes, sent 30 times per second:', bold=True, space_after=4)
    table(['Index', 'Field', 'Scale', 'Meaning'],
          [['0', 'magic', '—', 'Always 1901; identifies the frame as input.'],
           ['1', 'x', '× 1000', 'Horizontal movement axis, −1.0 to 1.0.'],
           ['2', 'z', '× 1000', 'Vertical movement axis, −1.0 to 1.0.'],
           ['3', 'aim', '× 1000', 'Aim angle in radians.'],
           ['4', 'held', '—', '1 while the thrust key or button is held.'],
           ['5', 'run', '—', 'Run identifier, so input from an old run is discarded.']],
          widths=[1.6, 2.6, 3.0, 9.2], size=8.5)
    para('Snapshot — host to guests, 100 bytes per raft, sent 30 times per second:', bold=True,
         space_after=4, space_before=6)
    table(['Index', 'Field', 'Scale', 'Meaning'],
          [['0', 'magic', '—', 'Always 1701; identifies the frame as a snapshot.'],
           ['1', 'run', '—', 'Run identifier.'],
           ['2', 'sequence', '—', 'Monotonic counter, wrapping at 30 000.'],
           ['3–9', 'x, y, z, yaw, vx, vz', '×100 / ×50 / ×1000', 'Position and motion of the raft.'],
           ['10', 'time', '× 30', 'Elapsed run time.'],
           ['11', 'score', '—', 'Current score.'],
           ['12–16', 'wipes, checkpoint, respawn, roll, pitch', 'mixed', 'Progress and orientation state.'],
           ['17–19', 'spin, omega, …', '×100 / ×1000', 'Rotational state.'],
           ['20–49', 'per-player fields', 'mixed', 'Charge, aim, held, gone and per-seat state.']],
          widths=[1.8, 4.2, 3.4, 7.0], size=8.5)

    doc.add_heading('6.4  Connection lifecycle', level=2)
    para('Host lifecycle:', bold=True, space_after=3)
    numbered('The game calls createRoom(). The shim opens a WebSocket to /relay.')
    numbered('On open it sends hello with role host and the chosen room code.')
    numbered('The relay registers the room and replies ready. The shim fires the open event and the '
             'lobby is displayed.')
    numbered('Guests arrive as peer-joined; the shim raises connection events with metadata attached. '
             'The host logic assigns a seat and sends welcome.')
    numbered('During play the host broadcasts snapshots and relays chat and effects.')
    numbered('On leave, the shim sends leave and closes with code 1000. The relay deletes the room and '
             'notifies all guests.')
    para('Guest lifecycle:', bold=True, space_after=3, space_before=6)
    numbered('The game calls joinRoom(code). The shim opens a WebSocket and sends hello with role guest.')
    numbered('The relay validates the code. Unknown codes yield error peer-unavailable; a full room '
             'yields room-full.')
    numbered('On ready the shim fires open, then connection open. A 16-second timer guards against a '
             'silent host.')
    numbered('Input packets flow once the run begins.')
    numbered('If the host leaves or the socket drops, the shim closes the connection and raises '
             'disconnected, and the game shows "Host disconnected".')

    doc.add_heading('6.5  Error catalogue', level=2)
    table(['Code', 'Raised when', 'Player-facing message'],
          [['peer-unavailable', 'No live room matches the code.', 'No host was found for that code.'],
           ['room-taken', 'A host tried to claim a code already in use.', 'That room code is already in use.'],
           ['room-full', 'The room already holds the maximum number of participants.', 'That room is full.'],
           ['bad-code', 'The code is not six alphanumeric characters.', 'Room codes are six letters or digits.'],
           ['no-room', 'A payload arrived from a socket that has not joined a room.', 'Join a room first.'],
           ['room-gone', 'The room closed between message and processing.', 'That room has closed.'],
           ['(close 1008)', 'The socket exceeded the rate limit.', 'Connection closed: too many packets.'],
           ['(close 1009)', 'The socket sent a frame above the size limit.', 'Connection closed: message too large.'],
           ['(close 1001)', 'Heartbeat timed out or the host left.', 'Host disconnected.']],
          widths=[3.4, 6.6, 6.4], size=8.5)
