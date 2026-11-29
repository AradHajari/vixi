"""Safari control on macOS (docs/BROWSER.md): the `browser.*` HNP tools through `osascript` (JXA / AppleScript).

Opt-in: `vixi-node browser enable safari` (config `browsers: ["safari"]`); the node then registers the caps
`browser`, `browser.safari`. Tab ids are `"<windowId>:<tabIndex>"` (Safari's window id is also its CGWindowID).

* tabs / open / close / activate / navigate / window: Safari's scripting dictionary (needs only the macOS Automation
  permission "vixi-node → Safari", asked once by macOS).
* page tools (snapshot, text, click, type, press, select, scroll, wait, hover, dom, find, storage, drag, upload) and
  evaluate: `do JavaScript` with the shared page agent (tools/page_agent.js, a verbatim copy of
  apps/browser-extension/src/page/agent.js: `window.__hermesAgent.<fn>(argsJSON)` -> JSON string). Needs Safari's
  "Allow JavaScript from Apple Events".
* console / errors / network / dialog / emulate: no DevTools channel exists for AppleScript, so tools/vixi_hooks.js
  records them from inside the page from the moment Vixi first touches the tab (docs/BROWSER.md lists the limits).
* the indicator: tools/vixi_overlay.js, the Safari twin of the Chrome overlay (red outline, pill with the Vixi symbol,
  Take over / Stop, a diamond in the tab title); the node raises the window and selects the tab, and watches the
  user's choice on the pill (window.__vixiCtl) through a small keeper loop. See `SafariSession` in safari_session.py.
* screenshot: `screencapture -x -o -l <CGWindowID>` of the tab's window (never the display), cropped to the page and
  converted to JPEG with `sips` (≤ 700 KB base64). Needs the Screen Recording permission (`screen_recording_denied`
  without it; there is no whole-display fallback). Safari only draws the SELECTED tab of a window, so a Vixi tab behind
  another tab fails with `background_tab` and nothing is switched: the live preview (hermes_cloud screen_view.py) then keeps
  its last picture and marks the tile `paused: "background"` until the tab is selected again. Vixi has no tab groups in
  Safari; `browser.window new` gives it a window of its own (always the id that is captured), `browser.open` adds a
  background tab to the user's window unless `window` is given. Vixi's own groups (labels, `groups` in browser.tabs): tabs it opened
  are in "Vixi"; `window new` makes that group's window and `open {group}` opens a group's tabs in a window of its own.
* scroll: a real wheel posted to Safari's pid (safari_input.py) when it can be delivered and measured, else the page agent with a
  dispatched WheelEvent. hover: synthetic events on the element and its parents, plus a real mouse move only when Safari is already
  frontmost and the user idle. screenshot full_page: scroll-and-stitch (image_stitch.py).
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import os
import re
import shutil
import sys
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable
from urllib.parse import urlsplit

from hermes_node import CLI
from hermes_node.tools import ToolError
from hermes_node.tools import image_stitch, safari_input
from hermes_node.tools.cursor_label import LOOK_KINDS, MAX_GLIDE_S, STILL_AFTER_S, STILL_EVERY_S, cursor_message
from hermes_node.tools.safari_session import (
    DEFAULT_GROUP, MARK, Rec, Session, active_state_message, origin_of, strip_mark,
)

Runner = Callable[[list[str], float], Awaitable[tuple[int, str, str]]]

HERE = Path(__file__).parent
PAGE_JS_PATH = HERE / "page_agent.js"
HOOKS_JS_PATH = HERE / "vixi_hooks.js"
OVERLAY_JS_PATH = HERE / "vixi_overlay.js"
IFRAME_LINE = re.compile(r"^(\s*)- iframe\b.*\[ref=(e\d+)\] \(contents not included\)\s*$")
MAX_B64 = 700_000
MAX_EVAL = 64 * 1024
LOAD_TIMEOUT_S = 30.0
AGENT_VERSION = "5"
# Steps that change what the page shows: while a tab records, each adds one frame (browser.record).
FRAME_TOOLS = frozenset({"browser.click", "browser.type", "browser.press", "browser.select", "browser.scroll", "browser.navigate", "browser.drag",
                         "browser.hover", "browser.form_input", "browser.upload", "browser.wait", "browser.evaluate", "browser.emulate"})
MAX_FRAMES = 60
FULL_PAGE_MAX_CSS = 16000     # a full-page screenshot stops here (css px)
FULL_PAGE_MAX_SLICES = 40
FULL_PAGE_WIDTHS = (1280, 1000, 800, 640, 480, 360)    # final picture widths tried until it fits MAX_B64
FULL_PAGE_QUALITY = (70, 62, 55, 48, 42, 36)
FP_STATE = ("var se=document.scrollingElement||document.documentElement;"
            "return JSON.stringify({x:Math.round(window.scrollX||0),y:Math.round(window.scrollY||0),h:se.scrollHeight,vh:window.innerHeight});")
FP_STATE_JS = "(function(){" + FP_STATE + "})()"
GEO_JS = "JSON.stringify({ow:outerWidth,oh:outerHeight,iw:innerWidth,ih:innerHeight,dpr:devicePixelRatio})"
WHEEL_CHUNK_PX = 800      # one posted wheel event carries at most this many pixels
# Counts the wheel events the page receives (capture phase) and how many it prevented: a wheel that was handled by the page's own
# listeners (a map) moves nothing, and must not be repeated through the page agent.
WHEEL_WATCH_JS = ("(function(){var w=window;if(!w.__vixiWheel){w.__vixiWheel={n:0,p:0};"
                  "w.addEventListener('wheel',function(){w.__vixiWheel.n++;},{capture:true,passive:true});"
                  "w.addEventListener('wheel',function(e){if(e.defaultPrevented)w.__vixiWheel.p++;},{passive:true});}"
                  "w.__vixiWheel.n=0;w.__vixiWheel.p=0;return 1;})()")
# page-agent function -> the kind of AI cursor shown for it (tools/cursor_label.py)
CURSOR_KIND = {"click": "click", "select": "select", "type": "type", "hover": "hover", "drag": "drag", "scroll": "scroll", "press": "press",
               "snapshot": "reading", "text": "reading", "find": "searching", "dom": "looking"}
# tools that run without a page-agent call of their own: the step they are, as a status at rest
TOOL_LOOK = {"browser.screenshot": "viewing", "browser.upload": "upload", "browser.pdf": "finishing"}

JS_HELP = ("Safari blocks JavaScript from Vixi. Turn it on once on this Mac: Safari → Settings → Advanced → turn on "
           "\"Show features for web developers\", then the Developer tab → turn on \"Allow JavaScript from Apple "
           "Events\". Then try again.")
AUTOMATION_HELP = (f"macOS does not let {CLI} control Safari. Allow it in System Settings → Privacy & Security → "
                   f"Automation → (the app running {CLI}, e.g. Terminal) → Safari, then try again.")
SCREEN_HELP = (f"macOS does not let {CLI} take screenshots. Allow it in System Settings → Privacy & Security → "
               f"Screen & System Audio Recording → turn on the app running {CLI} (e.g. Terminal), restart "
               f"{CLI}, then try again.")
SCREEN_DENIED = ("Allow Screen Recording for Vixi AI in System Settings > Privacy & Security > Screen & System Audio Recording, "
                 "then restart Vixi AI. Vixi only ever captures Safari's own window, never the whole display.")
SAFARI_LIMITS = {
    "pin": "Safari has no scripting for pinned tabs", "unpin": "Safari has no scripting for pinned tabs",
    "mute": "Safari has no scripting for muting a tab", "unmute": "Safari has no scripting for muting a tab",
    "move": "Safari has no scripting for moving a tab",
}

_PRELUDE = r"""
function fail(code, msg) { throw new Error("HERMES:" + code + ":" + msg); }
// A new window appears asynchronously and is not always windows[0]: find it by the ids that were there before.
function newWindow(S, before) {
  for (var n = 0; n < 60; n++) {
    var ws = S.windows();
    for (var k = 0; k < ws.length; k++) { var id; try { id = ws[k].id(); } catch (e) { continue; } if (!before[id]) return ws[k]; }
    delay(0.05);
  }
  fail("browser_error", "Safari did not open the new window");
}
function windowIds(S) {
  var m = {}, ws = S.windows();
  for (var k = 0; k < ws.length; k++) { try { m[ws[k].id()] = 1; } catch (e) {} }
  return m;
}
function winOf(S, wid) {
  var w;
  try { w = S.windows.byId(Number(wid)); w.id(); } catch (e) { fail("no_tab", "Safari window " + wid + " is gone; call browser.tabs"); }
  return w;
}
function tabOf(S, a) {
  var w = winOf(S, a.w), n;
  try { n = w.tabs.length; } catch (e) { fail("no_tab", "Safari window " + a.w + " has no tabs"); }
  if (!(a.i >= 1 && a.i <= n)) fail("no_tab", "Safari tab " + a.w + ":" + a.i + " is gone; call browser.tabs");
  return [w, w.tabs[a.i - 1]];
}
function bounds(w) { try { var b = w.bounds(); return {left: b.x, top: b.y, width: b.width, height: b.height}; } catch (e) { return {}; } }
"""


def _jxa(body: str) -> str:
    return _PRELUDE + "function run(argv) { var a = JSON.parse(argv[0]); var S = Application('Safari');\n" + body + "\n}"


JXA_RUNNING = "function run(argv) { return JSON.stringify({running: Application('Safari').running()}); }"

# Windows front to back, their tabs and (for tabs whose address starts with one of a.origins) the Vixi token the node
# left in the page: that is how a Vixi tab is recognised again after other tabs were closed or moved.
JXA_TABS = _jxa(r"""
if (!S.running()) return JSON.stringify({running: false, tabs: [], windows: [], focused_window: null});
var out = [], wins = [], focused = null, all = S.windows(), noJs = false, origins = a.origins || [];
for (var k = 0; k < all.length; k++) {
  var w = all[k], id, urls, names, cur, idx = k + 1, mini = false, zoomed = false;
  try { id = w.id(); urls = w.tabs.url(); names = w.tabs.name(); cur = w.currentTab.index(); } catch (e) { continue; }
  try { idx = w.index(); } catch (e) {}
  try { mini = w.miniaturized(); } catch (e) {}
  try { zoomed = w.zoomed(); } catch (e) {}
  if (focused === null && !mini) focused = String(id);
  var b = bounds(w);
  wins.push({window: String(id), index: idx, miniaturized: mini, zoomed: zoomed, tabs: urls.length, left: b.left, top: b.top, width: b.width, height: b.height});
  for (var j = 0; j < urls.length; j++) {
    var row = {tab: id + ":" + (j + 1), window: String(id), index: j + 1, url: urls[j] || "", title: names[j] || "", active: (j + 1) === cur};
    if (!noJs && origins.length) {
      for (var o = 0; o < origins.length; o++) {
        if (row.url.indexOf(origins[o]) === 0) {
          try { row.tok = S.doJavaScript("window.__vixiTok||''", {in: w.tabs[j]}) || ""; }
          catch (e) { if (String(e).indexOf("Allow JavaScript") >= 0) noJs = true; }
          break;
        }
      }
    }
    out.push(row);
  }
}
return JSON.stringify({running: true, tabs: out, windows: wins, focused_window: focused});
""")

JXA_OPEN = _jxa(r"""
var w = null, idx;
if (a.window) { w = winOf(S, a.window); }
else if (S.running()) {
  var wins = S.windows();
  for (var k = 0; k < wins.length; k++) { try { wins[k].currentTab(); w = wins[k]; break; } catch (e) {} }
}
if (!w) {
  var before = S.running() ? windowIds(S) : {};
  S.documents.push(S.Document());
  w = newWindow(S, before);
  w.currentTab.url = a.url;
  idx = w.currentTab.index();
} else {
  w.tabs.push(S.Tab({url: a.url}));
  idx = w.tabs.length;
}
if (a.active) {
  try { if (w.miniaturized()) w.miniaturized = false; } catch (e) {}
  w.currentTab = w.tabs[idx - 1]; w.index = 1; S.activate();
}
return JSON.stringify({tab: w.id() + ":" + idx, window: String(w.id())});
""")

JXA_INFO = _jxa(r"""
var p = tabOf(S, a), t = p[1];
return JSON.stringify({url: t.url() || "", title: t.name() || "", current: p[0].currentTab.index() === a.i});
""")

JXA_CLOSE = _jxa(r"""
var p = tabOf(S, a); p[1].close();
return JSON.stringify({closed: true});
""")

JXA_ACTIVATE = _jxa(r"""
var p = tabOf(S, a);
try { if (p[0].miniaturized()) p[0].miniaturized = false; } catch (e) {}
p[0].currentTab = p[1]; p[0].index = 1; S.activate();
return JSON.stringify({ok: true});
""")

JXA_SET_URL = _jxa(r"""
var p = tabOf(S, a), t = p[1];
t.url = (a.url === null ? t.url() : a.url);
return JSON.stringify({ok: true});
""")

JXA_DOJS = _jxa(r"""
var p = tabOf(S, a);
var r = S.doJavaScript(a.code, {in: p[1]});
return JSON.stringify({r: (r === undefined ? null : r)});
""")

# Many small page calls in one osascript: [{w, i, js}] -> [{r, n, cur} | {gone} | {err}]
JXA_MULTI = _jxa(r"""
var out = [];
for (var k = 0; k < a.items.length; k++) {
  var it = a.items[k];
  try {
    var w = S.windows.byId(Number(it.w)); w.id();
    var n = w.tabs.length;
    if (!(it.i >= 1 && it.i <= n)) { out.push({gone: true, n: n}); continue; }
    var r = S.doJavaScript(it.js, {in: w.tabs[it.i - 1]});
    out.push({r: (r === undefined ? null : r), n: n, cur: w.currentTab.index()});
  } catch (e) { out.push({err: String(e && e.message || e)}); }
}
return JSON.stringify(out);
""")

# Where is the tab that carries a Vixi token? {tokens: [..], windows: [ids] | null} -> {token: "w:i"}
JXA_FIND = _jxa(r"""
var found = {}, all = S.windows(), want = a.tokens || [];
for (var k = 0; k < all.length; k++) {
  var w = all[k], id;
  try { id = w.id(); } catch (e) { continue; }
  if (a.windows && a.windows.indexOf(String(id)) < 0) continue;
  var n = 0; try { n = w.tabs.length; } catch (e) { continue; }
  for (var j = 0; j < n && j < 60; j++) {
    var tok = "";
    try { tok = S.doJavaScript("window.__vixiTok||''", {in: w.tabs[j]}) || ""; } catch (e) { if (String(e).indexOf("Allow JavaScript") >= 0) return JSON.stringify(found); }
    if (tok && want.indexOf(tok) >= 0) found[tok] = id + ":" + (j + 1);
  }
}
return JSON.stringify(found);
""")

# The window to photograph: its id is also its CGWindowID, so only that window's own pixels are captured (never the display).
# A tab that is not the window's selected tab cannot be photographed (Safari draws only the selected one): the call fails with
# `background_tab` and changes nothing, because selecting it would change what the user sees.
JXA_SHOT_PREP = _jxa(r"""
var p = tabOf(S, a), w = p[0], cur = w.currentTab.index(), mini = false;
try { mini = w.miniaturized(); } catch (e) {}
if (mini) fail("invalid", "That Safari window is minimized; ask the user to bring it back on screen");
if (cur !== a.i) fail("background_tab", "That tab is behind another tab in its Safari window, and showing it would change what the user sees. Read it with user_browser_snapshot or user_browser_text instead (or user_browser_activate first if the user asked to see it).");
return JSON.stringify({cg: w.id(), prev: cur});
""")

JXA_WINDOW_NEW = _jxa(r"""
var before = windowIds(S);
S.documents.push(S.Document());
var w = newWindow(S, before);
if (a.url) w.currentTab.url = a.url;
if (a.bounds) { try { w.bounds = {x: a.bounds.left, y: a.bounds.top, width: a.bounds.width, height: a.bounds.height}; } catch (e) {} }
return JSON.stringify({window: String(w.id()), tab: w.id() + ":" + w.currentTab.index()});
""")

JXA_WINDOW_SET = _jxa(r"""
var w = winOf(S, a.w);
if (a.op === "focus") { try { if (w.miniaturized()) w.miniaturized = false; } catch (e) {} w.index = 1; S.activate(); }
else if (a.op === "state") {
  if (a.state === "minimized") w.miniaturized = true;
  else if (a.state === "maximized") { try { w.miniaturized = false; } catch (e) {} w.zoomed = true; }
  else if (a.state === "fullscreen") fail("not_allowed", "Safari cannot be put in full screen from outside; ask the user (Cmd+Ctrl+F) or use maximized");
  else { try { w.miniaturized = false; } catch (e) {} try { w.zoomed = false; } catch (e) {} }
} else if (a.op === "bounds") {
  try { if (w.zoomed()) w.zoomed = false; } catch (e) {}
  var b = bounds(w);
  w.bounds = {x: a.left != null ? a.left : b.left, y: a.top != null ? a.top : b.top,
              width: a.width != null ? a.width : b.width, height: a.height != null ? a.height : b.height};
  delay(0.35);
} else if (a.op === "close") { w.close(); return JSON.stringify({closed: true}); }
var mini = false, zoomed = false; try { mini = w.miniaturized(); } catch (e) {} try { zoomed = w.zoomed(); } catch (e) {}
return JSON.stringify(Object.assign({window: String(w.id()), miniaturized: mini, zoomed: zoomed, tabs: w.tabs.length}, bounds(w)));
""")

JXA_SCREEN_PREFLIGHT = """ObjC.import("CoreGraphics");
ObjC.bindFunction("CGPreflightScreenCaptureAccess", ["bool", []]);
JSON.stringify({allowed: $.CGPreflightScreenCaptureAccess()});"""


async def run_process(argv: list[str], timeout: float) -> tuple[int, str, str]:
    proc = await asyncio.create_subprocess_exec(*argv, stdin=asyncio.subprocess.DEVNULL,
                                                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        raise ToolError("timeout", f"{os.path.basename(argv[0])} did not answer within {int(timeout)} s") from None
    return proc.returncode or 0, out.decode(errors="replace"), err.decode(errors="replace")


def parse_tab(v: Any) -> tuple[int, int]:
    m = re.fullmatch(r"\s*(\d+):(\d+)\s*", str(v or ""))
    if not m:
        raise ToolError("invalid", "tab must be a Safari tab id like \"1234:2\" (from browser.tabs)")
    return int(m.group(1)), int(m.group(2))


def tab_id(loc: tuple[int, int]) -> str:
    return f"{loc[0]}:{loc[1]}"


HELPER_APP = Path.home() / "Applications" / "Vixi AI Computer Use.app"
AUTOMATION_PANE = "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
HELPER_AUTOMATION_HELP = ("macOS has not allowed Vixi AI Computer Use to control Safari yet. Vixi opened System Settings → "
                          "Privacy & Security → Automation: under Vixi AI Computer Use, turn on Safari (or click OK if macOS "
                          "asks), then try again.")
_ASK_EVERY_S = 300.0
_asked_at = 0.0
_under_helper: bool | None = None


def _runs_under_helper() -> bool:
    """True when this node was started by the helper app's launcher (the LaunchAgent), i.e. it is "Vixi AI Computer Use"."""
    global _under_helper
    if _under_helper is None:
        try:
            import subprocess
            comm = subprocess.run(["/bin/ps", "-o", "comm=", "-p", str(os.getppid())], capture_output=True, text=True,
                                  timeout=5).stdout
            _under_helper = sys.platform == "darwin" and "VixiHelper" in comm and HELPER_APP.is_dir()
        except Exception:  # noqa: BLE001 - only decides whether to open Settings
            _under_helper = False
    return _under_helper


