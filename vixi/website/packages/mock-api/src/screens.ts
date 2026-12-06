// Mock of chat devices + live screens (docs/handoffs/devices-live-contract.md §A, §D): per-chat connected computers and a
// generated desktop picture per computer with a moving agent pointer, streamed over SSE like the instance's screen_view.py.
// In memory, per user. Test hooks: /__mock/screens/* (server.ts).
import type http from "node:http";
import { deflateSync } from "node:zlib";

type Json = (res: http.ServerResponse, status: number, body?: unknown) => void;
type Err = (res: http.ServerResponse, status: number, code: string, message: string) => void;
type Node = { id: string; name: string; os: string | null };

interface SessionDevice { deviceId: string; state: "connected" | "disconnected"; addedBy: "origin" | "user" | "agent"; addedAt: number; lastUsedAt: number | null; isDefault: boolean }
interface Activity { sessionId: string; callId: string; tool: string; kind: "computer" | "terminal" | "files" | "browser"; title: string; detail: string | null; app: string | null; state: "running" | "done" | "failed"; startedAt: number; endedAt: number | null }
interface Override { online?: boolean; canView?: boolean; error?: string | null }

const W = 640, H = 400;

/* ---------------- tiny PNG painter ---------------- */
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
type RGB = [number, number, number];
class Canvas {
  px = Buffer.alloc(W * H * 3);
  rect(x: number, y: number, w: number, h: number, c: RGB, r = 0) {
    for (let j = Math.max(0, y); j < Math.min(H, y + h); j++) for (let i = Math.max(0, x); i < Math.min(W, x + w); i++) {
      if (r) { const dx = Math.max(x + r - i, 0, i - (x + w - 1 - r)), dy = Math.max(y + r - j, 0, j - (y + h - 1 - r)); if (dx * dx + dy * dy > r * r) continue; }
      const o = (j * W + i) * 3; this.px[o] = c[0]; this.px[o + 1] = c[1]; this.px[o + 2] = c[2];
    }
  }
  gradient(top: RGB, bottom: RGB) {
    for (let j = 0; j < H; j++) { const t = j / H; const c: RGB = [0, 1, 2].map((k) => Math.round(top[k]! + (bottom[k]! - top[k]!) * t)) as RGB; this.rect(0, j, W, 1, c); }
  }
  png(): Buffer {
    const raw = Buffer.alloc((W * 3 + 1) * H);
    for (let j = 0; j < H; j++) { raw[j * (W * 3 + 1)] = 0; this.px.copy(raw, j * (W * 3 + 1) + 1, j * W * 3, (j + 1) * W * 3); }
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 3 })), chunk("IEND", Buffer.alloc(0))]);
  }
}
const lines = (c: Canvas, x: number, y: number, w: number, n: number, col: RGB, gap = 14) => { for (let i = 0; i < n; i++) c.rect(x, y + i * gap, Math.round(w * (0.55 + ((i * 37) % 40) / 100)), 6, col, 3); };

