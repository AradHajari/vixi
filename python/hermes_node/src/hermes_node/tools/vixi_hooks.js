/*
 * Vixi page hooks for SAFARI (docs/BROWSER.md "Safari"). PLAIN JS, no imports. Injected with AppleScript `do JavaScript`
 * (page main world) once per document by python/hermes_node/src/hermes_node/tools/safari.py, together with the indicator
 * (vixi_overlay.js) and the shared page agent (page_agent.js, byte-identical to the Chrome extension's agent).
 *
 * Chrome reads console / network / dialogs through the DevTools protocol. Safari has no such channel for AppleScript, so
 * this script records them from INSIDE the page, from the moment it is installed (Vixi installs it the first time it
 * touches a tab, and again after every navigation):
 *   - console.log/info/warn/error/debug, uncaught errors, unhandled rejections, failed resource loads;
 *   - fetch and XMLHttpRequest (method, url, status, timing, size, redacted headers, small text bodies);
 *   - what the browser's Performance API already knows about the page load (scripts, styles, images, the document), so
 *     requests made BEFORE the install still show up (status only where Safari reports it);
 *   - alert / confirm / prompt: a Safari dialog would freeze the page and every AppleScript call, so they are answered at
 *     once (default: dismiss; `dialog accept` sets the answer for the NEXT dialog) and logged.
 *   - a small emulation layer (userAgent, language, geolocation) for user_browser_emulate.
 *
 *   window.__vixiHooks.q(kind, argsJSON) -> JSON string, kind: console | network | request | dialogs | idle | emu | policy
 *
 * Installing is idempotent. Failures never throw into the page.
 */