def ask_for_safari_automation() -> bool:
    """Automation → Safari is missing: have the helper app ask macOS (its prompt, and the Safari switch under "Vixi AI
    Computer Use"), and open Privacy & Security → Automation unless that ends in granted. Through LaunchServices, because
    this node is the helper's child and a child's request is refused without a prompt. At most once per 5 minutes.
    Returns whether it asked (False outside the helper, e.g. a node run from Terminal, where AUTOMATION_HELP applies)."""
    global _asked_at
    if not _runs_under_helper():
        return False
    now = time.monotonic()
    if _asked_at and now - _asked_at < _ASK_EVERY_S:
        return True
    _asked_at = now

    def run() -> None:
        import subprocess
        out = Path(tempfile.gettempdir()) / f"vixi-safari-access-{os.getpid()}.txt"
        answer = ""
        try:
            out.unlink(missing_ok=True)
            subprocess.run(["/usr/bin/open", "-n", "-W", "--stdout", str(out), "-a", str(HELPER_APP), "--args",
                            "--request-access", "safari"], timeout=150, check=False)
            answer = out.read_text() if out.exists() else ""
        except Exception:  # noqa: BLE001
            pass
        finally:
            out.unlink(missing_ok=True)
        if "granted" not in answer.split():
            subprocess.run(["/usr/bin/open", AUTOMATION_PANE], check=False)

    import threading
    threading.Thread(target=run, name="safari-automation-ask", daemon=True).start()
    return True


def map_osa_error(stderr: str) -> ToolError:
    s = stderr.strip()
    m = re.search(r"HERMES:([a-z_]+):(.*?)(?:\s*\(-?\d+\))?\s*$", s, re.S)
    if m:
        return ToolError(m.group(1), m.group(2).strip())
    if "Allow JavaScript from Apple Events" in s:
        return ToolError("not_allowed", JS_HELP)
    if "-1743" in s or "Not authorized to send Apple events" in s or "not allowed to send" in s.lower():
        return ToolError("not_allowed", HELPER_AUTOMATION_HELP if ask_for_safari_automation() else AUTOMATION_HELP)
    if "-600" in s or "isn’t running" in s or "isn't running" in s:
        return ToolError("no_tab", "Safari is not running.")
    if "-1728" in s or "-1719" in s or "Invalid index" in s:
        return ToolError("no_tab", "That Safari tab or window is gone; call browser.tabs.")
    return ToolError("browser_error", f"Safari: {s[-300:] or 'osascript failed'}")


# ---------------------------------------------------------------------------------------------- page scripts
_PARK = ("var k='h'+Date.now()+Math.random().toString(36).slice(2);window.__hermesPending=window.__hermesPending||{};"
         "window.__hermesPending[k]=null;p.then(function(v){window.__hermesPending[k]=(typeof v==='string'?v:JSON.stringify(v));},"
         "function(e){window.__hermesPending[k]=JSON.stringify({error:{code:'page_error',message:String(e&&e.message||e)}});});"
         "return JSON.stringify({__pending:k});")

# What every page call reports on the side: where the page is now, dialogs answered by the hook, what the user did
# meanwhile (trusted input the agent saw), and the user's choice on the pill.
_META = ("function meta(){var m={};try{m.u=location.href;m.t=document.title;if(w.__vixiOverlay)m.t=w.__vixiOverlay.strip(m.t);"
         "var h=w.__vixiHooks;if(h&&h.takeDialogs)m.d=h.takeDialogs();"
         "if(w.__hermesAgent&&w.__hermesAgent.activity)m.a=JSON.parse(w.__hermesAgent.activity('{\"reset\":true}'));"
         "if(w.__vixiCtl)m.c=w.__vixiCtl.state;}catch(e){}return m;}")


def call_js(fn: str, args: dict[str, Any], frame: int | None = None) -> str:
    """JS for `do JavaScript`: call the page agent (of the top page, or of same-origin frame `frame`), park a Promise
    result, and add the side information."""
    tw = "w"
    if frame:
        tw = "tw"
    return ("(function(){var w=window;" + _META +
            "try{if(!w.__hermesAgent||w.__hermesAgent.version!=='" + AGENT_VERSION + "')return JSON.stringify({need:'agent'});"
            + (f"var tw=w.__vixiHooks&&w.__vixiHooks.f&&w.__vixiHooks.f.win({int(frame)});"
               "if(!tw||!tw.__hermesAgent)return JSON.stringify({error:{code:'no_element',message:'that frame is gone: take a new snapshot'}});" if frame else "")
            + "var r=" + tw + ".__hermesAgent[" + json.dumps(fn) + "](" + json.dumps(json.dumps(args)) + ");"
            "function pack(v){return JSON.stringify({r:v,m:meta()});}"
            "if(r&&typeof r.then==='function'){var p=r.then(pack);" + _PARK + "}"
            "return pack(r);"
            "}catch(e){return JSON.stringify({error:{code:'page_error',message:String(e&&e.message||e)}});}})()")


def frames_js() -> str:
    """JS that maps the same-origin frames of the page (installing the agent in each) -> {frames: [...]}."""
    return ("(function(){var w=window;" + _META +
            "try{var H=w.__vixiHooks;if(!H||!H.f||!w.__vixiAgentMaker||!w.__hermesAgent)return JSON.stringify({need:'hooks'});"
            "var p=H.f.map().then(function(v){return JSON.stringify({r:v,m:meta()});});" + _PARK + "}"
            "catch(e){return JSON.stringify({error:{code:'page_error',message:String(e&&e.message||e)}});}})()")


_DECL = re.compile(r"(const|let|var|if|for|while|try|function|class|switch|throw|do)\b")


def _statements(src: str) -> list[str]:
    """Top-level statements of a script: split at `;` and at newlines outside strings, templates and brackets (a rough scan,
    enough to find the last statement of a short script)."""
    out: list[str] = []
    cur: list[str] = []
    depth, quote, i = 0, "", 0
    while i < len(src):
        c = src[i]
        if quote:
            cur.append(c)
            if c == "\\" and i + 1 < len(src):
                cur.append(src[i + 1])
                i += 1
            elif c == quote:
                quote = ""
        elif c in "'\"`":
            quote = c
            cur.append(c)
        elif c in "([{":
            depth += 1
            cur.append(c)
        elif c in ")]}":
            depth -= 1
            cur.append(c)
        elif depth <= 0 and c in ";\n":
            if "".join(cur).strip():
                out.append("".join(cur).strip())
            cur = []
        else:
            cur.append(c)
        i += 1
    if "".join(cur).strip():
        out.append("".join(cur).strip())
    return out


def script_body(src: str) -> str:
    """The JS to run for an `evaluate` expression. Plain expressions run as they always did; top-level `await` and `return` work:
    a body with `return` is an async function body, an expression with `await` is awaited, and a multi-statement script with
    `await` and no `return` returns the value of its last statement."""
    if re.search(r"(^|[;{}\n])\s*return\b", src):
        return "(async function(){" + src + "\n})()"
    if not re.search(r"\bawait\b", src):
        return src
    parts = _statements(src)
    if len(parts) <= 1 and not _DECL.match(src.strip()):
        return "(async function(){return (" + src.strip().rstrip(";").strip() + "\n);})()"
    if not parts or _DECL.match(parts[-1]):
        return "(async function(){" + src + "\n})()"                      # no value to return
    return "(async function(){" + ";\n".join(parts[:-1]) + ";\nreturn (" + parts[-1] + ");})()"


def eval_js(expression: str) -> str:
    expression = script_body(expression)
    return ("(function(){var w=window;" + _META +
            "try{var r=(function(){return (" + expression + "\n);})();"
            "if(r&&typeof r.then==='function'){var p=r.then(function(v){return JSON.stringify({value:v===undefined?null:v,m:meta()});});" + _PARK + "}"
            "try{return JSON.stringify({value:r===undefined?null:r,m:meta()});}catch(e){return JSON.stringify({value:String(r),m:meta()});}"
            "}catch(e){return JSON.stringify({error:{code:'page_error',message:String(e&&e.message||e)}});}})()")


def hooks_js(kind: str, args: dict[str, Any]) -> str:
    return ("(function(){var w=window;" + _META + "try{if(!w.__vixiHooks||w.__vixiHooks.v!==2)return JSON.stringify({need:'hooks'});"
            "return JSON.stringify({r:w.__vixiHooks.q(" + json.dumps(kind) + "," + json.dumps(json.dumps(args)) + "),m:meta()});"
            "}catch(e){return JSON.stringify({error:{code:'page_error',message:String(e&&e.message||e)}});}})()")


def pending_poll(key: str) -> str:
    return ("(function(){var p=window.__hermesPending||{};var v=p[" + json.dumps(key) + "];"
            "if(v!==null&&v!==undefined){delete p[" + json.dumps(key) + "];return v;}return '';})()")


def probe_js(token: str, msg: dict[str, Any] | None) -> str:
    """One small call per tool call: is everything installed in this document? If so set the token, show `msg` on the
    indicator and report where the page is and what the user chose; else `{need:1}` and the node injects the scripts."""
    return ("(function(){var w=window;try{"
            "if(!(w.__vixiHooks&&w.__vixiHooks.v===2&&w.__vixiOverlay&&w.__vixiOverlay.version===1&&w.__hermesAgent&&w.__hermesAgent.version==='"
            + AGENT_VERSION + "'))return JSON.stringify({need:1,tok:w.__vixiTok||''});"
            + _SET_TOKEN.replace("TOKEN", json.dumps(token)) + _APPLY.replace("MSG", json.dumps(msg)) + _STATUS + "}catch(e){return JSON.stringify({err:String(e&&e.message||e)});}})()")


_SET_TOKEN = "if(!w.__vixiTok){Object.defineProperty(w,'__vixiTok',{value:TOKEN,configurable:true,writable:true});}"
_APPLY = "var msg=MSG;if(msg&&w.__vixiOverlay)w.__vixiOverlay.apply(msg);"
_STATUS = ("return JSON.stringify({tok:w.__vixiTok||'',ctl:(w.__vixiCtl&&w.__vixiCtl.state)||'',u:location.href,"
           "t:w.__vixiOverlay?w.__vixiOverlay.strip(document.title):document.title,rs:document.readyState});")


def boot_js(token: str, msg: dict[str, Any] | None, hooks: str, overlay: str, agent: str) -> str:
    """Install the hooks, the indicator and the page agent in this document (each isolated: one failing never blocks
    the others), then do what `probe_js` does."""
    return ("(function(){var w=window,E={};"
            "try{" + hooks + "\n}catch(e){E.hooks=String(e&&e.message||e);}"
            "try{" + overlay + "\n}catch(e){E.overlay=String(e&&e.message||e);}"
            "try{if(!w.__vixiAgentMaker){Object.defineProperty(w,'__vixiAgentMaker',{value:function(){" + agent + "\n},configurable:true,writable:true});}"
            "if(!w.__hermesAgent||w.__hermesAgent.version!=='" + AGENT_VERSION + "'){w.__vixiAgentMaker();}}catch(e){E.agent=String(e&&e.message||e);}"
            "try{" + _SET_TOKEN.replace("TOKEN", json.dumps(token)) + _APPLY.replace("MSG", json.dumps(msg)) +
            "var s=JSON.parse((function(){" + _STATUS + "})());s.errs=E;return JSON.stringify(s);"
            "}catch(e){return JSON.stringify({err:String(e&&e.message||e),errs:E});}})()")


