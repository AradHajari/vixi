"""Runs INSIDE each browser_exec call (the browser-harness CLI process), never imported by the gateway.

browser_prims.wrap_code() sends this file's source ahead of the model's code. It is executed in the CLI's globals, where
browser-harness has already imported its helpers (cdp, js, press_key, drain_events, capture_screenshot, ...), and it:

1. keeps the model's Python state between calls (``_vx_main``). Every browser_exec call is a fresh interpreter (upstream
   pipes the code into a new ``browser-harness`` process), so a variable or helper defined in one call was a NameError in
   the next and models re-sent the same helper each call. After each call the new top-level names are saved under the
   workspace (functions, classes and imports as their source, other values pickled); the next call of the same browser
   session loads them first. Not kept: open files, sockets, generators, anything that does not pickle (named in a note).
2. replaces three weak helpers and adds two (see each docstring): fill_input (React-controlled inputs, selects with
   change events), click(selector_or_text), click_at_xy (refuses off-screen points, reports what it hit) and drag().

Stdlib only; every helper returns a small dict so the model sees what happened instead of assuming it worked.
"""
# ruff: noqa: F821 - cdp, js, press_key, drain_events come from browser-harness's globals at run time
import ast as _vx_ast
import json as _vx_json
import os as _vx_os
import pickle as _vx_pickle
import sys as _vx_sys
import time as _vx_time
import traceback as _vx_tb
import types as _vx_types

_VX_STATE_CAP = 16 * 1024 * 1024        # all pickled values of one session
_VX_VALUE_CAP = 8 * 1024 * 1024         # one value
_vx_orig_click_at_xy = globals().get("click_at_xy")


# ------------------------------------------------------------------------------------------------ persistent namespace
def _vx_state_path(key, root):
    base = root or _vx_os.environ.get("BH_AGENT_WORKSPACE") or "/tmp"
    d = _vx_os.path.join(base, ".vixi-exec")
    _vx_os.makedirs(d, exist_ok=True)
    safe = "".join(c if c.isalnum() or c in "-_" else "_" for c in (key or "default"))[:64] or "default"
    return _vx_os.path.join(d, safe + ".pkl")


def _vx_defs_of(code):
    """Top-level def/class/import statements of ``code`` (source text by name, in order)."""
    out = {}
    try:
        tree = _vx_ast.parse(code)
    except SyntaxError:
        return out
    lines = code.splitlines(keepends=True)
    for node in tree.body:
        names = []
        if isinstance(node, (_vx_ast.FunctionDef, _vx_ast.AsyncFunctionDef, _vx_ast.ClassDef)):
            names = [node.name]
        elif isinstance(node, (_vx_ast.Import, _vx_ast.ImportFrom)):
            names = [(a.asname or a.name).split(".")[0] for a in node.names if a.name != "*"]
        elif isinstance(node, _vx_ast.Assign) and isinstance(node.value, _vx_ast.Lambda):
            names = [t.id for t in node.targets if isinstance(t, _vx_ast.Name)]
        if not names:
            continue
        start = min([node.lineno] + [d.lineno for d in getattr(node, "decorator_list", [])])
        src = "".join(lines[start - 1:node.end_lineno])
        for n in names:
            out[n] = src
    return out


def _vx_load(path, g):
    try:
        with open(path, "rb") as fh:
            state = _vx_pickle.load(fh)
    except FileNotFoundError:
        return {}
    except Exception as e:  # noqa: BLE001 - a corrupt state file must not break the call
        print(f"[vixi] previous Python state not loaded ({type(e).__name__})", file=_vx_sys.stderr)
        return {}
    for name, src in state.get("defs", {}).items():
        try:
            exec(compile(src, f"<saved {name}>", "exec"), g)
        except Exception:  # noqa: BLE001 - e.g. a module that is gone; the rest still loads
            pass
    for name, blob in state.get("values", {}).items():
        try:
            g[name] = _vx_pickle.loads(blob)
        except Exception:  # noqa: BLE001
            pass
    return state


