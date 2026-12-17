#!/usr/bin/env python3
"""Browser integration test for Raft Together.

Drives two real Chromium pages against the real relay server:
  * host creates a room through the UI, guest joins with the code
  * chat round-trips through the host
  * both microphones go live on fake devices and voice frames flow both ways
  * the graphics tier is detected and applied (low-end path in headless)
  * the host launches the run and both pages enter play with live snapshots
"""
import os
import subprocess
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = int(os.environ.get("TEST_PORT", "19777"))
URL = f"http://127.0.0.1:{PORT}/"

failures = []


def ok(name, cond, extra=""):
    print(("PASS  " if cond else "FAIL  ") + name + (f" — {extra}" if extra else ""))
    if not cond:
        failures.append(name)


def wait_health(timeout=8.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            urllib.request.urlopen(f"{URL}healthz", timeout=1).read()
            return True
        except Exception:
            time.sleep(0.1)
    return False


server = subprocess.Popen(
    ["node", "server/relay.mjs"],
    cwd=ROOT,
    env={**os.environ, "PORT": str(PORT), "HOST": "127.0.0.1"},
    stdout=subprocess.PIPE,
    stderr=subprocess.STDOUT,
)
try:
    if not wait_health():
        print("FAIL  relay server never came up")
        sys.exit(1)

    errors = {"host": [], "guest": []}
    with sync_playwright() as p:
        browser = p.chromium.launch(
            args=[
                "--use-fake-ui-for-media-stream",
                "--use-fake-device-for-media-stream",
                "--autoplay-policy=no-user-gesture-required",
                "--enable-unsafe-swiftshader",
            ]
        )
        ctx = browser.new_context(permissions=["microphone"])
        ctx.add_init_script("try{localStorage.setItem('rivercade.welcomeSeen','true')}catch(e){}")
        host = ctx.new_page()
        guest = ctx.new_page()
        def on_error(where):
            def handler(e):
                errors[where].append(str(e))
                print(f"[pageerror:{where}] {e}")
            return handler
        host.on("pageerror", on_error("host"))
        guest.on("pageerror", on_error("guest"))

        # Software rendering (SwiftShader) in headless saturates the main thread, so
        # the splash's removal timer can land very late. Wait for the game script to
        # boot, then remove the splash overlay directly — it is purely cosmetic.
        def dismiss_splash(page):
            page.wait_for_function("!!window.__test", timeout=20000)
            page.evaluate("document.getElementById('splash')?.remove()")

        # ---------------------------------------------------------------- host opens a room
        host.bring_to_front()
        host.goto(URL, wait_until="load")
        dismiss_splash(host)
        host.click("#createButton")
        host.click("#createGo")
        host.wait_for_function(
            "() => { const el = document.querySelector('.room-code span');"
            " return el && /^[A-Z0-9]{6}$/.test(el.textContent.trim()); }",
            timeout=15000,
        )
        code = host.locator(".room-code span").first.inner_text().strip()
        ok("host room opens with a six-character code", len(code) == 6, code)

        # ---------------------------------------------------------------- guest joins by code
        guest.goto(URL, wait_until="load")
        guest.bring_to_front()   # focus after navigation: unfocused pages run timers slowly
        dismiss_splash(guest)
        guest.evaluate(f"__test.joinRoom('{code}')")
        both_see_each_other = True
        try:
            host.wait_for_function("__test.state.members === 2", timeout=12000)
            guest.wait_for_function("__test.state.members === 2", timeout=12000)
        except Exception:
            both_see_each_other = False
        hm = host.evaluate("__test.state.members")
        gm = guest.evaluate("__test.state.members")
        ok("guest joins the room and both manifests show the crew",
           both_see_each_other and hm == 2 and gm == 2, f"host={hm} guest={gm}")
        slot = guest.evaluate("__test.state.mySlot")
        ok("guest is seated at a real slot", slot >= 1, f"slot={slot}")

        # ---------------------------------------------------------------- chat round-trip
        host.bring_to_front()
        host.evaluate("__test.chat('ahoy from host')")
        try:
            guest.wait_for_function(
                "() => document.getElementById('chatLog').textContent.includes('ahoy from host')",
                timeout=6000,
            )
            chat_ok = True
        except Exception:
            chat_ok = False
        ok("chat travels host -> guest", chat_ok)

        # ---------------------------------------------------------------- graphics tier
        try:
            host.wait_for_function("window.__gfx && ('ratio' in window.__gfx)", timeout=20000)
            gfx_ready = True
        except Exception:
            gfx_ready = False
        gfx = host.evaluate(
            "({tier:__gfx.tier, gpu:__gfx.gpu, ratio:__gfx.ratio,"
            " shadows:__gfx.shadows, cap30:__gfx.cap30, cls:document.body.className})"
        ) if gfx_ready else {}
        ok("graphics tier detected and renderer configured", gfx_ready, gfx.get("gpu", "no renderer"))
        if gfx_ready:
            ok("headless/software GPU lands on the low tier", gfx.get("tier") == 0, f"tier={gfx.get('tier')}")
            ok("low tier starts at 1x resolution", abs((gfx.get("ratio") or 0) - 1.0) < 0.01, f"ratio={gfx.get('ratio')}")
            ok("low tier runs without shadows", gfx.get("shadows") is False, f"shadows={gfx.get('shadows')}")
            ok("low tier caps rendering at 30 fps", gfx.get("cap30") is True, f"cap30={gfx.get('cap30')}")
            ok("grain blend disabled on the low tier", "gfx-low" in (gfx.get("cls") or ""), gfx.get("cls"))

        # ---------------------------------------------------------------- live voice both ways
        host.click("#micButton")
        guest.bring_to_front()
        guest.click("#micButton")
        host.bring_to_front()
        try:
            host.wait_for_function("window.Voice && Voice.active", timeout=6000)
            guest.wait_for_function("window.Voice && Voice.active", timeout=6000)
            mic_live = True
        except Exception:
            mic_live = False
        ok("microphone starts on both pages", mic_live)
        # Fake audio devices beep; wait for frames to travel host<->guest.
        voice_ok = False
        if mic_live:
            try:
                guest.wait_for_function(
                    "Voice.stats.sent > 0 && Voice.stats.received > 0", timeout=12000
                )
                host.wait_for_function(
                    "Voice.stats.sent > 0 && Voice.stats.received > 0", timeout=12000
                )
                voice_ok = True
            except Exception:
                voice_ok = False
        hstats = host.evaluate("({s:Voice.stats.sent, r:Voice.stats.received})") if mic_live else {}
        gstats = guest.evaluate("({s:Voice.stats.sent, r:Voice.stats.received})") if mic_live else {}
        ok("voice frames flow in both directions", voice_ok,
           f"host sent={hstats.get('s')} recv={hstats.get('r')} / "
           f"guest sent={gstats.get('s')} recv={gstats.get('r')}")

        # ---------------------------------------------------------------- launch and play
        host.bring_to_front()
        host.click("#launchRoom")
        try:
            host.wait_for_function("__test.state.mode === 'playing'", timeout=10000)
            guest.wait_for_function("__test.state.mode === 'playing'", timeout=10000)
            playing = True
        except Exception:
            playing = False
        ok("host launch starts the run on both pages", playing,
           f"host={host.evaluate('__test.state.mode')} guest={guest.evaluate('__test.state.mode')}")
        if playing:
            try:
                guest.wait_for_function("__test.state.snapshots > 0", timeout=6000)
                snaps = True
            except Exception:
                snaps = False
            ok("guest receives live game snapshots", snaps,
               f"snapshots={guest.evaluate('__test.state.snapshots')}")
            players = host.evaluate("__test.state.players")
            ok("raft carries both players", players >= 2, f"players={players}")

        # ---------------------------------------------------------------- cleanliness
        ok("no uncaught page errors on the host", not errors["host"],
           "; ".join(errors["host"][:3]))
        ok("no uncaught page errors on the guest", not errors["guest"],
           "; ".join(errors["guest"][:3]))

        browser.close()
finally:
    server.terminate()
    try:
        server.wait(timeout=5)
    except Exception:
        server.kill()

print()
if failures:
    print(f"{len(failures)} CHECK(S) FAILED")
    sys.exit(1)
print("ALL BROWSER CHECKS PASSED")