def _loads(raw: Any) -> Any:
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except ValueError:
            return raw
    return raw


# ---------------------------------------------------------------------------------------------- the tools
class SafariBrowser:
    """Serves `browser.<tool>` for Safari. `runner(argv, timeout)` is injectable for tests (osascript, screencapture,
    sips all go through it). `keeper=False` (tests) turns the background loop off: call `tick()` yourself."""

    def __init__(self, runner: Runner | None = None, page_js: str | None = None,
                 sleep: Callable[[float], Awaitable[None]] = asyncio.sleep, clock: Callable[[], float] = time.monotonic,
                 hooks_js_src: str | None = None, overlay_js_src: str | None = None, keeper: bool = True,
                 pointer: Any = None, idle: Callable[[], float] | None = None, front: Callable[[], tuple[int | None, str | None]] | None = None):
        self.run = runner or run_process
        # Real input (safari_input.py: a wheel and a mouse move posted to Safari's pid) and the facts the hover gate needs: how long the
        # user has been idle and which app is in front (the computer tool's hand-off model). All injectable for tests.
        self.pointer = pointer if pointer is not None else safari_input.RealInput()
        if idle is None or front is None:
            from hermes_node.tools.computer import hostos
            idle, front = idle or hostos.user_idle_s, front or hostos.frontmost
        self.idle, self.front = idle, front
        self._page_js, self._hooks_js, self._overlay_js = page_js, hooks_js_src, overlay_js_src
        self.sleep, self.clock = sleep, clock
        self.session = Session(clock)
        self._keeper_on = keeper
        self._keeper_task: asyncio.Task[None] | None = None
        self.linked: dict[str, set[asyncio.Future[Any]]] = {}
        self.rec: dict[str, dict[str, Any]] = {}      # tab id -> recording (browser.record): small frames of a run

    # ------------------------------------------------------------ script sources
    @property
    def page_js(self) -> str:
        if self._page_js is None:
            self._page_js = PAGE_JS_PATH.read_text(encoding="utf-8")
        return self._page_js

    @property
    def hooks_src(self) -> str:
        if self._hooks_js is None:
            self._hooks_js = HOOKS_JS_PATH.read_text(encoding="utf-8")
        return self._hooks_js

    @property
    def overlay_src(self) -> str:
        if self._overlay_js is None:
            self._overlay_js = OVERLAY_JS_PATH.read_text(encoding="utf-8")
        return self._overlay_js

    # ------------------------------------------------------------ osascript
    async def jxa(self, script: str, arg: dict[str, Any] | None = None, timeout: float = 20.0) -> Any:
        argv = ["osascript", "-l", "JavaScript", "-e", script]
        if arg is not None:
            argv.append(json.dumps(arg))
        try:
            code, out, err = await self.run(argv, timeout)
        except ToolError as e:
            if e.code == "timeout" and arg is not None and ("code" in arg or "items" in arg):
                # A page that does not answer an Apple event for this long almost always has a JavaScript dialog open.
                raise ToolError("dialog_suspected", "Safari did not answer: this tab may be showing a JavaScript dialog "
                                "(alert / confirm / 'leave this page?') that Vixi cannot reach. Ask the user to answer it in "
                                "Safari, then try again.") from None
            raise
        if code != 0:
            raise map_osa_error(err or out)
        try:
            return json.loads(out.strip() or "null")
        except ValueError:
            raise ToolError("browser_error", f"unexpected osascript output: {out[:200]}") from None

    async def dojs(self, tab: tuple[int, int], code: str, timeout: float = 20.0) -> Any:
        res = await self.jxa(JXA_DOJS, {"w": tab[0], "i": tab[1], "code": code}, timeout)
        return res.get("r") if isinstance(res, dict) else None

    async def _park_wait(self, tab: tuple[int, int], val: Any, timeout: float) -> Any:
        if isinstance(val, dict) and isinstance(val.get("__pending"), str):
            key, deadline = val["__pending"], self.clock() + timeout
            while True:
                await self.sleep(0.25)
                raw = await self.dojs(tab, pending_poll(key), timeout=10.0)
                if raw not in (None, ""):
                    return _loads(raw)
                if self.clock() >= deadline:
                    raise ToolError("timeout", f"the page did not answer within {int(timeout)} s")
        return val

    async def _run_js(self, tab: tuple[int, int], code: str, timeout: float) -> Any:
        """Run page JS that answers with {r, m} / {error} / {need}; re-install the scripts once when a document
        lost them (a navigation between two calls). Returns (payload, meta)."""
        for attempt in (0, 1):
            raw = await self.dojs(tab, code, timeout=min(timeout, 20.0))
            val = await self._park_wait(tab, _loads(raw), timeout)
            if isinstance(val, dict) and val.get("need") and attempt == 0:
                await self.install(tab)
                continue
            break
        if isinstance(val, dict) and isinstance(val.get("error"), dict):
            e = val["error"]
            raise ToolError(str(e.get("code") or "page_error"), str(e.get("message") or "page script error"))
        if isinstance(val, dict) and val.get("need"):
            raise ToolError("browser_error", "the page does not allow Vixi's scripts (it replaced them, or Safari blocked them)")
        if isinstance(val, dict) and "r" in val:
            return _loads(val["r"]), (val.get("m") or {})
        if isinstance(val, dict) and "value" in val:
            return val, (val.get("m") or {})
        return val, {}

    async def page(self, tab: tuple[int, int], fn: str, args: dict[str, Any], timeout: float = 20.0, frame: int | None = None) -> tuple[Any, dict[str, Any]]:
        a = {k: v for k, v in args.items() if k not in ("tab", "browser", "background")}
        val, meta = await self._run_js(tab, call_js(fn, a, frame), timeout)
        if isinstance(val, dict) and isinstance(val.get("error"), dict):
            e = val["error"]
            raise ToolError(str(e.get("code") or "page_error"), str(e.get("message") or "page script error"))
        return val, meta

    async def hook(self, tab: tuple[int, int], kind: str, args: dict[str, Any] | None = None, timeout: float = 15.0) -> tuple[Any, dict[str, Any]]:
        val, meta = await self._run_js(tab, hooks_js(kind, args or {}), timeout)
        if isinstance(val, dict) and isinstance(val.get("error"), dict):
            e = val["error"]
            raise ToolError(str(e.get("code") or "page_error"), str(e.get("message") or "hook error"))
        return val, meta

    async def info(self, tab: tuple[int, int]) -> dict[str, Any]:
        info = await self.jxa(JXA_INFO, {"w": tab[0], "i": tab[1]})
        info["title"] = strip_mark(info.get("title", ""))
        return info

    async def wait_loaded(self, tab: tuple[int, int], timeout: float = LOAD_TIMEOUT_S, *, prev_url: str | None = None,
                          changed: bool = False) -> dict[str, Any]:
        """Poll the tab until the NEW document is complete. `prev_url`/`changed`: the navigation was started by us, so
        wait until the old document is gone (the URL changed, or a reload happened) before believing "complete";
        without "Allow JavaScript from Apple Events" just give the page a moment."""
        deadline = self.clock() + timeout
        await self.sleep(0.3)
        started = self.clock()
        probe = "JSON.stringify({rs:document.readyState,u:location.href,o:Math.round(performance.timeOrigin)})"
        base_origin = None
        while True:
            try:
                st = _loads(await self.dojs(tab, probe, timeout=10.0))
            except ToolError as e:
                if e.code == "not_allowed":
                    await self.sleep(1.5)
                    break
                raise
            if isinstance(st, dict):
                if base_origin is None:
                    base_origin = st.get("o")
                moved = (not changed) or st.get("u") != prev_url or st.get("o") != base_origin or (self.clock() - started) > 2.0
                if st.get("rs") == "complete" and moved:
                    break
            if self.clock() >= deadline:
                break
            await self.sleep(0.3)
        info = await self.info(tab)
        return {"url": info.get("url", ""), "title": info.get("title", "")}

    # ------------------------------------------------------------ install + sync + session
    async def install(self, tab: tuple[int, int], rec: Rec | None = None) -> dict[str, Any]:
        """Force-install hooks, indicator and agent in the tab's current document."""
        rec = rec or self.session.at(tab)
        token = rec.token if rec else self.session.new_token()
        msg = active_state_message(rec) if rec else None
        raw = await self.dojs(tab, boot_js(token, msg, self.hooks_src, self.overlay_src, self.page_js), timeout=20.0)
        st = _loads(raw)
        return st if isinstance(st, dict) else {}

    async def sync(self, tab: tuple[int, int], rec: Rec | None) -> dict[str, Any]:
        """Make sure the scripts are in the tab's document, show the indicator state of `rec`, and read the page's status."""
        token = rec.token if rec else self.session.new_token()
        msg = active_state_message(rec) if rec else None
        st = _loads(await self.dojs(tab, probe_js(token, msg), timeout=10.0))
        if isinstance(st, dict) and st.get("need"):
            # a page that already carries a token (the node restarted) keeps it
            st = await self.install(tab, rec) if rec else _loads(await self.dojs(
                tab, boot_js(st.get("tok") or token, msg, self.hooks_src, self.overlay_src, self.page_js), timeout=20.0))
        if isinstance(st, dict) and st.get("err"):
            raise ToolError("browser_error", f"Safari page script: {st['err']}")
        return st if isinstance(st, dict) else {}

    def _start_keeper(self) -> None:
        if not self._keeper_on or (self._keeper_task and not self._keeper_task.done()):
            return
        try:
            self._keeper_task = asyncio.get_running_loop().create_task(self._keeper())
        except RuntimeError:
            self._keeper_task = None

    async def _keeper(self) -> None:
        """While Vixi holds a tab: keep the indicator on it (navigations replace the document), notice Stop / Take over
        / Hand back, and let go of a tab Vixi stopped using."""
        try:
            while self.session.live():
                await self.sleep(1.5)
                try:
                    await self.tick()
                except ToolError:
                    pass
        finally:
            self._keeper_task = None

    async def tick(self) -> None:
        """One keeper pass: timers, then one batched look at every live tab."""
        sess = self.session
        for rec, why in sess.due(self.clock()):
            if why == "release":
                await self.release(rec, "idle")
            elif why == "idle":
                rec.state, rec.dirty = "idle", True
        live = sess.live()
        if not live:
            return
        items = [{"w": r.loc[0], "i": r.loc[1], "js": probe_js(r.token, active_state_message(r) if r.dirty else None)} for r in live]
        try:
            res = await self.jxa(JXA_MULTI, {"items": items}, timeout=15.0)
        except ToolError:
            return
        for rec, row in zip(live, res if isinstance(res, list) else []):
            await self._after_probe(rec, row)

    async def _after_probe(self, rec: Rec, row: dict[str, Any]) -> None:
        sess = self.session
        if row.get("gone") or (row.get("err") and not str(row.get("err")).count("Allow JavaScript")):
            await self.relocate(rec)
            return
        if row.get("err"):
            return
        st = _loads(row.get("r"))
        if not isinstance(st, dict):
            return
        if st.get("need"):
            # a new document in the tab (the user, or the page, navigated): bring the scripts back with the same state
            try:
                await self.install(rec.loc, rec)
            except ToolError:
                pass
            return
        rec.dirty = False
        rec.ack = False
        before = rec.state
        err = sess.observe(rec, st.get("ctl") or "")
        if err is not None:
            self.abort(rec, err)
        if rec.state == "released":  # "Dismiss" on the pill
            await self.release(rec, "dismissed")
        elif rec.state != before and rec.state in ("active", "idle", "takeover", "stopped"):
            rec.dirty = True

    def abort(self, rec: Rec, err: ToolError) -> None:
        """Stop / Take over while a call runs: cancel it; the call raises `err`."""
        rec.abort = err
        for fut in list(self.linked.get(rec.token, ())):
            fut.cancel()

    async def relocate(self, rec: Rec) -> None:
        """The tab is not where it was (tabs were closed or moved): find the token again, or forget the tab."""
        try:
            found = await self.jxa(JXA_FIND, {"tokens": [rec.token], "windows": None}, timeout=20.0)
        except ToolError:
            return
        loc = found.get(rec.token) if isinstance(found, dict) else None
        if loc:
            self.session.move(rec, parse_tab(loc))
        else:
            self.session.drop(rec)

    async def release(self, rec: Rec, reason: str = "done") -> None:
        """Vixi lets go of the tab: indicator and title marker go; a tab Vixi opened stays flagged `hermes`."""
        self.session.release(rec)
        for fut in list(self.linked.pop(rec.token, ())):
            if reason in ("stop", "dismissed"):
                fut.cancel()
        await self._reset_emulation(rec)
        try:
            await self.dojs(rec.loc, "(function(){var w=window;try{if(w.__vixiOverlay)w.__vixiOverlay.apply({op:'remove'});"
                            "if(w.__vixiCtl)w.__vixiCtl.state='active';}catch(e){}return 1;})()", timeout=6.0)
        except ToolError:
            pass

    async def enter(self, tab: tuple[int, int], name: str, *, background: bool = False, opened: bool = False,
                    focus: bool | None = None) -> Rec:
        """Start of a tool call on a tab: adopt it (indicator, title marker, window in front, tab selected) and refuse
        while the user has Stopped it or taken it over."""
        sess = self.session
        rec = sess.at(tab)
        if rec is not None and rec.state in ("stopped", "takeover"):
            try:  # did the user press "Let Vixi continue" / "Hand back to Vixi" since the keeper last looked?
                sess.observe(rec, (await self.sync(tab, rec)).get("ctl") or "")
            except ToolError:
                pass
        if rec is not None:
            sess.check(rec)  # raises user_stopped / user_took_over
        st = await self.sync(tab, rec)
        tok = st.get("tok") or ""
        ctl = st.get("ctl") or ""
        if rec is None or (tok and tok != rec.token):
            found = sess.by_token(tok) if tok else None
            if found is not None:
                sess.move(found, tab)
                rec = found
            else:
                rec = sess.adopt(tab, tok or sess.new_token(), opened=opened)
        elif opened:
            rec.opened = True
        err = sess.observe(rec, ctl)
        if rec.state == "released":  # let go earlier, or "Dismiss" on the pill: take the tab again
            sess.readopt(rec)
            if ctl == "dismissed":
                await self.dojs(tab, "(function(){var o=window.__vixiOverlay;if(o)o.apply({op:'ack',state:'active'});return 1;})()", timeout=6.0)
        elif err is not None:
            raise err
        else:
            rec.state = "active" if rec.state in ("idle", "active") else rec.state
        rec.last_call = self.clock()
        rec.calls += 1
        want_focus = focus is True   # never in front unless asked (user_browser_activate): the user keeps their screen
        if rec.new:
            rec.new = False
            rec.dirty = True
            if want_focus:
                try:
                    await self.jxa(JXA_ACTIVATE, {"w": tab[0], "i": tab[1]})
                except ToolError:
                    pass
        if rec.state == "idle":
            rec.state, rec.dirty = "active", True
        if rec.dirty:
            await self.dojs(tab, "(function(){var o=window.__vixiOverlay;if(o)o.apply(" + json.dumps(active_state_message(rec)) + ");return 1;})()", timeout=6.0)
            rec.dirty = False
            rec.ack = False
        self._start_keeper()
        return rec

    def leave(self, rec: Rec | None) -> None:
        if rec is not None:
            rec.last_call = self.clock()

    async def _tabcall(self, name: str, a: dict[str, Any], fn: Callable[[tuple[int, int], Rec], Awaitable[Any]]) -> Any:
        """The shape of every tab tool: adopt the tab, run `fn`, abort it when the user presses Stop / Take over, and
        add what the user did in the tab meanwhile and any dialog the page hook answered."""
        tab = parse_tab(a.get("tab"))
        rec = await self.enter(tab, name, background=a.get("background") is True)
        fut = asyncio.ensure_future(fn(tab, rec))
        self.linked.setdefault(rec.token, set()).add(fut)
        still = asyncio.ensure_future(self._still(tab, rec, name, a))
        try:
            if name in TOOL_LOOK:
                await self.show_cursor(tab, rec, TOOL_LOOK[name], a, wait=False)
            res = await fut
        except asyncio.CancelledError:
            err = rec.abort
            if err is not None and fut.cancelled():
                rec.abort = None
                raise err from None
            raise
        finally:
            still.cancel()
            self.linked.get(rec.token, set()).discard(fut)
            self.leave(rec)
        if name in FRAME_TOOLS and (r := self.rec.get(tab_id(tab))) and not r["stopped"]:
            with contextlib.suppress(Exception):     # a frame is a bonus: never fail the step over it
                await self._snap(tab, Rec.none(), name)
        return res

    async def _still(self, tab: tuple[int, int], rec: Rec, name: str, a: dict[str, Any]) -> None:
        """A step still running after STILL_AFTER_S says "Still working…" at the cursor's rest, repeated while it lasts (a wait says
        "Waiting for the page" the whole time). Decoration: never fails the tool."""
        if name == "browser.wait":
            return
        try:
            await asyncio.sleep(STILL_AFTER_S)
            while True:
                await self.show_cursor(tab, rec, "stillWorking", a, wait=False)
                await asyncio.sleep(STILL_EVERY_S)
        except Exception:  # noqa: BLE001 - incl. cancellation of the pinger when the step ends
            return

    @staticmethod
    def decorate(res: Any, meta: dict[str, Any]) -> Any:
        if not isinstance(res, dict):
            return res
        a = meta.get("a")
        if isinstance(a, dict) and a.get("changed"):
            res["user_activity"] = {
                "events": a.get("count"), "kinds": a.get("kinds"), "last_target": a.get("last_target"),
                "seconds_ago": round(a["age_ms"] / 1000) if isinstance(a.get("age_ms"), (int, float)) else None,
                "note": "The user used this tab since your last call (typing, clicking or scrolling). Their changes are in the page "
                        "now: re-read it (user_browser_snapshot) before relying on earlier refs or values, and do not undo what they did."}
        d = meta.get("d")
        if isinstance(d, list) and d:
            res["dialogs_handled"] = [
                {"type": x.get("type"), "message": x.get("message"), "answered": x.get("answered"),
                 **({"text": x["text"]} if x.get("text") is not None else {})} for x in d]
            res["dialog_note"] = ("Safari cannot hold a page dialog open for you, so it was answered at once (default: dismissed, "
                                  "alert: ok). To answer differently, call user_browser_dialog with action accept (and text for a "
                                  "prompt) BEFORE the click or key press that opens it, then repeat that step.")
        return res

    # ------------------------------------------------------------ the AI cursor
    async def _cursor_point(self, tab: tuple[int, int], spec: Any, scroll: bool) -> dict[str, Any] | None:
        """Where (viewport CSS px) and what a {ref} / {selector} / {x, y} spec points at; None when it points at nothing."""
        if not isinstance(spec, dict):
            return None
        if spec.get("ref") not in (None, "") or spec.get("selector"):
            val, _ = await self.page(tab, "resolve", {"ref": spec.get("ref"), "selector": spec.get("selector"), "scroll": scroll}, timeout=8)
            if isinstance(val, dict) and isinstance(val.get("x"), (int, float)) and isinstance(val.get("y"), (int, float)):
                return {"x": val["x"], "y": val["y"], "name": val.get("name"), "secret": val.get("secret")}
            return None
        if isinstance(spec.get("x"), (int, float)) and isinstance(spec.get("y"), (int, float)):
            return {"x": spec["x"], "y": spec["y"]}
        return None

    async def show_cursor(self, tab: tuple[int, int], rec: Rec, kind: str, args: dict[str, Any], *, frame: int | None = None,
                          wait: bool = True) -> None:
        """Glide the AI cursor to what this call is about to touch, with a plain-words label, and wait for it to arrive so the
        real input lands as the ripple does. Never fails the tool: the cursor is decoration."""
        if rec.state != "active" or not rec.token:
            return
        try:
            at = to = None
            if frame is None and kind not in LOOK_KINDS:  # (a point inside an iframe would need the frame's offset: label only)
                at = await self._cursor_point(tab, args.get("from") if kind == "drag" else args, scroll=kind != "scroll")
                if kind == "drag" and at:
                    if isinstance(args.get("to"), dict):
                        to = await self._cursor_point(tab, args["to"], scroll=False)
                    elif isinstance(args.get("dx"), (int, float)) or isinstance(args.get("dy"), (int, float)):
                        to = {"x": at["x"] + (args.get("dx") or 0), "y": at["y"] + (args.get("dy") or 0)}
            msg = cursor_message(kind, args, at, to)
            raw = await self.dojs(tab, "(function(){var o=window.__vixiOverlay;if(!o)return 0;var r=o.apply(%s);return r&&r.ms||0;})()" % json.dumps(msg), timeout=6.0)
            ms = float(raw) if isinstance(raw, (int, float)) else 0.0
            if wait and ms > 0:
                await self.sleep(min(ms / 1000, MAX_GLIDE_S))
        except Exception:  # noqa: BLE001 - never fail the tool over a cursor
            pass

    # ------------------------------------------------------------ tools
    async def invoke(self, tool: str, args: dict[str, Any], timeout_s: float = 30.0) -> Any:
        fn = getattr(self, f"t_{tool}", None)
        if fn is None:
            raise ToolError("unknown_tool", f"Safari does not provide browser.{tool}")
        return await fn(args, timeout_s)

    async def _tab_rows(self, probe: bool = True) -> dict[str, Any]:
        origins = sorted({o for o in (origin_of(r.url) for r in self.session.all()) if o}) if probe else []
        res = await self.jxa(JXA_TABS, {"origins": origins})
        if probe and res.get("running"):
            self.session.reconcile(res.get("tabs", []))
        return res

    async def t_tabs(self, a: dict[str, Any], timeout: float) -> dict[str, Any]:
        res = await self._tab_rows()
        live_windows = {w["window"] for w in res.get("windows", [])}
        for name in [n for n, w in self.session.group_windows.items() if w not in live_windows]:
            self.session.group_windows.pop(name, None)       # the user closed that window
        tabs = []
        groups: dict[str, dict[str, Any]] = {}
        for t in res.get("tabs", []):
            rec = self.session.at(parse_tab(t["tab"]))
            row = {k: v for k, v in t.items() if k != "tok"}
            row["title"] = strip_mark(row.get("title", ""))
            group = self.session.group_of(rec)
            row.update(pinned=None, audible=None, muted=None, incognito=None, group=group,
                       hermes=bool(rec and rec.opened), vixi=(rec.state if rec and rec.state != "released" else None))
            tabs.append(row)
            if group:
                g = groups.setdefault(group, {"name": group, "tabs": []})
                g["tabs"].append(row["tab"])
                if self.session.group_windows.get(group) == row["window"]:
                    g["window"] = row["window"]
                if group in self.session.group_colors:
                    g["color"] = self.session.group_colors[group]
        for name, win in self.session.group_windows.items():
            groups.setdefault(name, {"name": name, "tabs": []}).setdefault("window", win)
        return {"browser": "safari", "tabs": tabs, "groups": list(groups.values()), "focused_window": res.get("focused_window"),
                "note": "Safari does not report pinned / muted / audible / private state or its own tab groups to scripts (null = unknown). "
                        "Vixi's groups are its own bookkeeping: tabs Vixi opened are in \"Vixi\"; a group can have a Safari window of its own "
                        "(window new, or open with group). Tab ids are window:position; they change when tabs are closed or moved, so list the tabs again after that.",
                **({} if res.get("running") else {"note": "Safari is not running."})}

    async def _group_window(self, group: str) -> str | None:
        """The id of the live Safari window that stands for `group`, or None (then the first tab opens a new one)."""
        win = self.session.group_windows.get(group)
        if win is None:
            return None
        rows = await self._tab_rows(probe=False)
        return win if any(w["window"] == win for w in rows.get("windows", [])) else None

    async def t_open(self, a: dict[str, Any], timeout: float) -> dict[str, Any]:
        url = a.get("url")
        if not isinstance(url, str) or not re.match(r"^(https?://|about:blank$)", url):
            raise ToolError("invalid", "url must be an http(s) URL")
        group = str(a["group"]).strip()[:60] if a.get("group") not in (None, "") else None
        window = str(a["window"]) if a.get("window") else None
        if group and not window:
            window = await self._group_window(group)
            if window is None:          # the group's first tab: Safari gets a window of its own for it (Safari has no tab groups)
                made = await self.jxa(JXA_WINDOW_NEW, {"url": url, "bounds": None})
                self.session.group_windows[group] = made["window"]
                res: dict[str, Any] = {"tab": made["tab"], "window": made["window"]}
                loc = parse_tab(res["tab"])
                self.session.shift_for_new(loc)
                rec = self.session.adopt(loc, self.session.new_token(), opened=True)
                rec.group = group
                return await self._finish_open(loc, res, timeout, new_window=True)
        res = await self.jxa(JXA_OPEN, {"url": url, "active": False,   # always a background tab: Vixi never takes the user's screen
                                        "window": window})
        loc = parse_tab(res["tab"])
        self.session.shift_for_new(loc)
        rec = self.session.adopt(loc, self.session.new_token(), opened=True)  # Vixi's from now on; the indicator follows once the page loaded
        if group:
            rec.group = group
        return await self._finish_open(loc, res, timeout)

    async def _finish_open(self, loc: tuple[int, int], res: dict[str, Any], timeout: float, *, new_window: bool = False) -> dict[str, Any]:
        loaded = await self.wait_loaded(loc, min(LOAD_TIMEOUT_S, max(timeout - 5, 1)))
        try:
            rec = await self.enter(loc, "browser.open", opened=True, focus=False)
            self.leave(rec)
        except ToolError as e:
            if e.code != "not_allowed":  # JavaScript from Apple Events off: the tab still opens, unmarked
                raise
        rec = self.session.at(loc)
        return {"tab": res["tab"], "window": res.get("window"), "opened": True,
                **({"group": self.session.group_of(rec)} if rec else {}), **({"new_window": True} if new_window else {}), **loaded}

    async def t_close(self, a: dict[str, Any], timeout: float) -> dict[str, Any]:
        tab = parse_tab(a.get("tab"))
        rec = self.session.at(tab)
        await self.jxa(JXA_CLOSE, {"w": tab[0], "i": tab[1]})
        if rec is not None:
            for fut in list(self.linked.pop(rec.token, ())):
                fut.cancel()
        self.session.closed(tab)
        return {"closed": True, "tab_closed": True}

    async def t_activate(self, a: dict[str, Any], timeout: float) -> dict[str, Any]:
        tab = parse_tab(a.get("tab"))
        await self.jxa(JXA_ACTIVATE, {"w": tab[0], "i": tab[1]})
        return {"tab": tab_id(tab), "window": str(tab[0])}

    async def t_navigate(self, a: dict[str, Any], timeout: float) -> dict[str, Any]:
        url, action = a.get("url"), a.get("action")
        if url and (not isinstance(url, str) or not re.match(r"^(https?://|about:blank$)", url)):
            raise ToolError("invalid", "url must be an http(s) URL")
        if not url and action not in ("reload", "back", "forward"):
            raise ToolError("invalid", "navigate needs url or action back/forward/reload")

        async def go(tab: tuple[int, int], rec: Rec) -> dict[str, Any]:
            await self.show_cursor(tab, rec, "navigate", a, wait=False)
            before = await self.info(tab)
            if url:
                await self.jxa(JXA_SET_URL, {"w": tab[0], "i": tab[1], "url": url})
            elif action == "reload":
                await self.jxa(JXA_SET_URL, {"w": tab[0], "i": tab[1], "url": None})
            else:
                await self.dojs(tab, f"history.{action}(); 1")
            loaded = await self.wait_loaded(tab, min(LOAD_TIMEOUT_S, max(timeout - 5, 1)), prev_url=before.get("url"), changed=True)
            await self.sync(tab, rec)
            return {"tab": tab_id(tab), **loaded}
        return await self._tabcall("browser.navigate", a, go)

    # -- reading and acting through the page agent
    @staticmethod
    def _split_frame(args: dict[str, Any]) -> tuple[dict[str, Any], int | None]:
        """`ref: "f3:e12"` (or `frame: 3` / "f3") -> the call goes to same-origin frame 3 with ref e12."""
        args = dict(args)
        frame = args.pop("frame", None)
        args.pop("frames", None)
        if isinstance(frame, str):
            m = re.fullmatch(r"f?(\d+)", frame.strip())
            if not m:
                raise ToolError("invalid", "frame must be a number like 3 (the N of a ref f3:e12)")
            frame = int(m.group(1))
        for holder in (args, args.get("from") if isinstance(args.get("from"), dict) else None):
            if holder is None:
                continue
            m = re.fullmatch(r"f(\d+):(.+)", str(holder.get("ref") or ""))
            if m:
                frame = int(m.group(1))
                holder["ref"] = m.group(2)
        return args, (int(frame) if frame else None)

    async def _agent_tool(self, name: str, fn: str, a: dict[str, Any], timeout: float, *, defaults: dict[str, Any] | None = None,
                          with_meta: bool = False, nav: bool = False,
                          pre: Callable[[tuple[int, int], dict[str, Any], int | None], Awaitable[dict[str, Any] | None]] | None = None,
                          after: Callable[[tuple[int, int], dict[str, Any], dict[str, Any]], Awaitable[dict[str, Any]]] | None = None) -> dict[str, Any]:
        args, frame = self._split_frame({**(defaults or {}), **a})

        async def go(tab: tuple[int, int], rec: Rec) -> dict[str, Any]:
            if fn in CURSOR_KIND:
                await self.show_cursor(tab, rec, CURSOR_KIND[fn], args, frame=frame, wait=fn not in ("scroll", "press") and fn not in ("snapshot", "text", "find", "dom"))
            val, meta = None, {}
            if pre is not None:      # a step that may already have done the work (a real wheel): its answer replaces the page call
                val = await pre(tab, args, frame)
            if val is None:
                val, meta = await self.page(tab, fn, args, timeout=max(timeout - 5, 5), frame=frame)
            out = val if isinstance(val, dict) else {"value": val}
            if with_meta:
                out = {"tab": tab_id(tab), **out}
                out.setdefault("url", meta.get("u", ""))
                out.setdefault("title", meta.get("t", ""))
            elif nav:
                out = {**out, "url": meta.get("u", ""), "title": meta.get("t", "")}
            if after is not None and frame is None:
                out = await after(tab, out, args)
            return self.decorate(out, meta)
        return await self._tabcall(name, a, go)

    # ---- same-origin iframes (Chrome's frames.ts): outlines and text of the frames this page can reach
    async def frame_map(self, tab: tuple[int, int]) -> list[dict[str, Any]]:
        try:
            val, _ = await self._run_js(tab, frames_js(), 15.0)
        except ToolError:
            return []
        return [f for f in (val.get("frames") or [])] if isinstance(val, dict) else []

    async def snapshot_with_frames(self, tab: tuple[int, int], out: dict[str, Any], args: dict[str, Any]) -> dict[str, Any]:
        snap = out.get("snapshot")
        if not out.get("iframes") or not isinstance(snap, str) or not any(IFRAME_LINE.match(l) for l in snap.split("\n")):
            return out
        frames = await self.frame_map(tab)
        if not frames:
            return out
        budget = max(2000, int(args.get("max_chars") or 20000) - len(snap))
        state = {"budget": budget, "used": 0, "truncated": bool(out.get("truncated"))}

        async def expand(text: str, owner: int, depth: int) -> list[str]:
            res: list[str] = []
            for line in text.split("\n"):
                m = IFRAME_LINE.match(line)
                if not m:
                    res.append(line)
                    continue
                fr = next((f for f in frames if f["parent"] == owner and f["ref"] == m.group(2)), None)
                if fr is None or fr.get("hidden") or depth >= 3 or state["budget"] < 400:
                    why = "(hidden or empty frame)" if fr and fr.get("hidden") else "(nested too deep)" if depth >= 3 else \
                        "(skipped: output limit)" if state["budget"] < 400 else "(contents not readable)"
                    res.append(line.replace("(contents not included)", why))
                    continue
                try:
                    val, _ = await self.page(tab, "snapshot", {"max_chars": min(state["budget"], 12000)}, timeout=15, frame=fr["fid"])
                except ToolError:
                    res.append(line.replace("(contents not included)", "(contents not readable)"))
                    continue
                inner = [l for l in await expand(str((val or {}).get("snapshot", "")), fr["fid"], depth + 1) if l.strip()]
                if not inner:
                    res.append(line.replace("(contents not included)", "(empty frame)"))
                    continue
                size = len("\n".join(inner))
                state["used"] += size
                state["budget"] -= size
                state["truncated"] = state["truncated"] or bool((val or {}).get("truncated"))
                res.append(line.replace("(contents not included)", f"[frame=f{fr['fid']}] {str(fr['url']).split('?')[0]}"))
                pad = m.group(1) + "  "
                res.extend(pad + re.sub(r"\[ref=(e\d+)\]", lambda r: f"[ref=f{fr['fid']}:{r.group(1)}]", l) for l in inner)
            return res
        lines = await expand(snap, 0, 0)
        return {**out, "snapshot": "\n".join(lines), "truncated": state["truncated"], "frames": 1 if state["used"] else 0}

    async def text_with_frames(self, tab: tuple[int, int], out: dict[str, Any], args: dict[str, Any]) -> dict[str, Any]:
        if not out.get("iframes") or args.get("selector") or args.get("ref") or args.get("offset"):
            return out
        frames = await self.frame_map(tab)
        max_chars = int(args.get("max_chars") or 40000)
        share = max(1500, min(12000, int(max_chars * 0.3)))
        parts: list[str] = []
        used = 0
        for fr in frames:
            if fr.get("hidden") or (fr.get("width") or 0) * (fr.get("height") or 0) < 400:
                continue
            if used >= share:
                break
            try:
                val, _ = await self.page(tab, "text", {"max_chars": min(4000, share - used)}, timeout=15, frame=fr["fid"])
            except ToolError:
                continue
            t = str((val or {}).get("text", ""))
            if t.strip():
                block = f"\n\n--- frame f{fr['fid']} ({str(fr['url']).split('?')[0]}) ---\n{t}"
                parts.append(block)
                used += len(block)
        if not parts:
            return out
        room = max(1000, max_chars - used)
        text = str(out.get("text", ""))
        return {**out, "text": text[:room] + "".join(parts), "truncated": bool(out.get("truncated")) or len(text) > room, "frames": len(parts)}

    async def t_snapshot(self, a, timeout):
        return await self._agent_tool("browser.snapshot", "snapshot", a, timeout, defaults={"max_chars": 20000}, with_meta=True,
                                      after=self.snapshot_with_frames)

    async def t_text(self, a, timeout):
        return await self._agent_tool("browser.text", "text", a, timeout, defaults={"max_chars": 40000}, with_meta=True,
                                      after=self.text_with_frames)

    async def t_type(self, a, timeout):
        return await self._agent_tool("browser.type", "type", a, timeout)

    async def t_select(self, a, timeout):
        return await self._agent_tool("browser.select", "select", a, timeout)

    # -- scroll: a real wheel event when one can be delivered without foregrounding Safari, else the page agent (which dispatches a
    #    WheelEvent of its own before it scrolls, so wheel / scroll listeners of maps and virtual lists run either way)
    @staticmethod
    def _wheel_plan(a: dict[str, Any]) -> dict[str, Any] | None:
        """What a wheel can do: move a pane by pixels / ticks / a page-ish step. None for the rest (top / bottom, `to`, bringing a ref
        into view, an element inside an iframe): those are positions, not wheel turns."""
        if re.match(r"f\d+:", str(a.get("ref") or "")) or a.get("frame"):
            return None
        d = a.get("direction")
        if d in ("top", "bottom", "start", "end") or a.get("to"):
            return None
        num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)  # noqa: E731
        has_target = a.get("ref") not in (None, "") or bool(a.get("selector"))
        move = d in ("down", "up", "left", "right") or num(a.get("dy")) or num(a.get("dx"))
        if has_target and not move:
            return None
        plan: dict[str, Any] = {"dx": 0.0, "dy": 0.0, "page": False}
        amount = float(a["amount"]) * 100 if num(a.get("amount")) and a["amount"] > 0 else None
        if num(a.get("dy")) or num(a.get("dx")):
            plan["dy"], plan["dx"] = float(a.get("dy") or 0), float(a.get("dx") or 0)
        elif d in (None, "down"):
            plan["dy"], plan["page"] = amount or 0.0, amount is None
        elif d == "up":
            plan["dy"], plan["page"] = -(amount or 0.0), amount is None
        elif d == "right":
            plan["dx"], plan["page"] = amount or 0.0, amount is None
        elif d == "left":
            plan["dx"], plan["page"] = -(amount or 0.0), amount is None
        else:
            return None
        if plan["page"]:
            plan["sign"] = (-1 if d in ("up", "left") else 1)
            plan["axis"] = "x" if d in ("left", "right") else "y"
        return plan

    async def _window_geometry(self, tab: tuple[int, int]) -> dict[str, Any] | None:
        """The page area of the tab's window in screen points: {left, top (screen), iw, ih (viewport css px)} when the tab is the one showing
        in an on-screen window and its geometry is known, else None (nothing is ever switched to make it so)."""
        rows = await self._tab_rows(probe=False)
        win = next((w for w in rows.get("windows", []) if w.get("window") == str(tab[0])), None)
        if not win or win.get("miniaturized") or not all(isinstance(win.get(k), (int, float)) for k in ("left", "top")):
            return None
        row = next((t for t in rows.get("tabs", []) if t.get("tab") == tab_id(tab)), None)
        if not row or not row.get("active"):
            return None       # Safari draws only the selected tab: a wheel would reach the user's tab, not this one
        gm = _loads(await self.dojs(tab, GEO_JS, timeout=10))
        if not isinstance(gm, dict) or not all(isinstance(gm.get(k), (int, float)) and gm[k] for k in ("ow", "oh", "iw", "ih")):
            return None
        return {"left": win["left"] + (gm["ow"] - gm["iw"]), "top": win["top"] + (gm["oh"] - gm["ih"]), "iw": gm["iw"], "ih": gm["ih"],
                "front": rows.get("focused_window") == str(tab[0])}

    async def _real_wheel(self, tab: tuple[int, int], args: dict[str, Any], plan: dict[str, Any], timeout: float) -> dict[str, Any] | None:
        """Deliver the wheel to Safari's process (no focus, no cursor movement) and MEASURE it: the pane's position before and after.
        Returns the scroll result, or None when it did not work (nothing delivered, ignored, wrong way): the caller then scrolls through
        the page agent. A page that received the wheel but did not scroll (a map, a virtual list) is a success, not a reason to repeat it."""
        pid = self.pointer.pid() if getattr(self.pointer, "pid", None) else None
        if not pid:
            return None
        geo = await self._window_geometry(tab)
        if geo is None or not geo["front"]:
            return None     # a pid-posted wheel is routed by Safari itself: only Safari's front window is certain to be the one that gets it
        pt = None
        if args.get("ref") not in (None, "") or args.get("selector"):
            pt = await self._cursor_point(tab, args, scroll=False)
        elif isinstance(args.get("x"), (int, float)) and isinstance(args.get("y"), (int, float)):
            pt = {"x": args["x"], "y": args["y"]}
        x, y = (pt["x"], pt["y"]) if pt else (geo["iw"] / 2, geo["ih"] / 2)
        probe = {"x": x, "y": y, "dy": 0}
        before, _ = await self.page(tab, "scroll", probe, timeout=10)
        if not isinstance(before, dict):
            return None
        dx, dy = plan["dx"], plan["dy"]
        if plan["page"]:         # like the page agent: 85% of the pane
            size = before.get("client_width" if plan["axis"] == "x" else "client_height") or (geo["iw"] if plan["axis"] == "x" else geo["ih"])
            if plan["axis"] == "x":
                dx = plan["sign"] * size * 0.85
            else:
                dy = plan["sign"] * size * 0.85
        if not dx and not dy:
            return None
        edge = (dy > 0 and before.get("at_bottom")) or (dy < 0 and before.get("at_top")) or (dx > 0 and before.get("at_right")) or (dx < 0 and before.get("at_left"))
        if edge and not (dx and dy):
            return {**before, "moved": False, "wheel": "real", "trusted": True}
        await self.dojs(tab, WHEEL_WATCH_JS, timeout=8)
        sx, sy = geo["left"] + x, geo["top"] + y
        steps = max(1, int(max(abs(dx), abs(dy)) // WHEEL_CHUNK_PX + (1 if max(abs(dx), abs(dy)) % WHEEL_CHUNK_PX else 0)))
        for k in range(steps):
            if not self.pointer.wheel(pid, tab[0], sx, sy, dx / steps, dy / steps):
                return None
            if k + 1 < steps:
                await self.sleep(0.03)
        await self.sleep(0.3)    # smooth scrolling settles
        after, _ = await self.page(tab, "scroll", probe, timeout=10)
        seen = _loads(await self.dojs(tab, "JSON.stringify(window.__vixiWheel||null)", timeout=8))
        if not isinstance(after, dict):
            return None
        mx, my = (after.get("scroll_x") or 0) - (before.get("scroll_x") or 0), (after.get("scroll_y") or 0) - (before.get("scroll_y") or 0)
        right_way = (my * dy > 0) or (mx * dx > 0)
        wrong_way = (my * dy < 0) or (mx * dx < 0)
        if wrong_way and not right_way:     # the sign convention differs on this macOS: undo what it did, then use the page agent
            with contextlib.suppress(ToolError):
                await self.page(tab, "scroll", {**probe, "dx": -mx, "dy": -my}, timeout=10)
            return None
        out = {**after, "moved": bool(mx or my), "wheel": "real", "trusted": True}
        if mx or my:
            return out
        if isinstance(seen, dict) and (seen.get("n") or 0) > 0:
            out["wheel_received"] = True    # the page saw the wheel and handled it itself (map, virtual list): look at the page
            return out
        return None

    async def t_scroll(self, a, timeout):
        plan = self._wheel_plan(a)

        async def pre(tab: tuple[int, int], args: dict[str, Any], frame: int | None) -> dict[str, Any] | None:
            if plan is None or frame is not None:
                return None
            try:
                return await self._real_wheel(tab, args, plan, timeout)
            except ToolError as e:
                if e.code in ("user_stopped", "user_took_over", "not_allowed", "no_tab"):
                    raise
                return None
        res = await self._agent_tool("browser.scroll", "scroll", a, timeout, defaults={"wheel_events": True}, pre=pre)
        if isinstance(res, dict) and "wheel" not in res:
            res["wheel"] = "synthetic"
            res["trusted"] = False
            if res.get("wheel_handled"):
                res["note"] = "The page handled the wheel event itself (a map or a custom list): look at the page, scroll_y may not change."
        return res

    async def _real_hover(self, tab: tuple[int, int], x: float, y: float) -> tuple[bool, str]:
        """A real mouse move (posted to Safari's pid: the user's cursor does not move) so CSS `:hover` rules apply. Only when Safari is
        ALREADY the frontmost app, this tab is the one showing in the front window and the user has been idle (the computer tool's
        hand-off rule: IDLE_S). Returns (done, why not)."""
        from hermes_node.tools.computer.handoff import IDLE_S
        pid = self.pointer.pid() if getattr(self.pointer, "pid", None) else None
        if not pid:
            return False, "real pointer input is not available here"
        front_pid, _ = self.front()
        if front_pid != pid:
            return False, "Safari is not the app in front (Vixi does not bring it forward)"
        if self.idle() < IDLE_S:
            return False, "the user is using the Mac right now"
        geo = await self._window_geometry(tab)
        if geo is None or not geo["front"]:
            return False, "this tab is not the one showing in Safari's front window"
        if not self.pointer.move(pid, tab[0], geo["left"] + x, geo["top"] + y):
            return False, "the pointer event could not be posted"
        return True, ""

    async def t_hover(self, a, timeout):
        ms = a.get("duration_ms") if isinstance(a.get("duration_ms"), (int, float)) else 450
        res = await self._agent_tool("browser.hover", "hover", {k: v for k, v in a.items() if k != "duration_ms"}, timeout)
        tab = parse_tab(a.get("tab"))
        real, why = False, "the hover point is unknown"
        if isinstance(res.get("x"), (int, float)) and isinstance(res.get("y"), (int, float)) and not a.get("frame") \
                and not re.match(r"f\d+:", str(a.get("ref") or "")):
            try:
                real, why = await self._real_hover(tab, res["x"], res["y"])
            except ToolError:
                real, why = False, "the window position could not be read"
        await self.sleep(min(max(ms, 0), 5000) / 1000)
        if a.get("ref") is not None or a.get("selector"):
            hargs, hframe = self._split_frame({k: a[k] for k in ("ref", "selector", "frame") if a.get(k)})
            val, _ = await self.page(tab, "hover_info", hargs, timeout=10, frame=hframe)
            res = {**res, **(val if isinstance(val, dict) else {})}
        res["trusted"] = False
        if real:
            res["hover_real"] = True
            res["hint"] = ("Take a user_browser_snapshot (or screenshot) now to see what appeared; popups lists menus and tooltips that "
                           "opened. The pointer was really moved there too, so CSS :hover rules apply.")
            return res
        res["hover_css_only"] = True
        res["hover_real"] = False
        res["hover_why"] = why
        res["hint"] = ("Take a user_browser_snapshot (or screenshot) now to see what appeared; popups lists menus and tooltips that "
                       "opened. Safari hover is synthetic (pointer and mouse events on the element and its parents), and CSS-only :hover "
                       "menus do not react to it (" + why + "). If nothing opened, click the menu's trigger instead.")
        return res

    async def t_dom(self, a, timeout):
        return await self._agent_tool("browser.dom", "dom", a, timeout, with_meta=True)

    async def t_find(self, a, timeout):
        return await self._agent_tool("browser.find", "find", a, timeout)

    async def t_storage(self, a, timeout):
        return await self._agent_tool("browser.storage", "storage", a, timeout)

    async def t_form_input(self, a, timeout):
        if a.get("value") is None:
            raise ToolError("invalid", "value is required (text, number, true / false, or a list for a multi-select)")
        if a.get("ref") is None and not a.get("selector"):
            raise ToolError("invalid", "pass ref (from a snapshot or find) or selector")
        return await self._agent_tool("browser.form_input", "form_input", a, timeout)

    async def t_drag(self, a, timeout):
        return await self._agent_tool("browser.drag", "drag", a, timeout, nav=True)

    async def t_press(self, a, timeout):
        res = await self._with_new_tabs("browser.press", "press", a, timeout)
        return res

    async def t_click(self, a, timeout):
        r = self.rec.get(tab_id(parse_tab(a.get("tab")))) if a.get("tab") not in (None, "") else None
        if r and not r["stopped"]:     # mark the click in the filmstrip
            with contextlib.suppress(Exception):
                if isinstance(a.get("x"), (int, float)) and isinstance(a.get("y"), (int, float)):
                    r["click"] = {"x": round(a["x"]), "y": round(a["y"])}
                elif a.get("ref") is not None or a.get("selector"):
                    cargs, cframe = self._split_frame({k: a[k] for k in ("ref", "selector", "frame") if a.get(k) is not None})
                    pt, _ = await self.page(parse_tab(a["tab"]), "resolve", cargs | {"scroll": False}, timeout=8, frame=cframe)
                    if isinstance(pt, dict) and isinstance(pt.get("x"), (int, float)) and cframe is None:
                        r["click"] = {"x": round(pt["x"]), "y": round(pt["y"])}
        return await self._with_new_tabs("browser.click", "click", a, timeout)

    # -- record: a filmstrip of a run (window screenshots; the tab must be the one showing in its window)
    async def _snap(self, tab: tuple[int, int], rec: Rec, tool: str) -> dict[str, Any]:
        r = self.rec.get(tab_id(tab))
        if not r or r["stopped"]:
            raise ToolError("invalid", "this tab is not recording: call record action=start first")
        shot = await self._screenshot(tab, rec, {"live": True, "max_w": r["width"], "quality": 50, "max_b64": 160_000})
        vp = shot.get("viewport") or {}
        f = {"index": 0, "data": shot["data"], "width": shot.get("width") or 0, "height": shot.get("height") or 0, "vw": vp.get("w") or shot.get("width") or 1,
             "vh": vp.get("h") or shot.get("height") or 1, "tool": tool.replace("browser.", ""), "at_ms": int((self.clock() - r["t0"]) * 1000)}
        if r.get("click"):
            f["click"], r["click"] = r["click"], None
        if len(r["frames"]) >= r["max"]:
            del r["frames"][len(r["frames"]) // 2]       # the first and last frames stay
        r["frames"].append(f)
        for i, x in enumerate(r["frames"]):
            x["index"] = i
        return f

    async def t_record(self, a, timeout):
        act = a.get("action") or "status"
        tid = tab_id(parse_tab(a.get("tab")))

        async def go(tab: tuple[int, int], rec: Rec) -> dict[str, Any]:
            r = self.rec.get(tid)

            def status() -> dict[str, Any]:
                return {"recording": bool(r and not r["stopped"]), "frames": len(r["frames"]) if r else 0, **({"max": r["max"]} if r else {})}
            if act == "start":
                mx, w = a.get("max_frames"), a.get("width")
                r = self.rec[tid] = {"frames": [], "t0": self.clock(), "stopped": False, "click": None,
                                     "max": max(2, min(int(mx) if isinstance(mx, (int, float)) and not isinstance(mx, bool) else 40, MAX_FRAMES)),
                                     "width": max(320, min(int(w) if isinstance(w, (int, float)) and not isinstance(w, bool) else 640, 1000))}
                await self._snap(tab, rec, "start")      # also proves screen recording is allowed and the tab is showing
                return {**status(), "recording": True, "note": "Safari frames are window screenshots: the tab must stay the one showing in its window "
                                                               "(a step that cannot capture adds no frame). Call record action=export when done."}
            if act == "status":
                return status()
            if act == "clear":
                self.rec.pop(tid, None)
                return {"cleared": True}
            if r is None:
                raise ToolError("invalid", "this tab has no recording: call record action=start first")
            if act == "stop":
                r["stopped"] = True
                return {"recording": False, "frames": len(r["frames"])}
            if act == "frame":
                i = a.get("index")
                i = int(i) if isinstance(i, (int, float)) and not isinstance(i, bool) else 0
                if not 0 <= i < len(r["frames"]):
                    raise ToolError("invalid", f"no frame {i} (there are {len(r['frames'])})")
                return dict(r["frames"][i])
            raise ToolError("invalid", "action must be start, stop, export, status or clear")
        return await self._tabcall("browser.record", a, go)

    async def _with_new_tabs(self, name: str, fn: str, a: dict[str, Any], timeout: float) -> dict[str, Any]:
        before = await self._tab_rows(probe=False)
        res = await self._agent_tool(name, fn, a, timeout, nav=True)
        created: list[dict[str, Any]] = []
        for _ in range(4):
            await self.sleep(0.2)
            after = await self._tab_rows(probe=False)
            created = self._new_tabs(before, after)
            if created:
                break
        if created:
            adopted = []
            for t in created:
                loc = parse_tab(t["tab"])
                self.session.shift_for_new(loc)
                try:
                    await self.enter(loc, name, opened=True, focus=True)
                except ToolError:
                    pass
                adopted.append({"tab": t["tab"], "url": t["url"], "title": strip_mark(t["title"])})
            res["new_tabs"] = adopted
            res["note"] = "The click opened a new tab; it is now marked as Vixi's. Use that tab id to continue there."
        return res

    @staticmethod
    def _new_tabs(before: dict[str, Any], after: dict[str, Any]) -> list[dict[str, Any]]:
        seen: dict[tuple[str, str], int] = {}
        for t in before.get("tabs", []):
            k = (t["window"], t["url"])
            seen[k] = seen.get(k, 0) + 1
        known_windows = {t["window"] for t in before.get("tabs", [])}
        out = []
        for t in after.get("tabs", []):
            k = (t["window"], t["url"])
            if seen.get(k, 0) > 0:
                seen[k] -= 1
            elif t["window"] not in known_windows or len(after["tabs"]) > len(before["tabs"]):
                out.append(t)
        return out

    async def t_upload(self, a, timeout):
        files = a.get("files")
        if not isinstance(files, list) or not files:
            raise ToolError("invalid", "files is required: [{name, mime, data_b64}]")
        at_point = isinstance(a.get("x"), (int, float)) and isinstance(a.get("y"), (int, float))
        if a.get("ref") is None and not a.get("selector") and not at_point:
            raise ToolError("invalid", "pass ref or selector of the file input (or the drop zone), or x and y of a drop target")

        uargs, uframe = self._split_frame({k: a[k] for k in ("ref", "selector", "frame", "x", "y") if a.get(k) is not None})

        async def go(tab: tuple[int, int], rec: Rec) -> dict[str, Any]:
            ids = []
            chunk = 600_000
            for f in files[:10]:
                b64 = str(f.get("data_b64") or "")
                if not b64:
                    raise ToolError("invalid", "each file needs data_b64")
                fid = f"u{int(time.time() * 1000):x}{len(ids)}"
                total = max(1, -(-len(b64) // chunk))
                for i in range(total):
                    await self.page(tab, "put_file", {"id": fid, "name": str(f.get("name") or "file"), "mime": str(f.get("mime") or "application/octet-stream"),
                                                      "index": i, "total": total, "data_b64": b64[i * chunk:(i + 1) * chunk]}, timeout=30, frame=uframe)
                ids.append({"id": fid, "name": str(f.get("name") or "file"), "mime": str(f.get("mime") or "application/octet-stream")})
            val, meta = await self.page(tab, "upload", {"ref": uargs.get("ref"), "selector": uargs.get("selector"),
                                                        **({"x": uargs["x"], "y": uargs["y"]} if at_point and not uargs.get("ref") and not uargs.get("selector") else {}),
                                                        "files": ids}, timeout=30, frame=uframe)
            return self.decorate(val if isinstance(val, dict) else {"value": val}, meta)
        return await self._tabcall("browser.upload", a, go)

    async def t_wait(self, a, timeout):
        tm = a.get("timeout_ms") if isinstance(a.get("timeout_ms"), (int, float)) else 10_000
        conds = [k for k in ("text", "selector", "gone", "url_contains", "network_idle") if a.get(k) not in (None, False)]
        started = self.clock()
        if not conds:
            ms = a.get("ms")
            if not isinstance(ms, (int, float)):
                raise ToolError("invalid", "pass text, selector, gone, url_contains, network_idle or ms")
            await self.sleep(max(0, min(ms, 120_000)) / 1000)
            return {"found": True, "waited_ms": int((self.clock() - started) * 1000)}
        js = _WAIT_JS.replace("ARGS", json.dumps(json.dumps({k: a[k] for k in conds})))

        async def go(tab: tuple[int, int], rec: Rec) -> dict[str, Any]:
            while True:
                val, _ = await self._run_js(tab, js, 15.0)
                if isinstance(val, dict) and isinstance(val.get("error"), dict):
                    raise ToolError(str(val["error"].get("code") or "invalid"), str(val["error"].get("message")))
                waited = int((self.clock() - started) * 1000)
                ok = bool(isinstance(val, dict) and val.get("ok"))
                if ok or waited >= tm:
                    out = {"found": ok, "waited_ms": waited}
                    if isinstance(val, dict):
                        out.update({k: val[k] for k in ("inflight", "u", "t") if k in val})
                        out["url"], out["title"] = out.pop("u", ""), strip_mark(out.pop("t", ""))
                    return out
                await self.sleep(0.25)
        return await self._tabcall("browser.wait", a, go)

    async def t_evaluate(self, a, timeout):
        expr = a.get("expression")
        if not isinstance(expr, str) or not expr.strip():
            raise ToolError("invalid", "expression is required")

        async def go(tab: tuple[int, int], rec: Rec) -> dict[str, Any]:
            val, meta = await self._run_js(tab, eval_js(expr), max(timeout - 5, 5))
            value = val.get("value") if isinstance(val, dict) else val
            s = json.dumps(value)
            out: dict[str, Any] = {"value": s[:MAX_EVAL], "truncated": True} if len(s) > MAX_EVAL else {"value": value}
            return self.decorate(out, meta)
        return await self._tabcall("browser.evaluate", a, go)

    # -- console, errors, network, dialogs (the page hooks)
    async def _hook_tool(self, name: str, kind: str, args: dict[str, Any], a: dict[str, Any], post: Callable[[Any], dict[str, Any]]) -> dict[str, Any]:
        async def go(tab: tuple[int, int], rec: Rec) -> dict[str, Any]:
            val, meta = await self.hook(tab, kind, args)
            val = _loads(val)
            if isinstance(val, dict) and isinstance(val.get("error"), dict):
                raise ToolError(str(val["error"].get("code") or "invalid"), str(val["error"].get("message")))
            out = post(val)
            return {"tab": tab_id(tab), **out}
        return await self._tabcall(name, a, go)

    HOOK_NOTE = ("Safari has no DevTools channel for scripts: Vixi records this from the moment it first used this tab (and again after "
                 "every page load); {extra}")

    async def t_console(self, a, timeout):
        args = {k: a[k] for k in ("level", "since", "limit", "contains", "pattern", "clear") if a.get(k) is not None}
        if a.get("reload") is True:
            raise ToolError("not_allowed", "Safari cannot re-run page start-up with logging on (reload=true is Chrome-only). Entries are recorded from the moment Vixi attached; "
                            "call user_browser_navigate with the tab's URL, then read the console, to see errors of a fresh load that Vixi's hook already caught after it loaded.")
        return await self._hook_tool("browser.console", "console", args, a, lambda v: {**v, "note": self.HOOK_NOTE.format(
            extra="page-load messages logged before that are not available. Pass since=last_id next time for only newer entries.")})

    async def t_errors(self, a, timeout):
        lim = a.get("limit") if isinstance(a.get("limit"), int) else 50

        def post(v):
            return {**v, "summary": f"{v.get('console_error_count', 0)} console error(s) (including uncaught exceptions) and "
                                    f"{v.get('failed_request_count', 0)} failed request(s) (HTTP 4xx/5xx or network failure)."
                                    " Recorded since Vixi attached to this tab; resources of the page load are read from the Performance API (status only where Safari reports it)."}
        return await self._hook_tool("browser.errors", "errors", {"limit": lim}, a, post)

    async def t_network(self, a, timeout):
        if a.get("request_id") is not None:
            rid = str(a["request_id"])

            def post_req(v):
                if not isinstance(v, dict) or v.get("missing"):
                    raise ToolError("no_element", f"no request {rid} (the list restarts on every page load; call user_browser_network again)")
                out = {"request": v.get("request") or {}}
                if a.get("body") is True:
                    body = (v.get("request") or {}).get("body")
                    if body is None:
                        out["body_note"] = "no body kept: only small text responses (<= 64 KB, known length) of fetch / XHR calls Vixi saw are kept"
                    else:
                        out["body"] = body
                else:
                    out["request"].pop("body", None)
                return out
            return await self._hook_tool("browser.network", "request", {"id": rid, "body": a.get("body") is True}, a, post_req)
        args = {k: a[k] for k in ("url_contains", "url_pattern", "status", "method", "type", "failed_only", "since", "limit", "clear") if a.get(k) is not None}

        def post(v):
            if a.get("clear") is True:
                return {"cleared": True}
            return {**v, "note": self.HOOK_NOTE.format(extra="requests of the page load come from the Performance API (url, type, size, timing; status only where Safari reports it). "
                                                              "Pass request_id for headers and (body=true) a small text response body.")}
        return await self._hook_tool("browser.network", "network", args, a, post)

    async def t_dialog(self, a, timeout):
        action = a.get("action") or "status"
        if action not in ("accept", "dismiss", "status"):
            raise ToolError("invalid", "action must be accept, dismiss or status")

        def post(v):
            return v
        if action == "status":
            async def go(tab: tuple[int, int], rec: Rec) -> dict[str, Any]:
                val, _ = await self.hook(tab, "dialogs", {})
                val = _loads(val)
                return {"tab": tab_id(tab), "open": False, "dialogs": val.get("dialogs", []), "policy": val.get("policy"),
                        "note": "Safari answers page dialogs at once (a dialog would freeze the page for every script), so none is ever left open. "
                                "To choose the answer, call this with accept (and text for a prompt) BEFORE the step that opens the dialog."}
            return await self._tabcall("browser.dialog", a, go)

        async def go2(tab: tuple[int, int], rec: Rec) -> dict[str, Any]:
            val, _ = await self.hook(tab, "policy", {"accept": action == "accept", "text": a.get("text"), "sticky": False})
            return {"tab": tab_id(tab), "handled": False, "armed": action, "text": a.get("text"),
                    "note": f"The NEXT page dialog on this tab will be {'accepted' if action == 'accept' else 'dismissed'}"
                            f"{' with the given text' if a.get('text') is not None else ''}. Now do the step that opens it."}
        return await self._tabcall("browser.dialog", a, go2)

    # -- tab and window management
    async def t_window(self, a, timeout):
        action = a.get("action") or "list"

        def win(w: dict[str, Any], front: str | None) -> dict[str, Any]:
            state = "minimized" if w.get("miniaturized") else "maximized" if w.get("zoomed") else "normal"
            return {"window": w["window"], "focused": w["window"] == front, "state": state, "type": "normal", "incognito": None,
                    "left": w.get("left"), "top": w.get("top"), "width": w.get("width"), "height": w.get("height"), "tabs": w.get("tabs")}
        res = await self._tab_rows(probe=False)
        if action == "list":
            return {"windows": [win(w, res.get("focused_window")) for w in res.get("windows", [])]}
        if action == "new":
            if a.get("incognito") is True:
                raise ToolError("not_allowed", "Safari cannot open a Private window from outside. Ask the user (File → New Private Window).")
            url = a.get("url")
            b = {k: a[k] for k in ("left", "top", "width", "height") if a.get(k) is not None}
            made = await self.jxa(JXA_WINDOW_NEW, {"url": url, "bounds": b if len(b) == 4 else None})
            loc = parse_tab(made["tab"])
            self.session.shift_for_new(loc)
            self.session.adopt(loc, self.session.new_token(), opened=True)  # Vixi's, even before the page can show the indicator
            if DEFAULT_GROUP not in self.session.group_windows:   # the first window Vixi makes is the "Vixi" group's window
                self.session.group_windows[DEFAULT_GROUP] = made["window"]
            try:
                await self.enter(loc, "browser.window", opened=True, focus=False)
            except ToolError:
                pass
            loaded = await self.wait_loaded(loc, min(LOAD_TIMEOUT_S, max(timeout - 5, 1))) if url else {"url": "", "title": ""}
            info = await self._tab_rows(probe=False)
            w = next((x for x in info.get("windows", []) if x["window"] == made["window"]), {"window": made["window"]})
            return {**win(w, made["window"]), "tab": made["tab"], **loaded}
        wid = a.get("window")
        if wid in (None, "") and a.get("tab") not in (None, ""):
            wid = str(parse_tab(a["tab"])[0])      # the window of this tab
        if wid in (None, ""):
            raise ToolError("invalid", "window is required: a window id (see user_browser_tabs or action=list) or a tab in it")
        wid = str(wid)
        if action == "close":
            mine = [t for t in res.get("tabs", []) if t["window"] == wid]
            if not mine:
                raise ToolError("no_tab", f"no window {wid}")
            if not all((r := self.session.at(parse_tab(t["tab"]))) is not None and r.opened for t in mine):
                raise ToolError("not_allowed", "That window holds tabs Vixi did not open, so Vixi will not close it. Close the tabs you opened (user_browser_close) or ask the user to close the window.")
            await self.jxa(JXA_WINDOW_SET, {"w": int(wid), "op": "close"})
            for t in mine:
                self.session.closed(parse_tab(t["tab"]))
            return {"closed": True}
        if action in ("focus", "state", "move", "resize"):
            payload: dict[str, Any] = {"w": int(wid)}
            if action == "focus":
                payload["op"] = "focus"
            elif action == "state":
                if a.get("state") not in ("normal", "minimized", "maximized", "fullscreen"):
                    raise ToolError("invalid", "state must be normal, minimized, maximized or fullscreen")
                payload.update(op="state", state=a["state"])
            else:
                bounds = {k: a[k] for k in ("left", "top", "width", "height") if a.get(k) is not None}
                if not bounds:
                    raise ToolError("invalid", "pass left, top, width or height")
                payload.update(op="bounds", **bounds)
            out = await self.jxa(JXA_WINDOW_SET, payload)
            return win(out, res.get("focused_window"))
        raise ToolError("invalid", "action must be list, new, close, focus, state, move or resize")

    def _tab_group(self, a: dict[str, Any], tab: tuple[int, int], action: str) -> dict[str, Any]:
        """Safari has no tab groups to script, so a group is Vixi's own label on tabs it knows (opened or driven), shown in browser.tabs.
        Nothing moves in Safari; `open {group}` / `window new` give a group a Safari window of its own."""
        locs = [tab]
        for t in a.get("tabs") or []:
            loc = parse_tab(t)
            if loc not in locs:
                locs.append(loc)
        name = str(a.get("title") or a.get("name") or "").strip()[:60] or "Group"
        recs = [(loc, self.session.at(loc)) for loc in locs]
        missing = [tab_id(loc) for loc, rec in recs if rec is None]
        if missing:
            raise ToolError("not_allowed", "Safari groups only tabs Vixi opened or is working in (the user's own tabs are never labelled). "
                                           f"Not known to Vixi: {', '.join(missing)}.")
        for _loc, rec in recs:
            rec.group = name if action == "group" else ""
        if action == "group" and a.get("color"):
            self.session.group_colors[name] = str(a["color"])
        out: dict[str, Any] = {"tab": tab_id(tab), "tabs": [tab_id(loc) for loc in locs], "group": name if action == "group" else None,
                               "emulated": True,
                               "note": "Safari has no tab groups: this is Vixi's own label, shown as group in user_browser_tabs. "
                                       "Nothing moved in Safari; open with group (or window new) puts a group's tabs in a window of their own."}
        if action == "group" and self.session.group_colors.get(name):
            out["color"] = self.session.group_colors[name]
        return out

    async def t_tab_action(self, a, timeout):
        action = a.get("action")
        tab = parse_tab(a.get("tab"))
        if action in ("group", "ungroup"):
            return self._tab_group(a, tab, action)
        if action in SAFARI_LIMITS:
            raise ToolError("not_allowed", SAFARI_LIMITS[action] + ". Ask the user to do it in Safari (Tab menu / right-click the tab).")
        if action == "duplicate":
            info = await self.info(tab)
            opened = await self.jxa(JXA_OPEN, {"url": info["url"], "active": False, "window": str(tab[0])})
            loc = parse_tab(opened["tab"])
            self.session.shift_for_new(loc)
            try:
                await self.enter(loc, "browser.tab_action", opened=True, focus=False)
            except ToolError:
                pass
            return {"tab": opened["tab"], "url": info["url"], "note": "Safari opens the same address in a new tab (history and form state are not copied)."}
        raise ToolError("invalid", "action must be pin, unpin, mute, unmute, move, duplicate, group or ungroup")

    # -- emulation: the window is resized (viewport) and the page's own view of navigator is overridden
    async def _reset_emulation(self, rec: Rec) -> None:
        if not rec.emu:
            return
        saved, rec.emu = rec.emu, {}
        if saved.get("bounds"):
            try:
                await self.jxa(JXA_WINDOW_SET, {"w": rec.loc[0], "op": "bounds", **saved["bounds"]})
            except ToolError:
                pass
        try:
            await self.dojs(rec.loc, "(function(){var h=window.__vixiHooks;if(h)h.q('emu','{\"reset\":true}');return 1;})()", timeout=6.0)
        except ToolError:
            pass

    DEVICES = {"iphone-15": (393, 852, "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"),
               "pixel-8": (412, 915, "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"),
               "ipad": (820, 1180, "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"),
               "laptop": (1366, 768, None), "desktop": (1920, 1080, None)}

    async def t_emulate(self, a, timeout):
        async def go(tab: tuple[int, int], rec: Rec) -> dict[str, Any]:
            if a.get("reset") is True:
                await self._reset_emulation(rec)
                rec.note = None
                rec.dirty = True
                return {"reset": True}
            dev = str(a.get("device") or "").lower()
            if dev and dev not in self.DEVICES:
                raise ToolError("invalid", f"unknown device {dev!r} (try {', '.join(self.DEVICES)})")
            w, h, ua = self.DEVICES.get(dev, (None, None, None))
            w = a.get("width") or w
            h = a.get("height") or h
            done: list[str] = []
            unsupported = [k for k in ("color_scheme", "timezone", "network", "dpr", "mobile") if a.get(k) not in (None, False)]
            if w and h:
                geo, _ = await self.page(tab, "info", {}, timeout=10)
                vp = (geo or {}).get("viewport") or {}
                wins = await self._tab_rows(probe=False)
                cur = next((x for x in wins.get("windows", []) if x["window"] == str(tab[0])), None)
                if cur and vp.get("width"):
                    if "bounds" not in rec.emu:
                        rec.emu["bounds"] = {k: cur[k] for k in ("left", "top", "width", "height") if cur.get(k) is not None}
                    dw = cur["width"] - vp["width"]
                    dh = cur["height"] - vp["height"]
                    await self.jxa(JXA_WINDOW_SET, {"w": tab[0], "op": "bounds", "width": int(w) + dw, "height": int(h) + dh})
                    done.append(f"{int(w)}x{int(h)} viewport (the Safari window was resized)")
            ua = a.get("user_agent") or ua
            hook_args = {k: v for k, v in (("user_agent", ua), ("locale", a.get("locale")), ("geolocation", a.get("geolocation"))) if v}
            if hook_args:
                val, _ = await self.hook(tab, "emu", hook_args)
                done += (_loads(val) or {}).get("emulating", [])
            if not done:
                raise ToolError("invalid", "nothing Safari can emulate was asked for: use device / width + height (resizes the window), user_agent, locale or geolocation (what the page's scripts see), or reset=true")
            rec.emu["on"] = True
            rec.note = {"key": "emulating", "arg": dev or ", ".join(done)}
            rec.dirty = True
            return {"emulating": done, **({"not_emulated": unsupported} if unsupported else {}),
                    "note": "Safari emulation is partial: the window is resized and navigator.userAgent / language / geolocation are overridden for the page's scripts "
                            "(not the network request headers, touch events or CSS media features). It lasts until reset=true, Stop, or Vixi lets go of the tab; a page reload keeps the window size but loses the overrides."}
        return await self._tabcall("browser.emulate", a, go)

    async def t_pdf(self, a, timeout):
        raise ToolError("not_allowed", "Safari cannot print a page to PDF for scripts without UI control. Use user_browser_screenshot (full_page) instead, or ask the user to choose File → Export as PDF.")

    async def t_downloads(self, a, timeout):
        raise ToolError("not_allowed", "Safari does not tell scripts about downloads, and Vixi does not read the user's Downloads folder. Ask the user whether the file arrived.")

    # -- screenshots
    async def screen_recording_allowed(self) -> bool:
        try:
            res = await self.jxa(JXA_SCREEN_PREFLIGHT, None, timeout=10.0)
        except ToolError:
            return True  # cannot tell (older macOS): let screencapture decide
        return bool(res.get("allowed")) if isinstance(res, dict) else True

    async def t_screenshot(self, a: dict[str, Any], timeout: float) -> dict[str, Any]:
        async def go(tab: tuple[int, int], rec: Rec) -> dict[str, Any]:
            return await self._screenshot(tab, rec, a)
        try:
            return await self._tabcall("browser.screenshot", a, go)
        except ToolError as e:
            if e.code != "not_allowed" or "JavaScript" not in e.message:
                raise
            # JavaScript from Apple Events is off: no indicator and no page measurements, but the window can still be photographed.
            return await self._screenshot(parse_tab(a.get("tab")), Rec.none(), a)

    async def _set_overlay(self, tab: tuple[int, int], op: str) -> None:
        try:
            await self.dojs(tab, "(function(){var o=window.__vixiOverlay;if(o)o.apply({op:'%s'});return 1;})()" % op, timeout=6.0)
        except ToolError:
            pass

    async def _screenshot(self, tab: tuple[int, int], rec: Rec, a: dict[str, Any]) -> dict[str, Any]:
        if not await self.screen_recording_allowed():
            raise ToolError("screen_recording_denied", SCREEN_DENIED)
        # The window first (cheap, and it refuses a background tab before any page script runs): only that window is captured.
        prep = await self.jxa(JXA_SHOT_PREP, {"w": tab[0], "i": tab[1]})
        cg = prep.get("cg") if isinstance(prep, dict) else None
        if not isinstance(cg, int) or isinstance(cg, bool) or cg <= 0:
            raise ToolError("capture_failed", "Safari did not report the window to capture")  # never fall back to the whole display
        # What to crop to: the page area of the window, then an element / clip of it (all in viewport CSS pixels).
        geo = None
        try:
            gm = _loads(await self.dojs(tab, "JSON.stringify({ow:outerWidth,oh:outerHeight,iw:innerWidth,ih:innerHeight,dpr:devicePixelRatio})", timeout=10))
            geo = gm if isinstance(gm, dict) else None
        except ToolError as e:
            if e.code == "not_allowed":
                geo = None
            else:
                raise
        rect = None
        if a.get("ref") is not None or a.get("selector"):
            sargs, sframe = self._split_frame({k: a[k] for k in ("ref", "selector") if a.get(k)})
            if sframe:
                raise ToolError("invalid", "Safari cannot screenshot an element inside an iframe; screenshot the iframe itself (its ref in the page outline) or the whole page")
            r, _ = await self.page(tab, "resolve", sargs | {"scroll": True}, timeout=10)
            if r.get("width", 0) < 1 or r.get("height", 0) < 1:
                raise ToolError("invalid", "that element has no visible size to screenshot")
            rect = {"x": r["x"] - r["width"] / 2, "y": r["y"] - r["height"] / 2, "width": r["width"], "height": r["height"]}
        elif isinstance(a.get("clip"), dict):
            c = a["clip"]
            if all(isinstance(c.get(k), (int, float)) for k in ("x", "y", "width", "height")):
                rect = {k: float(c[k]) for k in ("x", "y", "width", "height")}
        live = a.get("live") is True      # the live view's pictures keep the indicator (hiding it a few times a second would flicker)
        if not live:
            await self._set_overlay(tab, "hide")
        try:
            if not live:
                await self.sleep(0.12)
            tmp = Path(tempfile.mkdtemp(prefix="hermes-shot-"))
            try:
                if a.get("full_page") and rect is None and not live and geo and geo.get("iw") and geo.get("ih"):
                    stitched = await self._full_page(tab, cg, geo, tmp, a)
                    if stitched is not None:
                        return stitched
                png, jpg, crop = tmp / "shot.png", tmp / "shot.jpg", tmp / "crop.png"
                for attempt in (0, 1):  # a window that was only just opened may not be on screen yet
                    # `-l <window id>`: that one window's content, whatever is in front of it. Never a display capture.
                    code, out, err = await self.run(["screencapture", "-x", "-o", "-t", "png", "-l", str(cg), str(png)], 20.0)
                    if code == 0 and png.exists() and png.stat().st_size > 0:
                        break
                    await self.sleep(0.8)
                if code != 0 or not png.exists() or png.stat().st_size == 0:
                    msg = (err or out).strip()
                    if "not permitted" in msg.lower() or "permission" in msg.lower():
                        raise ToolError("screen_recording_denied", SCREEN_DENIED)
                    raise ToolError("capture_failed", "Safari's window could not be captured (it may be minimized or on another desktop)"
                                    + (f": {msg[-160:]}" if msg else ""))
                # The user may have switched tabs while the picture was taken: then it shows THEIR tab, so it is thrown away.
                if (await self.jxa(JXA_INFO, {"w": tab[0], "i": tab[1]})).get("current") is not True:
                    raise ToolError("background_tab", "That tab is behind another tab in its Safari window, and showing it would change what the user sees.")
                src = png
                if geo and geo.get("iw") and geo.get("ow"):
                    pw, ph = await self._dims(png)
                    if pw and ph:
                        sx = pw / geo["ow"]
                        sy = ph / geo["oh"]
                        left = (geo["ow"] - geo["iw"]) * sx
                        top = (geo["oh"] - geo["ih"]) * sy
                        w_px, h_px = geo["iw"] * sx, geo["ih"] * sy
                        if rect:
                            left += max(0, rect["x"]) * sx
                            top += max(0, rect["y"]) * sy
                            w_px = min(rect["width"] * sx, pw - left)
                            h_px = min(rect["height"] * sy, ph - top)
                        if w_px >= 1 and h_px >= 1:
                            code, out, err = await self.run(["sips", "-c", str(int(h_px)), str(int(w_px)), "--cropOffset", str(int(top)), str(int(left)),
                                                             str(png), "--out", str(crop)], 20.0)
                            if code == 0 and crop.exists():
                                src = crop
                data = b""
                steps = ((1600, 70), (1280, 60), (1024, 50), (800, 45))
                limit = MAX_B64
                if live:
                    mw = a.get("max_w") if isinstance(a.get("max_w"), (int, float)) and not isinstance(a.get("max_w"), bool) else 960
                    mb = a.get("max_b64") if isinstance(a.get("max_b64"), (int, float)) and not isinstance(a.get("max_b64"), bool) else 270_000
                    qq = a.get("quality") if isinstance(a.get("quality"), (int, float)) and not isinstance(a.get("quality"), bool) else 55
                    mw = int(max(160, min(mw, 2000)))
                    steps, limit = ((mw, int(min(90, max(20, qq)))), (int(mw * 0.8), 45), (int(mw * 0.6), 40), (int(mw * 0.45), 35)), min(MAX_B64, int(mb))
                # scale (pictures pixels per CSS pixel) and zoom: a clip is enlarged to about 900 px wide (at most 3x) unless scale says
                sc = a.get("scale") if isinstance(a.get("scale"), (int, float)) and not isinstance(a.get("scale"), bool) else None
                if sc is None and rect and not live:
                    sc = min(3.0, max(1.0, 900 / max(1.0, rect["width"])))
                shown_scale = None
                if sc is not None and not live:
                    css_long = max(rect["width"], rect["height"]) if rect else (max(geo["iw"], geo["ih"]) if geo and geo.get("iw") else None)
                    if css_long:
                        shown_scale = min(4.0, max(0.1, float(sc)))
                        tgt = int(max(200, min(3000, css_long * shown_scale)))
                        steps = ((tgt, 75), (int(tgt * 0.8), 65), (int(tgt * 0.6), 55), (int(tgt * 0.45), 45))
                for max_px, quality in steps:
                    code, out, err = await self.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", str(quality),
                                                     "-Z", str(max_px), str(src), "--out", str(jpg)], 20.0)
                    if code != 0 or not jpg.exists():
                        raise ToolError("browser_error", f"sips failed: {(err or out).strip()[-200:]}")
                    data = jpg.read_bytes()
                    if len(base64.b64encode(data)) <= limit:
                        break
                else:
                    raise ToolError("browser_error", "the screenshot is too large even after downscaling")
                width, height = await self._dims(jpg)
                out_d: dict[str, Any] = {"mime": "image/jpeg", "data": base64.b64encode(data).decode(), "width": width, "height": height}
                if rect:
                    out_d["clip"] = {k: round(v) for k, v in rect.items()}
                if shown_scale is not None:
                    out_d["scale"] = round(shown_scale, 2)
                if a.get("full_page"):
                    out_d["note"] = "The page fits one screen (or only an inner pane scrolls), so this is the whole visible page; an inner scrolling pane is not stitched: scroll it and take another picture."
                if live and geo and geo.get("iw") and geo.get("ih"):
                    out_d["viewport"] = {"w": int(geo["iw"]), "h": int(geo["ih"])}
                if not geo:
                    out_d["note_crop"] = "The picture is the whole Safari window (JavaScript from Apple Events is off, so the page area could not be measured)."
                return out_d
            finally:
                shutil.rmtree(tmp, ignore_errors=True)
        finally:
            if not live:
                await self._set_overlay(tab, "show")

    async def _grab_window(self, tab: tuple[int, int], cg: int, png: Path) -> None:
        """One capture of the tab's own window (`screencapture -l`), refused when the user switched tabs meanwhile."""
        for attempt in (0, 1):
            code, out, err = await self.run(["screencapture", "-x", "-o", "-t", "png", "-l", str(cg), str(png)], 20.0)
            if code == 0 and png.exists() and png.stat().st_size > 0:
                break
            await self.sleep(0.8)
        if code != 0 or not png.exists() or png.stat().st_size == 0:
            msg = (err or out).strip()
            if "not permitted" in msg.lower() or "permission" in msg.lower():
                raise ToolError("screen_recording_denied", SCREEN_DENIED)
            raise ToolError("capture_failed", "Safari's window could not be captured (it may be minimized or on another desktop)"
                            + (f": {msg[-160:]}" if msg else ""))
        if (await self.jxa(JXA_INFO, {"w": tab[0], "i": tab[1]})).get("current") is not True:
            raise ToolError("background_tab", "That tab is behind another tab in its Safari window, and showing it would change what the user sees.")

    async def _full_page(self, tab: tuple[int, int], cg: int, geo: dict[str, Any], tmp: Path, a: dict[str, Any]) -> dict[str, Any] | None:
        """Scroll the page one screen at a time, photograph the window after each step, cut the toolbar off every picture and stitch the
        slices (image_stitch.py). The scroll position is put back at the end, even when a slice fails. Returns None when the page does
        not scroll (the caller then takes the ordinary picture). Fixed headers repeat in every slice (the page, not the picture, draws them)."""
        st0 = _loads(await self.dojs(tab, FP_STATE_JS, timeout=10))
        if not isinstance(st0, dict) or not isinstance(st0.get("h"), (int, float)):
            return None
        view_h = float(geo["ih"])
        if st0["h"] <= view_h + 2:
            return None
        cap = float(FULL_PAGE_MAX_CSS)
        total = min(float(st0["h"]), cap)
        scrolls: list[float] = []
        files: list[Path] = []
        crops: list[tuple[float, float]] = []
        px: dict[str, float] = {}
        covered = 0.0
        y = 0.0
        try:
            for k in range(FULL_PAGE_MAX_SLICES):
                if covered >= total - 0.5:
                    break
                raw = await self.dojs(tab, "(function(){window.scrollTo({top:%d,left:0,behavior:'instant'});%s})()" % (
                    int(y), FP_STATE), timeout=10)
                st = _loads(raw)
                if not isinstance(st, dict) or not isinstance(st.get("y"), (int, float)):
                    break
                total = min(float(st.get("h") or total), cap)      # lazy-loaded pages grow while they are scrolled
                await self.sleep(0.25)                              # let lazy images and sticky headers settle
                png = tmp / f"s{k}.png"
                await self._grab_window(tab, cg, png)
                if not px:
                    pw, ph = await self._dims(png)
                    if not pw or not ph:
                        raise ToolError("browser_error", "could not read the size of the window capture")
                    px = {"sx": pw / geo["ow"] if geo.get("ow") else pw / geo["iw"], "sy": ph / geo["oh"] if geo.get("oh") else ph / geo["ih"],
                          "pw": pw, "ph": ph}
                off, h = image_stitch.next_crop(covered, float(st["y"]), view_h, total)
                scrolls.append(float(st["y"]))
                if h <= 0:
                    if float(st["y"]) + 1 < y:          # the page ended sooner than its height said
                        break
                    y = covered + view_h
                    continue
                left = (geo["ow"] - geo["iw"]) * px["sx"]
                top = (geo["oh"] - geo["ih"]) * px["sy"] + off * px["sy"]
                w_px, h_px = max(1, int(geo["iw"] * px["sx"])), max(1, int(round(h * px["sy"])))
                top_i = int(round(top))
                if top_i + h_px > px["ph"]:
                    h_px = int(px["ph"]) - top_i
                part = tmp / f"p{k}.bmp"
                code, out, err = await self.run(["sips", "-s", "format", "bmp", "-c", str(h_px), str(w_px), "--cropOffset", str(top_i), str(int(left)),
                                                 str(png), "--out", str(part)], 20.0)
                if code != 0 or not part.exists():
                    raise ToolError("browser_error", f"sips failed: {(err or out).strip()[-200:]}")
                png.unlink(missing_ok=True)
                files.append(part)
                crops.append((off, h))
                covered = float(st["y"]) + off + h
                y = covered
        finally:
            with contextlib.suppress(ToolError):
                await self.dojs(tab, "(function(){window.scrollTo({top:%d,left:%d,behavior:'instant'});return 1;})()" % (int(st0["y"]), int(st0["x"])), timeout=10)
        if not files:
            return None
        height_css = sum(h for _o, h in crops)
        out_d: dict[str, Any] = {"mime": "image/jpeg", "full_page": True, "page_height": round(height_css),
                                 "slice_count": len(files), "scroll_restored": True,
                                 "note": "Stitched from window captures, one screen at a time. Fixed or sticky headers repeat in every screen."}
        if covered < float(st0["h"]) - 2:
            out_d["truncated"] = True
            out_d["note"] += f" Stopped at {round(covered)} of {round(float(st0['h']))} css px (the cap is {FULL_PAGE_MAX_CSS})."
        stitched = tmp / "full.bmp"
        try:
            image_stitch.stitch_bmps(files, stitched)
        except (image_stitch.StitchError, OSError) as e:
            return await self._numbered_slices(files, tmp, out_d, str(e))
        jpg = tmp / "full.jpg"
        for width, quality in zip(FULL_PAGE_WIDTHS, FULL_PAGE_QUALITY):
            code, out, err = await self.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", str(quality), "--resampleWidth", str(width),
                                             str(stitched), "--out", str(jpg)], 40.0)
            if code != 0 or not jpg.exists():
                return await self._numbered_slices(files, tmp, out_d, f"sips: {(err or out).strip()[-120:]}")
            data = jpg.read_bytes()
            if len(base64.b64encode(data)) <= MAX_B64:
                break
        else:
            return await self._numbered_slices(files, tmp, out_d, "the stitched picture is too large")
        w, h = await self._dims(jpg)
        out_d.update(data=base64.b64encode(data).decode(), width=w, height=h)
        return out_d

    async def _numbered_slices(self, files: list[Path], tmp: Path, out_d: dict[str, Any], why: str) -> dict[str, Any]:
        """The fallback when the slices cannot be joined: the screens themselves, numbered top to bottom (small JPEGs, ~600 KB in all)."""
        slices: list[dict[str, Any]] = []
        used = 0
        for i, f in enumerate(files[:8]):
            jpg = tmp / f"n{i}.jpg"
            code, out, err = await self.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "45", "--resampleWidth", "800", str(f), "--out", str(jpg)], 20.0)
            if code != 0 or not jpg.exists():
                break
            b64 = base64.b64encode(jpg.read_bytes()).decode()
            if used + len(b64) > 600_000:
                break
            used += len(b64)
            slices.append({"index": i + 1, "data": b64, "mime": "image/jpeg"})
        if not slices:
            raise ToolError("browser_error", f"the full-page picture could not be made ({why})")
        out_d.update(slices=slices, slice_count=len(slices),
                     slices_note=f"The slices could not be joined ({why}); these are the screens from the top, numbered.")
        return out_d

    async def _dims(self, path: Path) -> tuple[int | None, int | None]:
        code, out, _ = await self.run(["sips", "-g", "pixelWidth", "-g", "pixelHeight", str(path)], 10.0)
        w = re.search(r"pixelWidth:\s*(\d+)", out or "")
        h = re.search(r"pixelHeight:\s*(\d+)", out or "")
        return (int(w.group(1)) if w else None, int(h.group(1)) if h else None)

    # ------------------------------------------------------------ diagnostics (`vixi-node browser status`)
    async def diagnose(self) -> dict[str, Any]:
        """{supported, running, automation, javascript, screen_recording, fixes[]}; never prompts for screen
        recording (preflight only). Runs a harmless `do JavaScript "1"` when Safari has a window."""
        d: dict[str, Any] = {"supported": sys.platform == "darwin", "running": None, "automation": None,
                             "javascript": None, "screen_recording": None, "fixes": []}
        if not d["supported"]:
            d["fixes"].append("Safari control needs macOS.")
            return d
        try:
            d["running"] = bool((await self.jxa(JXA_RUNNING, None, timeout=10.0)).get("running"))
        except ToolError as e:
            d["fixes"].append(e.message)
            return d
        d["screen_recording"] = await self.screen_recording_allowed()
        if not d["screen_recording"]:
            d["fixes"].append(SCREEN_HELP)
        if not d["running"]:
            d["fixes"].append(f"Safari is not running: open Safari and run `{CLI} browser status` again to check "
                              "the Automation and JavaScript settings.")
            return d
        try:
            tabs = (await self._tab_rows(probe=False))["tabs"]
            d["automation"] = True
        except ToolError as e:
            d["automation"] = False if e.code == "not_allowed" else None
            d["fixes"].append(e.message)
            return d
        if not tabs:
            d["fixes"].append(f"Safari has no open window: open one and run `{CLI} browser status` again to check "
                              "\"Allow JavaScript from Apple Events\".")
            return d
        active = next((t for t in tabs if t.get("active")), tabs[0])
        try:
            await self.dojs(parse_tab(active["tab"]), "1", timeout=10.0)
            d["javascript"] = True
        except ToolError as e:
            d["javascript"] = False if e.code == "not_allowed" else None
            d["fixes"].append(e.message)
        return d