def _vx_save(path, g, base, prev, code):
    defs = dict(prev.get("defs", {}))
    defs.update({n: s for n, s in _vx_defs_of(code).items() if n in g})
    values, skipped, total = {}, [], 0
    for name, v in list(g.items()):
        if name.startswith("_") or name in base or name in defs:
            continue
        if isinstance(v, _vx_types.ModuleType):
            defs[name] = f"import {v.__name__} as {name}\n" if v.__name__ != name else f"import {name}\n"
            continue
        try:
            blob = _vx_pickle.dumps(v, protocol=4)
        except Exception:  # noqa: BLE001 - not picklable (generator, socket, lambda in a list, ...)
            skipped.append(name)
            continue
        if len(blob) > _VX_VALUE_CAP or total + len(blob) > _VX_STATE_CAP:
            skipped.append(name)
            continue
        values[name], total = blob, total + len(blob)
    tmp = path + ".tmp"
    try:
        with open(tmp, "wb") as fh:
            _vx_pickle.dump({"defs": defs, "values": values}, fh, protocol=4)
        _vx_os.replace(tmp, path)
    except Exception as e:  # noqa: BLE001
        print(f"[vixi] Python state not saved ({type(e).__name__}: {e})", file=_vx_sys.stderr)
        return
    fresh = [n for n in skipped if n in code]
    if fresh:
        print(f"[vixi] not kept for the next call (cannot be saved): {', '.join(sorted(fresh)[:8])}", file=_vx_sys.stderr)


def _vx_main(code, key="", root=""):
    """Run the model's code in these globals with the session's saved state loaded first and saved after (also after
    an exception: like a notebook cell, what ran before the error stays). The traceback shows only the model's code."""
    g = globals()
    base = set(g)
    path = None
    try:
        path = _vx_state_path(key, root)
        prev = _vx_load(path, g)
    except Exception:  # noqa: BLE001 - no state dir: run without persistence
        prev = {}
    try:
        exec(compile(code, "<browser_exec>", "exec"), g)
    except SystemExit:
        raise
    except BaseException as e:  # noqa: BLE001 - re-raised as the CLI would, minus our frame
        _vx_tb.print_exception(type(e), e, e.__traceback__.tb_next)
        if path:
            _vx_save(path, g, base, prev, code)
        _vx_sys.stdout.flush()
        _vx_sys.exit(1)
    if path:
        _vx_save(path, g, base, prev, code)


# ------------------------------------------------------------------------------------------------ page helpers
def _vx_js(body, *args):
    """Evaluate ``(function(a0, a1, ...){body})(args...)`` in the page and return its JSON value (promises awaited)."""
    params = ", ".join(f"a{i}" for i in range(len(args)))
    vals = ", ".join(_vx_json.dumps(a) for a in args)
    return js(f"(async function({params}){{{body}}})({vals})")


_VX_FIND = r"""
const want = a0, isSel = a1;
const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
  return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
let el = null;
if (isSel) { try { el = document.querySelector(want); } catch (err) { el = null; } }
if (!el) {
  const norm = t => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const w = norm(want);
  const label = e => norm(e.innerText || e.value || e.getAttribute('aria-label') || e.getAttribute('title') || e.getAttribute('alt') || '');
  const inter = 'button,a,input,select,textarea,label,summary,option,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[onclick],[tabindex]';
  const all = Array.from(document.querySelectorAll('body *')).filter(vis);
  const score = e => (e.matches(inter) ? 0 : 1);
  let hits = all.filter(e => label(e) === w);
  if (!hits.length) hits = all.filter(e => label(e).includes(w) && label(e).length <= w.length * 3 + 20);
  hits.sort((x, y) => score(x) - score(y) || (x.innerText || '').length - (y.innerText || '').length);
  el = hits[0] || null;
}
"""


def _vx_desc():
    return ("const d = e => e ? {tag: e.tagName.toLowerCase(), id: e.id || undefined, "
            "text: ((e.innerText || e.value || e.getAttribute('aria-label') || '') + '').replace(/\\s+/g, ' ').trim().slice(0, 60)} : null;")


def _vx_viewport():
    v = js("[innerWidth, innerHeight]") or [0, 0]
    return int(v[0]), int(v[1])


def _vx_check_xy(fn, x, y):
    w, h = _vx_viewport()
    if not (0 <= x < w and 0 <= y < h):
        raise ValueError(f"{fn}: ({x}, {y}) is outside the {w}x{h} viewport. Scroll it into view first "
                         f"(js(\"document.querySelector(sel).scrollIntoView({{block:'center'}})\")) or use click(selector_or_text).")