/** A believable desktop: macOS (menu bar, Mail-like window, dock) or Windows (taskbar, window). `ax/ay` = agent pointer. */
export function desktopPng(os: string, tick: number, ax: number, ay: number, busy: boolean): Buffer {
  const c = new Canvas();
  const mac = /mac|darwin/i.test(os);
  if (mac) {
    c.gradient([58, 64, 140], [190, 110, 160]);
    c.rect(0, 0, W, 16, [236, 236, 240]);
    for (let i = 0; i < 5; i++) c.rect(28 + i * 34, 5, 22, 6, [70, 70, 80], 3);
    c.rect(80, 44, 480, 290, [250, 250, 252], 10);
    c.rect(80, 44, 480, 26, [232, 232, 236], 10); c.rect(80, 60, 480, 10, [232, 232, 236]);
    c.rect(92, 53, 9, 9, [255, 95, 87], 5); c.rect(106, 53, 9, 9, [254, 188, 46], 5); c.rect(120, 53, 9, 9, [40, 200, 64], 5);
    c.rect(80, 70, 130, 264, [240, 240, 244]);
    lines(c, 96, 86, 90, 8, [196, 196, 206], 18);
    for (let r = 0; r < 5; r++) { c.rect(220, 82 + r * 46, 330, 38, r === tick % 5 ? [228, 226, 255] : [255, 255, 255], 6); lines(c, 232, 90 + r * 46, 220, 2, [180, 180, 192], 12); }
    c.rect(170, 350, 300, 40, [255, 255, 255], 12);
    for (let i = 0; i < 7; i++) c.rect(182 + i * 40, 356, 28, 28, [[90, 140, 255], [255, 120, 90], [80, 200, 140], [250, 200, 60], [160, 110, 255], [70, 190, 230], [240, 90, 150]][i] as RGB, 8);
  } else {
    c.gradient([20, 70, 160], [60, 140, 220]);
    c.rect(60, 36, 520, 310, [252, 252, 252], 8);
    c.rect(60, 36, 520, 30, [240, 242, 246], 8); c.rect(60, 56, 520, 10, [240, 242, 246]);
    c.rect(72, 46, 120, 10, [190, 196, 206], 5);
    c.rect(72, 78, 496, 22, [32, 33, 40], 4);
    for (let r = 0; r < 9; r++) c.rect(80, 108 + r * 24, 120 + ((r * 53 + tick * 11) % 300), 8, [70 + r * 8, 200, 140], 4);
    c.rect(0, H - 30, W, 30, [32, 34, 44]);
    for (let i = 0; i < 6; i++) c.rect(250 + i * 26, H - 24, 18, 18, i === 2 ? [90, 160, 255] : [120, 124, 140], 4);
  }
  // What the agent is pointing at.
  if (busy) c.rect(Math.round(ax) - 34, Math.round(ay) - 12, 68, 24, [91, 79, 245], 8);
  return c.png();
}