_WAIT_JS = ("(function(){var w=window,a=JSON.parse(ARGS),o={};try{"
            "if(!w.__hermesAgent)return JSON.stringify({need:'agent'});"
            "var ck=function(x){var r=JSON.parse(w.__hermesAgent.check(JSON.stringify(x)));if(r.error)throw new Error(r.error.message);return r.found===true;};"
            "var ok=true;"
            "if(a.text!=null)ok=ok&&ck({text:a.text});"
            "if(a.selector!=null)ok=ok&&ck({selector:a.selector});"
            "if(a.gone!=null)ok=ok&&!ck({selector:a.gone});"
            "if(a.url_contains!=null)ok=ok&&location.href.indexOf(a.url_contains)>=0;"
            "if(a.network_idle){var h=w.__vixiHooks;var i=h?JSON.parse(h.q('idle')):{inflight:0,quiet_ms:99999};o.inflight=i.inflight;"
            "ok=ok&&i.inflight===0&&i.quiet_ms>600&&document.readyState==='complete';}"
            "o.ok=ok;o.u=location.href;o.t=w.__vixiOverlay?w.__vixiOverlay.strip(document.title):document.title;return JSON.stringify(o);"
            "}catch(e){return JSON.stringify({error:{code:'invalid',message:String(e&&e.message||e)}});}})()")