(function () {
  "use strict";
  var V = 2;
  var w = window;
  if (w.__vixiHooks && w.__vixiHooks.v === V) return "present";

  var MAX_CON = 500;
  var MAX_NET = 400;
  var MAX_TEXT = 2000;
  var MAX_BODY = 64 * 1024;
  var SECRET_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token|x-xsrf-token|x-amz-security-token|x-goog-api-key)$/i;
  var SECRET_PARAM = /^(access_token|id_token|refresh_token|token|api[-_]?key|key|secret|client_secret|password|passwd|pwd|code|auth|authorization|sig|signature|session|sessionid|sid|jwt|otp)$/i;
  var SECRET_JSON = /("(?:[A-Za-z_]*(?:token|secret|password|passwd|authorization|api[-_]?key|session|jwt)[A-Za-z_]*)"\s*:\s*)"[^"]{4,}"/gi;
  var TEXT_MIME = /^(text\/|application\/(json|xml|javascript|x-javascript|ld\+json|graphql|x-www-form-urlencoded)|image\/svg)|\+json|\+xml/i;

  var H = {
    v: V,
    started: Date.now(),
    con: [], net: [], dialogs: [],
    cseq: 0, nseq: 0, dseq: 0, taken: 0,
    inflight: 0, lastNet: Date.now(),
    policy: { accept: false, text: null, sticky: false },
    emu: {},
  };
  var keep = w.__vixiHooks && w.__vixiHooks.keep;
  if (keep) { H.con = keep.con || []; H.net = keep.net || []; H.cseq = keep.cseq || 0; H.nseq = keep.nseq || 0; }

  function clip(s, n) {
    s = String(s);
    return s.length > n ? s.slice(0, n) + "…" : s;
  }

  function redactUrl(raw) {
    try {
      var u = new URL(raw, location.href);
      var changed = false;
      var keys = [];
      u.searchParams.forEach(function (_v, k) { keys.push(k); });
      keys.forEach(function (k) {
        if (SECRET_PARAM.test(k)) { u.searchParams.set(k, "[redacted]"); changed = true; }
      });
      if (u.password) { u.password = ""; changed = true; }
      return changed ? u.toString().replace(/%5Bredacted%5D/gi, "[redacted]") : u.toString();
    } catch (e) {
      return clip(raw, 500);
    }
  }

  function redactHeaders(h) {
    var out = {};
    if (!h) return out;
    var put = function (k, v) { out[k] = SECRET_HEADER.test(k) ? "[redacted]" : clip(v, 500); };
    try {
      if (typeof h.forEach === "function") h.forEach(function (v, k) { put(k, v); });
      else if (Array.isArray(h)) h.forEach(function (p) { put(p[0], p[1]); });
      else Object.keys(h).forEach(function (k) { put(k, h[k]); });
    } catch (e) { /* ignore */ }
    return out;
  }

  var seen = [];
  function fmt(a) {
    try {
      if (typeof a === "string") return a;
      if (a === null || a === undefined || typeof a === "number" || typeof a === "boolean") return String(a);
      if (typeof a === "function") return clip(String(a), 200);
      if (typeof Error !== "undefined" && a instanceof Error) return a.stack ? clip(a.stack, 800) : a.name + ": " + a.message;
      if (a && a.nodeType === 1) return "<" + a.tagName.toLowerCase() + (a.id ? "#" + a.id : "") + ">";
      seen = [];
      var s = JSON.stringify(a, function (_k, v) {
        if (typeof v === "object" && v !== null) {
          if (seen.indexOf(v) >= 0) return "[Circular]";
          seen.push(v);
        }
        return typeof v === "function" ? "[Function]" : v;
      });
      seen = [];
      return s === undefined ? String(a) : s;
    } catch (e) {
      return "[unprintable]";
    }
  }

  function pushCon(level, text, extra) {
    var e = { id: ++H.cseq, at: Date.now(), level: level, text: clip(text, MAX_TEXT) };
    if (extra) for (var k in extra) e[k] = extra[k];
    H.con.push(e);
    if (H.con.length > MAX_CON) H.con.shift();
  }

  // ------------------------------------------------------------------ console
  ["log", "info", "warn", "error", "debug"].forEach(function (lvl) {
    var orig = w.console && w.console[lvl];
    if (typeof orig !== "function") return;
    w.console[lvl] = function () {
      try {
        pushCon(lvl, Array.prototype.map.call(arguments, fmt).join(" "));
      } catch (e) { /* never break the page */ }
      return orig.apply(this, arguments);
    };
  });
  var origAssert = w.console && w.console.assert;
  if (typeof origAssert === "function") {
    w.console.assert = function (cond) {
      try {
        if (!cond) pushCon("error", "Assertion failed: " + Array.prototype.slice.call(arguments, 1).map(fmt).join(" "));
      } catch (e) { /* ignore */ }
      return origAssert.apply(this, arguments);
    };
  }

  w.addEventListener("error", function (ev) {
    try {
      var t = ev.target;
      if (t && t !== w && t.nodeType === 1) {
        var src = t.currentSrc || t.src || t.href || "";
        pushCon("error", "Failed to load resource: " + redactUrl(src), { source: "network", url: redactUrl(src) });
        return;
      }
      pushCon("exception", "Uncaught " + (ev.error && ev.error.name ? ev.error.name + ": " : "") + (ev.message || "error"),
        { url: ev.filename ? redactUrl(ev.filename) : undefined, line: ev.lineno || undefined, column: ev.colno || undefined,
          stack: ev.error && ev.error.stack ? clip(ev.error.stack, 800) : undefined });
    } catch (e) { /* ignore */ }
  }, true);
  w.addEventListener("unhandledrejection", function (ev) {
    try {
      pushCon("exception", "Uncaught (in promise) " + fmt(ev.reason));
    } catch (e) { /* ignore */ }
  }, true);
  w.addEventListener("securitypolicyviolation", function (ev) {
    try {
      pushCon("violation", "Refused by Content-Security-Policy (" + ev.violatedDirective + "): " + redactUrl(ev.blockedURI || ""));
    } catch (e) { /* ignore */ }
  }, true);

  // ------------------------------------------------------------------ network
  function startReq(method, url, type) {
    var rec = {
      id: "r" + (H.nseq + 1), seq: ++H.nseq, at: Date.now(), method: String(method || "GET").toUpperCase(), url: redactUrl(url), type: type,
      finished: false, startedMs: Date.now(),
    };
    H.net.push(rec);
    if (H.net.length > MAX_NET) H.net.shift();
    H.inflight++;
    H.lastNet = Date.now();
    return rec;
  }
  function endReq(rec) {
    if (rec.finished) return;
    rec.finished = true;
    rec.durationMs = Date.now() - rec.startedMs;
    H.inflight = Math.max(0, H.inflight - 1);
    H.lastNet = Date.now();
  }
  function bodyOf(text) {
    return clip(text.replace(SECRET_JSON, '$1"[redacted]"'), MAX_BODY);
  }

  var origFetch = w.fetch;
  if (typeof origFetch === "function") {
    w.fetch = function (input, init) {
      var rec = null;
      try {
        var isReq = typeof Request !== "undefined" && input instanceof Request;
        var method = (init && init.method) || (isReq ? input.method : "GET");
        var url = isReq ? input.url : String(input);
        rec = startReq(method, url, "fetch");
        rec.requestHeaders = redactHeaders((init && init.headers) || (isReq ? input.headers : null));
        if (init && typeof init.body === "string") rec.postData = bodyOf(init.body).slice(0, 2000);
      } catch (e) { rec = null; }
      var p = origFetch.apply(this, arguments);
      if (!rec) return p;
      p.then(function (res) {
        try {
          rec.status = res.status;
          rec.statusText = res.statusText;
          rec.mime = (res.headers.get("content-type") || "").split(";")[0];
          rec.responseHeaders = redactHeaders(res.headers);
          var len = Number(res.headers.get("content-length"));
          if (len) rec.size = len;
          // A small text body is kept for user_browser_network request_id + body; never tee a stream of unknown length.
          if (res.ok !== undefined && TEXT_MIME.test(rec.mime) && len > 0 && len <= MAX_BODY) {
            res.clone().text().then(function (t) { rec.body = bodyOf(t); endReq(rec); }, function () { endReq(rec); });
          } else endReq(rec);
        } catch (e) { endReq(rec); }
      }, function (err) {
        rec.failed = String((err && err.message) || err);
        pushCon("error", "Fetch failed: " + rec.method + " " + rec.url + " (" + rec.failed + ")", { source: "network", url: rec.url });
        endReq(rec);
      });
      return p;
    };
  }

  var XP = w.XMLHttpRequest && w.XMLHttpRequest.prototype;
  if (XP) {
    var xOpen = XP.open;
    var xSend = XP.send;
    var xSet = XP.setRequestHeader;
    XP.open = function (method, url) {
      try { this.__vx = { method: method, url: String(url), headers: {} }; } catch (e) { /* ignore */ }
      return xOpen.apply(this, arguments);
    };
    XP.setRequestHeader = function (k, v) {
      try { if (this.__vx) this.__vx.headers[k] = v; } catch (e) { /* ignore */ }
      return xSet.apply(this, arguments);
    };
    XP.send = function (body) {
      var x = this;
      try {
        if (x.__vx) {
          var rec = startReq(x.__vx.method, x.__vx.url, "xhr");
          rec.requestHeaders = redactHeaders(x.__vx.headers);
          if (typeof body === "string") rec.postData = bodyOf(body).slice(0, 2000);
          x.addEventListener("loadend", function () {
            try {
              rec.status = x.status || undefined;
              rec.statusText = x.statusText || undefined;
              rec.mime = (x.getResponseHeader("content-type") || "").split(";")[0];
              var hs = {};
              (x.getAllResponseHeaders() || "").split(/\r?\n/).forEach(function (l) {
                var i = l.indexOf(":");
                if (i > 0) hs[l.slice(0, i).trim()] = l.slice(i + 1).trim();
              });
              rec.responseHeaders = redactHeaders(hs);
              if (!x.status) rec.failed = "network error";
              if ((x.responseType === "" || x.responseType === "text") && typeof x.responseText === "string") {
                rec.size = x.responseText.length;
                if (TEXT_MIME.test(rec.mime) && x.responseText.length <= MAX_BODY) rec.body = bodyOf(x.responseText);
              }
              if (rec.failed) pushCon("error", "XHR failed: " + rec.method + " " + rec.url, { source: "network", url: rec.url });
            } catch (e) { /* ignore */ }
            endReq(rec);
          });
        }
      } catch (e) { /* ignore */ }
      return xSend.apply(this, arguments);
    };
  }

  // HTTP errors of hooked requests read like Chrome's "Failed to load resource: the server responded with a status of 404".
  function perfRows() {
    var rows = [];
    try {
      var origin = performance.timeOrigin || 0;
      var nav = performance.getEntriesByType("navigation")[0];
      if (nav) {
        rows.push({ id: "p0", seq: -1, at: Math.round(origin), method: "GET", url: redactUrl(nav.name || location.href), type: "document", status: nav.responseStatus || null,
          mime: "text/html", size: nav.transferSize || nav.encodedBodySize || undefined, durationMs: Math.round(nav.duration), finished: true, source: "performance" });
      }
      var res = performance.getEntriesByType("resource");
      for (var i = 0; i < res.length; i++) {
        var e = res[i];
        var it = e.initiatorType || "other";
        // fetch / XHR started after the install are recorded exactly by the wrappers above.
        if ((it === "fetch" || it === "xmlhttprequest") && origin + e.startTime >= H.started - 50) continue;
        rows.push({ id: "p" + (i + 1), seq: -1, at: Math.round(origin + e.startTime), method: "GET", url: redactUrl(e.name), type: it === "xmlhttprequest" ? "xhr" : it,
          status: e.responseStatus || null, size: e.transferSize || e.encodedBodySize || undefined, durationMs: Math.round(e.duration), finished: true, source: "performance" });
      }
    } catch (e) { /* ignore */ }
    return rows;
  }

  function netView(r) {
    var o = {
      id: r.id, method: r.method, url: r.url.length > 300 ? r.url.slice(0, 300) + "…" : r.url, status: r.status == null ? null : r.status, type: r.type,
      mime: r.mime, size: r.size, duration_ms: r.durationMs, failed: r.failed || undefined, pending: r.finished ? undefined : true,
    };
    if (r.source) o.source = r.source;
    return o;
  }

  function netQuery(a) {
    var rows = perfRows().concat(H.net);
    var want = [];
    var uc = a.url_contains ? String(a.url_contains).toLowerCase() : "";
    var up = null;
    try { up = a.url_pattern ? new RegExp(String(a.url_pattern), "i") : null; } catch (e) { up = null; }
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (a.since != null && r.seq >= 0 && r.seq <= Number(a.since)) continue;
      if (a.since != null && r.seq < 0) continue;
      if (uc && r.url.toLowerCase().indexOf(uc) < 0) continue;
      if (up && !up.test(r.url)) continue;
      if (a.method && r.method !== String(a.method).toUpperCase()) continue;
      if (a.type && String(r.type).toLowerCase() !== String(a.type).toLowerCase()) continue;
      if (a.failed_only && !(r.failed || (r.status || 0) >= 400)) continue;
      if (a.status) {
        var s = String(r.status == null ? "" : r.status);
        var wnt = String(a.status).toLowerCase();
        if (/^\dxx$/.test(wnt) ? s.charAt(0) !== wnt.charAt(0) : s !== wnt) continue;
      }
      want.push(r);
    }
    want.sort(function (x, y) { return x.at - y.at; });
    var limit = Math.max(1, Math.min(Number(a.limit) || 50, 300));
    var shown = want.slice(-limit);
    var lastSeq = H.nseq;
    return { requests: shown.map(netView), total: want.length, last_seq: lastSeq, truncated: want.length > shown.length, inflight: H.inflight };
  }

  function conQuery(a) {
    var levels = a.level && a.level !== "all" ? String(a.level).split(",").map(function (s) { return s.trim(); }) : null;
    var contains = a.contains ? String(a.contains).toLowerCase() : "";
    var pat = null;
    try { pat = a.pattern ? new RegExp(String(a.pattern), "i") : null; } catch (e) { pat = null; }
    var all = H.con.filter(function (e) {
      if (a.since != null && e.id <= Number(a.since)) return false;
      if (contains && e.text.toLowerCase().indexOf(contains) < 0) return false;
      if (pat && !pat.test(e.text)) return false;
      if (!levels) return true;
      if (levels.indexOf("error") >= 0) return e.level === "error" || e.level === "exception" || e.level === "violation" || levels.indexOf(e.level) >= 0;
      return levels.indexOf(e.level) >= 0;
    });
    var limit = Math.max(1, Math.min(Number(a.limit) || 100, 500));
    var entries = all.slice(-limit);
    return { entries: entries, total: all.length, last_id: H.cseq, truncated: all.length > entries.length };
  }

  // ------------------------------------------------------------------ dialogs
  function answer(kind, message, def) {
    var p = H.policy;
    var accept = !!p.accept;
    var text = p.text;
    if (!p.sticky) H.policy = { accept: false, text: null, sticky: false };
    var d = { id: ++H.dseq, at: Date.now(), type: kind, message: clip(message == null ? "" : message, 500), default_prompt: def == null ? undefined : String(def),
      answered: kind === "alert" ? "ok" : accept ? "accepted" : "dismissed" };
    if (kind === "prompt" && accept) d.text = text != null ? String(text) : def == null ? "" : String(def);
    H.dialogs.push(d);
    if (H.dialogs.length > 50) H.dialogs.shift();
    pushCon("info", "[dialog] " + kind + ": " + d.message + " -> " + d.answered, { source: "dialog" });
    return d;
  }
  try {
    w.alert = function (m) { answer("alert", m); };
    w.confirm = function (m) { return answer("confirm", m).answered === "accepted"; };
    w.prompt = function (m, def) {
      var d = answer("prompt", m, def);
      return d.answered === "accepted" ? d.text : null;
    };
  } catch (e) { /* frozen window: leave the page's own dialogs */ }

  // ------------------------------------------------------------------ emulation (JS-visible only)
  var realGeo = null;
  function defineNav(prop, getter) {
    try {
      Object.defineProperty(Navigator.prototype, prop, { get: getter, configurable: true });
    } catch (e) {
      try { Object.defineProperty(navigator, prop, { get: getter, configurable: true }); } catch (e2) { /* ignore */ }
    }
  }
  var navDesc = {};
  ["userAgent", "language", "languages", "geolocation"].forEach(function (p) {
    try { navDesc[p] = Object.getOwnPropertyDescriptor(Navigator.prototype, p); } catch (e) { /* ignore */ }
  });
  function emuApply(o) {
    var done = [];
    if (o.reset) {
      ["userAgent", "language", "languages", "geolocation"].forEach(function (p) {
        try { if (navDesc[p]) Object.defineProperty(Navigator.prototype, p, navDesc[p]); } catch (e) { /* ignore */ }
      });
      H.emu = {};
      return { reset: true };
    }
    if (o.user_agent) {
      H.emu.userAgent = String(o.user_agent);
      defineNav("userAgent", function () { return H.emu.userAgent; });
      done.push("user agent (as the page sees it)");
    }
    if (o.locale) {
      H.emu.language = String(o.locale);
      defineNav("language", function () { return H.emu.language; });
      defineNav("languages", function () { return [H.emu.language]; });
      done.push("language " + H.emu.language + " (navigator.language only)");
    }
    if (o.geolocation && typeof o.geolocation.latitude === "number" && typeof o.geolocation.longitude === "number") {
      H.emu.geo = { latitude: o.geolocation.latitude, longitude: o.geolocation.longitude };
      var pos = function () {
        return { coords: { latitude: H.emu.geo.latitude, longitude: H.emu.geo.longitude, accuracy: 50, altitude: null, altitudeAccuracy: null, heading: null, speed: null }, timestamp: Date.now() };
      };
      var fake = {
        getCurrentPosition: function (ok) { setTimeout(function () { ok(pos()); }, 0); },
        watchPosition: function (ok) { setTimeout(function () { ok(pos()); }, 0); return 1; },
        clearWatch: function () { /* nothing to stop */ },
      };
      defineNav("geolocation", function () { return fake; });
      done.push("location");
    }
    return { emulating: done };
  }

  H.q = function (kind, raw) {
    var a = {};
    try { a = typeof raw === "string" && raw ? JSON.parse(raw) : raw || {}; } catch (e) { a = {}; }
    var out;
    try {
      switch (kind) {
        case "console": out = conQuery(a); if (a.clear) H.con = []; break;
        case "network": out = netQuery(a); if (a.clear) { H.net = []; } break;
        case "request": {
          var r = null;
          for (var i = 0; i < H.net.length; i++) if (H.net[i].id === a.id) r = H.net[i];
          if (!r) { var pr = perfRows(); for (var j = 0; j < pr.length; j++) if (pr[j].id === a.id) r = pr[j]; }
          out = r ? { request: Object.assign({}, r, { startedMs: undefined, body: a.body ? r.body : undefined }), has_body: r.body != null } : { missing: true };
          break;
        }
        case "dialogs": {
          out = { dialogs: H.dialogs.slice(-20), policy: H.policy };
          if (a.take) { out.fresh = H.dialogs.filter(function (d) { return d.id > H.taken; }); H.taken = H.dseq; }
          break;
        }
        case "policy": H.policy = { accept: !!a.accept, text: a.text == null ? null : String(a.text), sticky: !!a.sticky }; out = { policy: H.policy }; break;
        case "idle": out = { inflight: H.inflight, quiet_ms: Date.now() - H.lastNet, ready: document.readyState }; break;
        case "errors": {
          var c = conQuery({ level: "error", limit: Number(a.limit) || 50 });
          var n = netQuery({ failed_only: true, limit: Number(a.limit) || 50 });
          out = { console_errors: c.entries, console_error_count: c.total, failed_requests: n.requests, failed_request_count: n.total };
          break;
        }
        case "emu": out = emuApply(a); break;
        case "info": out = { v: V, started: H.started, console: H.con.length, requests: H.net.length, last_id: H.cseq, last_seq: H.nseq }; break;
        default: out = { error: { code: "invalid", message: "unknown hook query " + kind } };
      }
    } catch (e) {
      out = { error: { code: "page_error", message: String((e && e.message) || e) } };
    }
    return JSON.stringify(out);
  };
  // Hand the dialogs answered since the last call to the caller.
  H.takeDialogs = function () {
    var fresh = H.dialogs.filter(function (d) { return d.id > H.taken; });
    H.taken = H.dseq;
    return fresh;
  };

  // ---- same-origin iframes. `do JavaScript` only runs in the top frame, so the page agent is ALSO run inside every frame
  // this page can reach (same origin; cross-origin and sandboxed frames are not readable from Safari and stay "contents
  // not included"). Refs of frame content are f<n>:eN, routed by safari.py to F.win(n).
  var F = (H.f = { n: 0, ids: typeof Map === "function" ? new Map() : null, els: {} });
  function agentIn(cw) {
    try {
      if (cw.__hermesAgent && cw.__hermesAgent.version === "2") return cw.__hermesAgent;
      var mk = w.__vixiAgentMaker;
      if (!mk) return null;
      cw.eval("(" + mk.toString() + ")()");
      return cw.__hermesAgent || null;
    } catch (e) {
      return null; // cross-origin, sandboxed, or a frame whose CSP forbids eval
    }
  }
  function fidOf(el) {
    var id = F.ids.get(el);
    if (!id) {
      id = ++F.n;
      F.ids.set(el, id);
      F.els[id] = el;
    }
    return id;
  }
  F.win = function (fid) {
    var el = F.els[fid];
    try {
      return el && el.isConnected ? el.contentWindow : null;
    } catch (e) {
      return null;
    }
  };
  // -> Promise<JSON string {frames: [{fid, parent, ref, hidden, url, title, x, y, width, height}]}>
  F.map = function () {
    var out = [];
    function walk(win, pfid, depth) {
      var A = agentIn(win);
      if (!A) return Promise.resolve();
      var els;
      try { els = Array.prototype.slice.call(win.document.querySelectorAll("iframe,frame")); } catch (e) { return Promise.resolve(); }
      if (!els.length) return Promise.resolve();
      return Promise.resolve(A.frames(JSON.stringify({ wait_ms: 1 }))).then(function (raw) {
        var kids = (JSON.parse(raw).children) || [];
        var subs = [];
        kids.forEach(function (c, i) {
          var el = kids.length === els.length ? els[i] : null;
          var cw;
          try { cw = el && el.contentWindow; if (cw) void cw.document; } catch (e) { return; }
          if (!cw || !agentIn(cw)) return;
          var fid = fidOf(el);
          out.push({ fid: fid, parent: pfid, ref: c.ref, hidden: !!c.hidden, url: cw.location.href, title: c.title || "", x: c.x, y: c.y, width: c.width, height: c.height });
          if (depth < 2) subs.push(walk(cw, fid, depth + 1));
        });
        return Promise.all(subs);
      });
    }
    return walk(w, 0, 0).then(function () { return { frames: out }; });
  };

  H.keep = { con: H.con, net: H.net, cseq: H.cseq, nseq: H.nseq };

  try {
    Object.defineProperty(w, "__vixiHooks", { value: H, configurable: true, enumerable: false, writable: false });
  } catch (e) {
    w.__vixiHooks = H;
  }
  return "installed";
})();