export function createScreensMock(o: { json: Json; err: Err; body: (req: http.IncomingMessage) => Promise<Record<string, unknown>>; nodesOf: (userId: string) => Node[]; frameMs?: number }) {
  const sessions = new Map<string, Map<string, SessionDevice>>(); // `${user}:${session}`
  const activity = new Map<string, Activity>(); // deviceId
  const overrides = new Map<string, Override>();
  const seqs = new Map<string, number>();
  const frameMs = o.frameMs ?? 300;
  const sk = (u: string, s: string) => `${u}:${s}`;
  const bump = (u: string) => seqs.set(u, (seqs.get(u) ?? 0) + 1);

  const listOf = (u: string, sid: string) => { let m = sessions.get(sk(u, sid)); if (!m) sessions.set(sk(u, sid), (m = new Map())); return m; };
  const shape = (u: string, sid: string) => {
    const m = listOf(u, sid);
    const devices = [...m.values()];
    return { devices, defaultDeviceId: devices.find((d) => d.isDefault && d.state === "connected")?.deviceId ?? null };
  };
  const nodeView = (n: Node) => {
    const ov = overrides.get(n.id) ?? {};
    return { online: ov.online ?? true, canView: ov.canView ?? /mac|darwin|win/i.test(n.os ?? "") };
  };

  function connect(u: string, sid: string, deviceId: string, by: SessionDevice["addedBy"], makeDefault: boolean) {
    const m = listOf(u, sid);
    const cur = m.get(deviceId);
    const now = Date.now();
    const d: SessionDevice = cur ? { ...cur, state: "connected" } : { deviceId, state: "connected", addedBy: by, addedAt: now, lastUsedAt: null, isDefault: false };
    m.set(deviceId, d);
    const hasDefault = [...m.values()].some((x) => x.isDefault && x.state === "connected");
    if (makeDefault || !hasDefault) for (const x of m.values()) x.isDefault = x.deviceId === deviceId;
    bump(u);
  }
  function disconnect(u: string, sid: string, deviceId: string) {
    const m = listOf(u, sid);
    const d = m.get(deviceId);
    if (!d) return;
    d.state = "disconnected";
    if (d.isDefault) {
      d.isDefault = false;
      const next = [...m.values()].filter((x) => x.state === "connected").sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0))[0];
      if (next) next.isDefault = true;
    }
    bump(u);
  }

  /** Row devices for /v1/sessions and session.activity (contract §B). */
  function rowDevices(u: string, sid: string) {
    const m = sessions.get(sk(u, sid));
    if (!m) return [];
    const nodes = new Map(o.nodesOf(u).map((n) => [n.id, n]));
    return [...m.values()].flatMap((d) => {
      const n = nodes.get(d.deviceId);
      return n ? [{ id: n.id, name: n.name, os: n.os ?? "", online: nodeView(n).online, state: d.state, isDefault: d.isDefault, lastUsedAt: d.lastUsedAt }] : [];
    });
  }

  function view(u: string, sid: string | null) {
    const nodes = o.nodesOf(u);
    const conn = sid ? new Set([...listOf(u, sid).values()].filter((d) => d.state === "connected").map((d) => d.deviceId)) : null;
    const sessOf = (id: string) => [...sessions.entries()].filter(([k, m]) => k.startsWith(`${u}:`) && m.get(id)?.state === "connected").map(([k]) => k.slice(u.length + 1));
    const devices = nodes.map((n) => {
      const a = activity.get(n.id) ?? null;
      return { deviceId: n.id, name: n.name, os: n.os ?? "", ...nodeView(n), sessions: sessOf(n.id), activity: a, lastActivityAt: a?.startedAt ?? null };
    });
    const first = (d: { deviceId: string; activity: Activity | null }) => (conn?.has(d.deviceId) ? 0 : d.activity && d.activity.sessionId === sid ? 1 : 2);
    devices.sort((a, b) => first(a) - first(b));
    return { version: 1, seq: seqs.get(u) ?? 0, devices };
  }

  function frame(n: Node, id: number) {
    const a = activity.get(n.id);
    const busy = a?.state === "running";
    const two = busy && /two agents/i.test(a?.title ?? "");   // test hook: two agent hands on one screen
    const t = Date.now() / 1000;
    const ax = 300 + Math.sin(t * 0.9) * 150, ay = 200 + Math.cos(t * 0.7) * 90;
    const data = desktopPng(n.os ?? "", Math.floor(t), ax, ay, busy).toString("base64");
    return { deviceId: n.id, id, w: W, h: H, screenW: 2560, screenH: 1600, at: Date.now(), data, cursor: { x: 520, y: 300 + Math.round(Math.sin(t / 3) * 6) }, agentCursor: busy && !two ? { x: Math.round(ax), y: Math.round(ay) } : null,
      ...(two ? { agents: [{ label: "Vixi", verb: "Clicking", busy: true, x: Math.round(ax), y: Math.round(ay) }, { label: "Vixi 2", verb: "Typing", busy: true, x: Math.round(W * 0.68 + Math.sin(t) * 40), y: Math.round(H * 0.58) }] } : {}) };
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, inner: string, url: URL, u: string): Promise<boolean> {
    const m = req.method ?? "GET";
    let mm: RegExpMatchArray | null;
    if ((mm = inner.match(/^\/hermes-cloud\/sessions\/([^/]+)\/devices$/)) && m === "GET") { o.json(res, 200, shape(u, decodeURIComponent(mm[1]!))); return true; }
    if ((mm = inner.match(/^\/hermes-cloud\/sessions\/([^/]+)\/devices\/([^/]+)$/)) && (m === "PUT" || m === "DELETE")) {
      const sid = decodeURIComponent(mm[1]!), dev = decodeURIComponent(mm[2]!);
      if (!o.nodesOf(u).some((n) => n.id === dev)) { o.err(res, 404, "not_found", "No such computer."); return true; }
      if (m === "PUT") { const b = await o.body(req); connect(u, sid, dev, "user", b.default === true); } else disconnect(u, sid, dev);
      o.json(res, 200, shape(u, sid));
      return true;
    }
    if (!inner.startsWith("/hermes-cloud/screens/")) return false;
    const path = inner.slice("/hermes-cloud/screens".length);
    const sid = url.searchParams.get("session");
    if (path === "/view" && m === "GET") { o.json(res, 200, view(u, sid)); return true; }
    if (path === "/stream" && m === "GET") {
      const want = new Set((url.searchParams.get("devices") ?? "").split(",").filter(Boolean));
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
      const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      let last = "";
      let fid = 0;
      const tick = () => {
        const v = view(u, sid);
        const key = JSON.stringify(v.devices.map((d) => [d.deviceId, d.online, d.canView, d.activity?.state, d.activity?.title, d.sessions.length]));
        if (key !== last) { last = key; send("view", v); }
        for (const n of o.nodesOf(u)) {
          if (!want.has(n.id)) continue;
          const ov = overrides.get(n.id);
          if (ov?.error) continue;
          if (!nodeView(n).online || !nodeView(n).canView) continue;
          send("frame", frame(n, ++fid));
        }
      };
      tick();
      const timer = setInterval(tick, frameMs);
      const ka = setInterval(() => res.write(": keepalive\n\n"), 15_000);
      res.on("close", () => { clearInterval(timer); clearInterval(ka); });
      return true;
    }
    if ((mm = path.match(/^\/([^/]+)\/frame$/)) && m === "GET") {
      const n = o.nodesOf(u).find((x) => x.id === decodeURIComponent(mm![1]!));
      if (!n) { o.err(res, 404, "not_found", "No such computer."); return true; }
      // 503 like the instance (screen_view.py ViewError(503, "device_offline")); 409 there means `unsupported`.
      if (!nodeView(n).online) { o.err(res, 503, "device_offline", `${n.name} is offline.`); return true; }
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from(frame(n, 0).data, "base64"));
      return true;
    }
    o.err(res, 404, "not_found", `No route ${m} ${inner}`);
    return true;
  }

  /** A node tool started / ended in a chat (agent.py node_tool): device activity + last_used_at + agent connect. */
  function toolStarted(u: string, sid: string, callId: string, tool: string, args: Record<string, unknown>) {
    const nodes = o.nodesOf(u);
    const name = typeof args.node === "string" ? args.node : null;
    const conn = [...listOf(u, sid).values()];
    const n = (name && nodes.find((x) => x.name.toLowerCase() === name.toLowerCase())) || nodes.find((x) => x.id === conn.find((d) => d.isDefault)?.deviceId) || null;
    if (!n || !/^(computer_use|node_run|node_read|node_write)$/.test(tool)) return;
    if (!listOf(u, sid).get(n.id)) connect(u, sid, n.id, "agent", false);
    listOf(u, sid).get(n.id)!.lastUsedAt = Date.now();
    const inner = (args.args && typeof args.args === "object" ? args.args : {}) as Record<string, unknown>;
    const app = typeof inner.app === "string" ? inner.app : null;
    const cmd = typeof args.command === "string" ? args.command : "";
    const title = tool === "node_run" ? `$ ${cmd.slice(0, 80)}` : String(args.title ?? (app ? `Working in ${app}` : "Using the computer"));
    activity.set(n.id, { sessionId: sid, callId, tool, kind: tool === "node_run" ? "terminal" : tool === "computer_use" ? "computer" : "files", title, detail: null, app, state: "running", startedAt: Date.now(), endedAt: null });
    bump(u);
  }
  function toolEnded(u: string, sid: string, callId: string, failed: boolean) {
    for (const a of activity.values()) if (a.sessionId === sid && a.callId === callId) { a.state = failed ? "failed" : "done"; a.endedAt = Date.now(); }
    bump(u);
  }

  return {
    handle, rowDevices, toolStarted, toolEnded,
    onOrigin(u: string, sid: string, deviceId: string | null) { if (deviceId && o.nodesOf(u).some((n) => n.id === deviceId)) { const m = listOf(u, sid); if (!m.has(deviceId)) { connect(u, sid, deviceId, "origin", true); } } },
    /** The one online flag of a paired computer (rows, origin.online, device.presence); true until a hook says otherwise. */
    isOnline: (deviceId: string) => overrides.get(deviceId)?.online ?? true,
    /** Every device a chat used (connected or not): the `device=` filter of /v1/sessions. */
    usedBy(u: string, sid: string) { return [...(sessions.get(sk(u, sid))?.keys() ?? [])]; },
    /** Test hooks. */
    seed(u: string, sid: string, deviceIds: string[], defaultId?: string) { for (const id of deviceIds) connect(u, sid, id, "user", id === (defaultId ?? deviceIds[0])); },
    setOverride(deviceId: string, ov: Override) { overrides.set(deviceId, { ...overrides.get(deviceId), ...ov }); for (const u of seqs.keys()) bump(u); },
    setActivity(u: string, deviceId: string, a: Partial<Activity> & { sessionId: string; title: string } | null) {
      if (!a) activity.delete(deviceId);
      else activity.set(deviceId, { callId: "mock-" + Date.now(), tool: "computer.click", kind: "computer", detail: null, app: null, state: "running", startedAt: Date.now(), endedAt: null, ...a });
      bump(u);
    },
    reset() { sessions.clear(); activity.clear(); overrides.clear(); seqs.clear(); },
  };
}