def _vx_dom_mark():
    """Start counting DOM mutations; _vx_dom_read() returns the count and the URL."""
    _vx_js("window.__vxMut = 0; if (!window.__vxObs) { window.__vxObs = new MutationObserver(m => { window.__vxMut += m.length; });"
           " window.__vxObs.observe(document.documentElement, {subtree: true, childList: true, attributes: true, characterData: true}); }"
           " return location.href;")


def _vx_dom_read(url_before, wait_s=0.35):
    _vx_time.sleep(wait_s)
    try:
        r = _vx_js("return [location.href, window.__vxMut || 0];")
    except Exception:  # noqa: BLE001 - a navigation is in progress: the page changed
        return {"url_changed": True, "dom_changed": True}
    return {"url_changed": r[0] != url_before, "dom_changed": bool(r[1]), "url": r[0]}


def click_at_xy(x, y, button="left", clicks=1):
    """Click viewport coordinates (from a screenshot). Refuses points outside the viewport, and returns what was hit
    there ({tag, text}) and whether the URL or the DOM changed."""
    _vx_check_xy("click_at_xy", x, y)
    hit = _vx_js(_vx_desc() + "return d(document.elementFromPoint(a0, a1));", x, y)
    url = _vx_js("return location.href;")
    try:
        _vx_dom_mark()
    except Exception:  # noqa: BLE001
        pass
    cdp("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y)
    cdp("Input.dispatchMouseEvent", type="mousePressed", x=x, y=y, button=button, buttons=1, clickCount=clicks)
    cdp("Input.dispatchMouseEvent", type="mouseReleased", x=x, y=y, button=button, buttons=0, clickCount=clicks)
    return {"ok": True, "hit": hit, **_vx_dom_read(url)}


def click(target, timeout=0.0):
    """Click an element by CSS selector or by its visible text / aria-label. Scrolls it into view, clicks its centre
    with a real mouse event when nothing covers it, otherwise calls element.click(). Returns {ok, method, hit, x, y,
    url_changed, dom_changed}; raises when nothing matches."""
    deadline = _vx_time.time() + max(0.0, float(timeout))
    is_sel = True   # a CSS selector first; text when it is not one or matches nothing
    body = _VX_FIND + _vx_desc() + r"""
if (!el) return {found: false};
el.scrollIntoView({block: 'center', inline: 'center'});
await new Promise(r => setTimeout(r, 30));   // not rAF: a background tab never paints
const r = el.getBoundingClientRect();
const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
const inView = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
const top = inView ? document.elementFromPoint(x, y) : null;
const clear = !!top && (top === el || el.contains(top));
window.__vxTarget = el;
return {found: true, x, y, clear, el: d(el), top: d(top)};
"""
    while True:
        info = _vx_js(body, target, is_sel)
        if info.get("found") or _vx_time.time() >= deadline:
            break
        _vx_time.sleep(0.25)
    if not info.get("found"):
        raise RuntimeError(f"click: no visible element matches {target!r} (as a CSS selector or its text)")
    url = _vx_js("return location.href;")
    try:
        _vx_dom_mark()
    except Exception:  # noqa: BLE001
        pass
    x, y = info["x"], info["y"]
    if info.get("clear"):
        cdp("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y)
        cdp("Input.dispatchMouseEvent", type="mousePressed", x=x, y=y, button="left", buttons=1, clickCount=1)
        cdp("Input.dispatchMouseEvent", type="mouseReleased", x=x, y=y, button="left", buttons=0, clickCount=1)
        method = "mouse"
    else:
        _vx_js("const e = window.__vxTarget; window.__vxTarget = null; if (e) e.click(); return true;")
        method = "element.click (covered by %s)" % ((info.get("top") or {}).get("tag") or "nothing / off screen")
    return {"ok": True, "method": method, "hit": info.get("el"), "x": x, "y": y, **_vx_dom_read(url)}


_VX_FILL = r"""
const el = document.querySelector(a0), text = a1;
if (!el) return {found: false};
el.scrollIntoView({block: 'center'});
el.focus();
const tag = el.tagName;
if (tag === 'SELECT') {
  const norm = t => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const opts = Array.from(el.options);
  let i = opts.findIndex(o => o.value === text);
  if (i < 0) i = opts.findIndex(o => norm(o.text) === norm(text));
  if (i < 0) i = opts.findIndex(o => norm(o.text).includes(norm(text)));
  if (i < 0) return {found: true, select: true, ok: false, options: opts.slice(0, 30).map(o => o.text.trim())};
  return {found: true, select: true, index: i, current: el.selectedIndex};
}
const react = Object.keys(el).some(k => k.startsWith('__reactProps') || k.startsWith('__reactFiber'));
if (el.isContentEditable) return {found: true, editable: true, react};
const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
const desc = Object.getOwnPropertyDescriptor(proto, 'value');
if (desc && desc.set) desc.set.call(el, text); else el.value = text;
el.dispatchEvent(new Event('input', {bubbles: true}));
el.dispatchEvent(new Event('change', {bubbles: true}));
await new Promise(r => setTimeout(r, 60));
return {found: true, value: el.value, react};
"""


def fill_input(selector, text, clear_first=True, timeout=0.0):
    """Set an input / textarea / contenteditable / <select> so the page's framework sees it (React controlled inputs
    included): native value setter + input and change events, then Input.insertText if the value did not stick; for a
    <select>, the option by value or label, keyboard-selected so onchange (server postbacks) fires once. Returns {ok,
    value_after, react_synced, method}; raises when the selector matches nothing."""
    text = "" if text is None else str(text)
    deadline = _vx_time.time() + max(0.0, float(timeout))
    while True:
        r = _vx_js(_VX_FILL, selector, text)
        if r.get("found") or _vx_time.time() >= deadline:
            break
        _vx_time.sleep(0.25)
    if not r.get("found"):
        raise RuntimeError(f"fill_input: element not found: {selector!r}")
    if r.get("select"):
        return _vx_select(selector, r)
    method = "value-setter"
    if r.get("editable") or r.get("value") != text:
        # Masked or custom inputs: type it like a user (select all, then insert the text).
        _vx_js("const e = document.querySelector(a0); e.focus(); if (e.select) e.select(); else document.execCommand('selectAll');"
               " return true;", selector)
        if clear_first:
            press_key("Backspace")
        cdp("Input.insertText", text=text)
        method = "insertText"
    after = _vx_js("const e = document.querySelector(a0); if (!e) return null;"
                   " e.dispatchEvent(new Event('change', {bubbles: true})); await new Promise(r => setTimeout(r, 60));"
                   " return e.isContentEditable ? e.innerText : e.value;", selector)
    ok = after == text or (r.get("editable") and text in (after or ""))
    react = r.get("react")
    out = {"ok": bool(ok), "value_after": after, "react_synced": (bool(ok) if react else None), "method": method}
    if not ok:
        out["note"] = "the field shows a different value (it may format, mask or reject the input): check it"
    return out


def _vx_select(selector, r):
    if not r.get("ok", True):
        return {"ok": False, "value_after": None, "react_synced": None, "method": "select",
                "note": "no option matches", "options": r.get("options")}
    want, cur = int(r["index"]), int(r["current"])
    url = _vx_js("return location.href;")
    try:
        _vx_dom_mark()
    except Exception:  # noqa: BLE001
        pass
    # Keyboard on the focused, closed <select>: each arrow press selects the next option and fires change, the way a
    # user does it. Home/End first jumps to an end so a single change usually lands; then step to the option.
    if want != cur:
        _vx_js("const e = document.querySelector(a0); e.focus(); return true;", selector)
        steps = want - cur
        key = "ArrowDown" if steps > 0 else "ArrowUp"
        for _ in range(abs(steps)):
            press_key(key)
        got = _vx_js("const e = document.querySelector(a0); return e ? e.selectedIndex : -1;", selector)
        if got != want:   # keyboard did not move it (custom-styled or disabled keys): set it and fire change once
            _vx_js("const e = document.querySelector(a0); const d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');"
                   " d.set.call(e, a1); e.dispatchEvent(new Event('input', {bubbles: true}));"
                   " e.dispatchEvent(new Event('change', {bubbles: true})); return true;", selector, want)
    after = _vx_js("const e = document.querySelector(a0); if (!e) return null; const o = e.options[e.selectedIndex];"
                   " return o ? o.text.trim() : null;", selector)
    res = {"ok": True, "value_after": after, "react_synced": None, "method": "select"}
    res.update({k: v for k, v in _vx_dom_read(url, 0.5).items() if k in ("url_changed", "dom_changed")})
    return res


def _vx_shot_small():
    try:
        r = cdp("Page.captureScreenshot", format="jpeg", quality=30)
        return r.get("data")
    except Exception:  # noqa: BLE001
        return None


def _vx_diff_ratio(a, b):
    """Share of pixels (on a 64x48 grid) that differ between two jpeg screenshots, measured in the page; None if the
    page cannot decode them (CSP), then 0/1 from the bytes."""
    if not a or not b:
        return None
    if a == b:
        return 0.0
    try:
        v = _vx_js(r"""
const load = s => new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = 'data:image/jpeg;base64,' + s; });
const [x, y] = await Promise.all([load(a0), load(a1)]);
const W = 64, H = 48, c = document.createElement('canvas'); c.width = W; c.height = H;
const g = c.getContext('2d');
g.drawImage(x, 0, 0, W, H); const p = g.getImageData(0, 0, W, H).data;
g.drawImage(y, 0, 0, W, H); const q = g.getImageData(0, 0, W, H).data;
let n = 0; for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i]-q[i]) + Math.abs(p[i+1]-q[i+1]) + Math.abs(p[i+2]-q[i+2]) > 24) n++;
return n / (W * H);""", a, b)
        return round(float(v), 4)
    except Exception:  # noqa: BLE001
        return 1.0


def drag(x1, y1, x2, y2, steps=20, hold_ms=150):
    """Press at (x1, y1), hold, move in ``steps`` small moves, release at (x2, y2) (sliders, canvases, sortable lists,
    HTML5 draggable elements). Returns {ok, start_hit, end_hit, changed_ratio}: changed_ratio is the share of the
    screen that changed; 0 means nothing moved."""
    _vx_check_xy("drag", x1, y1)
    _vx_check_xy("drag", x2, y2)
    pick = _vx_desc() + ("const e = document.elementFromPoint(a0, a1); let n = e, dr = false;"
                         " while (n && n !== document.body) { if (n.draggable === true || n.getAttribute && n.getAttribute('draggable') === 'true') { dr = true; break; } n = n.parentElement; }"
                         " return {hit: d(e), canvas: !!e && e.tagName === 'CANVAS', draggable: dr};")
    start = _vx_js(pick, x1, y1)
    before = _vx_shot_small()
    steps = max(1, int(steps))
    native = bool(start and start.get("draggable"))
    intercepted = None
    if native:
        try:
            cdp("Input.setInterceptDrags", enabled=True)
        except Exception:  # noqa: BLE001
            native = False
    cdp("Input.dispatchMouseEvent", type="mouseMoved", x=x1, y=y1)
    cdp("Input.dispatchMouseEvent", type="mousePressed", x=x1, y=y1, button="left", buttons=1, clickCount=1)
    _vx_time.sleep(max(0, hold_ms) / 1000.0)
    for i in range(1, steps + 1):
        x = x1 + (x2 - x1) * i / steps
        y = y1 + (y2 - y1) * i / steps
        cdp("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y, button="left", buttons=1)
        if native and intercepted is None:
            try:
                for ev in drain_events():
                    if ev.get("method") == "Input.dragIntercepted":
                        intercepted = ev.get("params", {}).get("data")
            except Exception:  # noqa: BLE001
                pass
        _vx_time.sleep(0.016)
    if intercepted is not None:
        for t in ("dragEnter", "dragOver", "drop"):
            cdp("Input.dispatchDragEvent", type=t, x=x2, y=y2, data=intercepted)
    cdp("Input.dispatchMouseEvent", type="mouseReleased", x=x2, y=y2, button="left", buttons=0, clickCount=1)
    if native:
        try:
            cdp("Input.setInterceptDrags", enabled=False)
        except Exception:  # noqa: BLE001
            pass
    _vx_time.sleep(0.2)
    after = _vx_shot_small()
    end = _vx_js(_vx_desc() + "return d(document.elementFromPoint(a0, a1));", x2, y2)
    ratio = _vx_diff_ratio(before, after)
    out = {"ok": True, "start_hit": (start or {}).get("hit"), "end_hit": end, "changed_ratio": ratio,
           "method": "html5-drag" if intercepted is not None else "mouse"}
    if ratio == 0.0:
        out["ok"] = False
        out["note"] = "nothing on screen changed: the press may have missed the handle; check the start point"
    return out
