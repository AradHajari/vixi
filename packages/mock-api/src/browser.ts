// Mock of the instance's live browser view (hermes_cloud/browser_view.py, docs/BROWSER-VIEW.md): a scripted
// scenario per user with an agent tab that clicks around, a second agent tab, and a tab handed off to the user.
import type http from "node:http";
import { deflateSync } from "node:zlib";
import type { BrowserPointer, BrowserTab, BrowserView } from "@hermes/protocol";

type Json = (res: http.ServerResponse, status: number, body?: unknown) => void;
type Err = (res: http.ServerResponse, status: number, code: string, message: string) => void;

/** The scripted agent acts for this many steps, then goes quiet (its tabs stop being busy). */
const AGENT_STEPS = 14;
const TITLE_SUFFIX = / \(\d+ input.*$/;
const W = 640;
const H = 400;
const COLORS: Record<string, [number, number, number]> = { "t-flights": [219, 234, 254], "t-hotels": [220, 252, 231], "t-login": [254, 243, 199] };

function crc32(buf: Buffer): number {
  let c, crc = ~0;
  for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]!) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return ~crc >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** Solid page with a top bar and a block whose position follows `tick` (so successive frames differ). */
export function framePng(rgb: [number, number, number], tick: number): Buffer {
  const w = 160, h = 100;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const bx = 10 + (tick * 7) % (w - 50);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      const bar = y < 12, block = y > 40 && y < 70 && x >= bx && x < bx + 40;
      const [r, g, b] = bar ? [90, 90, 100] : block ? [60, 60, 70] : rgb;
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

interface Scenario {
  epoch: string; seq: number; nextAt: number; step: number; ptrSeq: number; frameId: number; inputs: number; agentAt: Map<string, number>;
  tabs: BrowserTab[]; pointer: BrowserPointer | null; events: BrowserPointer[];
}

export function createBrowserMock(o: { json: Json; err: Err; body: (req: http.IncomingMessage) => Promise<Record<string, unknown>>; stepMs?: number; busyMs?: number }) {
  const stepMs = o.stepMs ?? 350;
  /** How long a tab stays busy after the agent's last action (the instance uses ~3 s). */
  const busyMs = o.busyMs ?? stepMs * 8;
  const scenarios = new Map<string, Scenario>();

  const tab = (id: string, title: string, url: string, extra: Partial<BrowserTab> = {}): BrowserTab =>
    ({ id, title, url, active: false, loading: false, busy: false, openedBy: "agent", handoff: null, lastActivityAt: Date.now(), ...extra });

  /** Starts (or restarts) the scripted browsing run for this user. */
  function start(userId: string) {
    const now = Date.now();
    scenarios.set(userId, {
      epoch: Math.random().toString(36).slice(2, 8), seq: 1, nextAt: now + stepMs, step: 0, ptrSeq: 0, frameId: 0, inputs: 0, agentAt: new Map(),
      tabs: [tab("t-flights", "Flights — Google", "https://www.google.com/travel/flights", { active: true, loading: true })], pointer: null, events: [],
    });
  }

  function advance(s: Scenario, now: number): boolean {
    let changed = false;
    while (s.nextAt <= now && s.step < AGENT_STEPS) {
      s.step++;
      s.nextAt += stepMs;
      changed = true;
      if (s.step === 2) s.tabs.push(tab("t-hotels", "Hotels — Booking", "https://www.booking.com", { loading: true }));
      if (s.step === 4) s.tabs.push(tab("t-login", "Sign in — Airline", "https://airline.test/login", { handoff: { message: "Please sign in to the airline, then press Done.", at: Date.now() } }));
      if (s.step === 12) s.tabs = s.tabs.filter((t) => t.id !== "t-hotels");
      if (s.step === 5) for (const t of s.tabs) if (t.id !== "t-login") t.loading = false;
      const open = s.tabs.filter((t) => t.id !== "t-login");
      const target = open.find((t) => t.id === (s.step % 6 < 4 ? "t-flights" : "t-hotels")) ?? open[0];
      if (!target) continue;
      const kind: BrowserPointer["kind"] = s.step % 3 === 0 ? "down" : "move";
      s.pointer = { tab: target.id, x: 80 + ((s.step * 97) % (W - 160)), y: 60 + ((s.step * 53) % (H - 120)), w: W, h: H, kind, seq: ++s.ptrSeq, at: Date.now(), source: "agent" };
      if (kind === "down") s.events.push(s.pointer);
      target.lastActivityAt = Date.now();
      s.agentAt.set(target.id, Date.now());
      s.seq++;
    }
    return changed;
  }

  function view(s: Scenario | undefined, drain: boolean): BrowserView {
    if (!s) return { version: 1, state: "none", epoch: "", seq: 0, tabs: [], pointer: null, pointerEvents: [] };
    const now = Date.now();
    const tabs = s.tabs.map((t) => ({ ...t, busy: !t.handoff && now - (s.agentAt.get(t.id) ?? 0) < busyMs }));
    const v: BrowserView = { version: 1, state: "ready", epoch: s.epoch, seq: s.seq, tabs, pointer: s.pointer, pointerEvents: s.events.slice(-32) };
    if (drain) s.events = [];
    return v;
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, inner: string, url: URL, userId: string): Promise<boolean> {
    const m = req.method ?? "GET";
    const base = "/hermes-cloud/browser";
    if (!inner.startsWith(base + "/")) return false;
    const path = inner.slice(base.length);
    const s = scenarios.get(userId);
    if (path === "/view" && m === "GET") { if (s) advance(s, Date.now()); o.json(res, 200, view(s, false)); return true; }
    if (path === "/stream" && m === "GET") {
      const want = new Set((url.searchParams.get("tabs") ?? "").split(",").filter(Boolean));
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
      let lastSeq = -1, lastEpoch = "", lastBusy = "";
      const send = (event: string, data: unknown) => { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
      const tick = () => {
        const cur = scenarios.get(userId);
        if (cur) advance(cur, Date.now());
        const v = view(cur, true);
        const busy = v.tabs.map((t) => `${t.id}:${t.busy}`).join();
        if (v.seq !== lastSeq || v.epoch !== lastEpoch || busy !== lastBusy) { send("view", v); lastSeq = v.seq; lastEpoch = v.epoch; lastBusy = busy; }
        if (cur) for (const t of cur.tabs) if (want.has(t.id)) {
          const id = ++cur.frameId;
          send("frame", { tab: t.id, id, w: W, h: H, at: Date.now(), data: framePng(COLORS[t.id] ?? [240, 240, 240], id).toString("base64") });
        }
      };
      send("view", view(scenarios.get(userId), false));
      const timer = setInterval(tick, 150);
      const ka = setInterval(() => res.write(": keepalive\n\n"), 15_000);
      res.on("close", () => { clearInterval(timer); clearInterval(ka); });
      return true;
    }
    let mm: RegExpMatchArray | null;
    if ((mm = path.match(/^\/tabs\/([^/]+)\/frame$/)) && m === "GET") {
      const t = s?.tabs.find((x) => x.id === decodeURIComponent(mm![1]!));
      if (!t) { o.err(res, 404, "not_found", "No such tab."); return true; }
      res.writeHead(200, { "content-type": "image/png" });
      res.end(framePng(COLORS[t.id] ?? [240, 240, 240], s!.frameId));
      return true;
    }
    if (path === "/input" && m === "POST") {
      const b = await o.body(req);
      const t = s?.tabs.find((x) => x.id === b.tab);
      if (!t) { o.err(res, 404, "not_found", "No such tab."); return true; }
      if (!t.handoff && Date.now() - (s!.agentAt.get(t.id) ?? 0) < busyMs) { o.err(res, 409, "agent_busy", "Vixi is working in this tab."); return true; }
      s!.inputs++;
      t.title = `${t.title.replace(TITLE_SUFFIX, "")} (${s!.inputs} input${s!.inputs === 1 ? "" : "s"}, last: ${String(b.type)})`;
      t.lastActivityAt = Date.now();
      s!.seq++;
      o.json(res, 200, { ok: true });
      return true;
    }
    if ((mm = path.match(/^\/tabs\/([^/]+)\/(release|activate)$/)) && m === "POST") {
      const t = s?.tabs.find((x) => x.id === decodeURIComponent(mm![1]!));
      if (!t || !s) { o.err(res, 404, "not_found", "No such tab."); return true; }
      if (mm[2] === "release") t.handoff = null;
      else for (const x of s.tabs) x.active = x === t;
      s.seq++;
      o.json(res, 200, { ok: true });
      return true;
    }
    if ((mm = path.match(/^\/tabs\/([^/]+)$/)) && m === "DELETE") {
      const id = decodeURIComponent(mm[1]!);
      if (!s?.tabs.some((x) => x.id === id)) { o.err(res, 404, "not_found", "No such tab."); return true; }
      s.tabs = s.tabs.filter((x) => x.id !== id);
      s.seq++;
      o.json(res, 200, { ok: true });
      return true;
    }
    o.err(res, 404, "not_found", `No route ${m} ${inner}`);
    return true;
  }

  return { start, handle, reset: () => scenarios.clear() };
}
