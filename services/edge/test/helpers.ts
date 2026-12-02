import { createHash, generateKeyPairSync, type KeyObject } from "node:crypto";
import http from "node:http";
import { SignJWT } from "jose";
import WebSocket from "ws";
import type { InstanceState, TunnelFrame } from "@hermes/protocol";
import { keyId } from "../src/auth.ts";
import { MemoryBus } from "../src/bus.ts";
import type { EdgeConfig } from "../src/config.ts";
import { makeControl } from "../src/control.ts";
import { MemoryPresenceStore } from "../src/presence.ts";
import { createEdge, type Edge } from "../src/server.ts";

export const SECRET = "test-jwt-secret-0123456789abcdef";
export const EDGE_SECRET = "test-edge-shared-secret";

/** Control's access-token keypair (the edge only gets the public half). */
export const JWT_KEYS = generateKeyPairSync("ed25519");
export const JWT_PUBLIC = JWT_KEYS.publicKey.export({ format: "der", type: "spki" }).toString("base64");
const KID = keyId(JWT_KEYS.publicKey);

/** EdDSA access token like control issues; `secret` (or alg "HS256") signs a legacy HS256 token instead. */
export async function token(userId: string, deviceId: string, opts: { typ?: string; secret?: string; exp?: string; scp?: string; alg?: "HS256" | "EdDSA"; key?: KeyObject; kid?: string } = {}) {
  const jwt = new SignJWT({ did: deviceId, typ: opts.typ ?? "access", ...(opts.scp ? { scp: opts.scp } : {}) })
    .setSubject(userId).setIssuedAt().setExpirationTime(opts.exp ?? "15m");
  if (opts.secret || opts.alg === "HS256") return jwt.setProtectedHeader({ alg: "HS256" }).sign(new TextEncoder().encode(opts.secret ?? SECRET));
  return jwt.setProtectedHeader({ alg: "EdDSA", kid: opts.kid ?? await KID }).sign(opts.key ?? JWT_KEYS.privateKey);
}

export function state(status: InstanceState["status"]): InstanceState {
  return { status, lastActiveAt: null, wokeAt: null, image: "hermes-user:test", node: "worker-1" };
}

/** Tiny control plane: records calls; instance tokens map to users. */
export async function fakeControl() {
  const calls: Array<{ path: string; body: any; auth: string | undefined }> = [];
  const tokens = new Map<string, { userId: string; instanceId: string }>();
  const states = new Map<string, InstanceState>();
  /** Public file links: token → [status, body] answered at /internal/edge/file-link. */
  const links = new Map<string, [number, unknown]>();
  let onWake: (userId: string) => void = () => {};
  let wakeStatus = 200;
  let wakeRetryAfter: string | null = null;
  let wakeDevice = false;
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : undefined;
    calls.push({ path: req.url!, body, auth: req.headers.authorization });
    const json = (s: number, b: unknown) => res.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(b));
    if (req.headers.authorization !== `Edge ${EDGE_SECRET}`) return json(401, { error: { code: "unauthorized" } });
    if (req.url === "/internal/edge/tunnel-auth") {
      const who = tokens.get(body.token);
      return who ? json(200, who) : json(401, { error: { code: "unauthorized" } });
    }
    if (req.url === "/internal/edge/tunnel-check") {
      const live = new Set([...tokens.keys()].map((t) => createHash("sha256").update(t).digest("hex")));
      return json(200, { valid: (body.tunnels as Array<{ tokenHash: string }>).map((t) => t.tokenHash).filter((h) => live.has(h)) });
    }
    if (req.url === "/internal/edge/wake") {
      if (wakeStatus !== 200) {
        if (wakeRetryAfter) res.setHeader("retry-after", wakeRetryAfter);
        return json(wakeStatus, { error: { code: "invalid" } });
      }
      states.set(body.userId, { ...state("waking"), ...(wakeDevice ? { runner: "device" as const } : {}) });
      setImmediate(() => onWake(body.userId));
      return json(200, states.get(body.userId));
    }
    if (req.url === "/internal/edge/seen") return json(200, { ok: true });
    if (req.url === "/internal/edge/file-link") {
      const hit = links.get(body.token);
      return hit ? json(hit[0], hit[1]) : json(404, { error: { code: "not_found", message: "This link isn't available.", details: { pageUrl: `https://www.test/s/${body.token}` } } });
    }
    if (req.url === "/internal/edge/tunnel") {
      states.set(body.userId, state(body.connected ? "running" : "asleep"));
      return json(200, states.get(body.userId));
    }
    const m = /^\/internal\/edge\/instance\/(.+)$/.exec(req.url!);
    if (m) return json(200, states.get(decodeURIComponent(m[1]!)) ?? state("asleep"));
    json(404, { error: { code: "not_found" } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    url, calls, tokens, states, links,
    setOnWake(f: (userId: string) => void) { onWake = f; },
    /** `retryAfter`: the Retry-After control sends with a refusal (a capacity 429 carries the queue ETA). */
    setWakeDevice(v: boolean) { wakeDevice = v; },
    setWakeStatus(s: number, retryAfter: string | null = null) { wakeStatus = s; wakeRetryAfter = retryAfter; },
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}
export type FakeControl = Awaited<ReturnType<typeof fakeControl>>;

export function testConfig(controlUrl: string, over: Partial<EdgeConfig> = {}): EdgeConfig {
  return {
    port: 0, host: "127.0.0.1", jwtPublicKeys: [JWT_PUBLIC], controlUrl, edgeSharedSecret: EDGE_SECRET, redisUrl: null,
    corsOrigins: ["https://*.203-0-113-10.example.net", "http://localhost:*"], wakeHoldMs: 5_000, deviceWakeHoldMs: 90_000, responseTimeoutMs: 10_000,
    bodyLimitBytes: 10 * 1024 * 1024, bodyBudgetBytes: 160 * 1024 * 1024, bodyUserBudgetBytes: 20 * 1024 * 1024, bodyIdleMs: 20_000, bodyDeadlineMs: 300_000, drainMs: 0, userMaxInflight: 64, userMaxStreams: 32, streamStallMs: 10_000, presenceDebounceMs: 5_000, userRatePerSec: 1000, userRateBurst: 1000, socketMsgPerSec: 1000,
    tunnelPingMs: 15_000, tunnelDeadMs: 45_000, tunnelRecheckMs: 5 * 60_000, streamBufferLimit: 16 * 1024 * 1024, revokedTtlMs: 20 * 60_000, controlTimeoutMs: 2_000,
    publicRatePerMin: 1000, publicLinkRatePerHour: 100_000, maxSocketsPerUser: 50, maxSocketsPerDevice: 20, authFailPerMin: 1000,
    tunnelEventMaxBytes: 32 * 1024, tunnelEventRatePerSec: 1000, tunnelEventBurst: 1000, tunnelEventBytesPerSec: 16 * 1024 * 1024,
    ...over,
  };
}

export async function startEdge(control: FakeControl, over: Partial<EdgeConfig> = {}) {
  const bus = new MemoryBus();
  const config = testConfig(control.url, over);
  const presenceStore = new MemoryPresenceStore();
  const logs: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
  const edge = createEdge({ config, bus, presenceStore, control: makeControl(config.controlUrl, config.edgeSharedSecret, config.controlTimeoutMs), log: (_l, msg, fields) => { logs.push({ msg, fields }); } });
  const port = await edge.listen(0, "127.0.0.1");
  return { edge, bus, presenceStore, logs, port, http: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}` };
}

export type ReqFrame = Extract<TunnelFrame, { t: "req" }>;

/** Fake Hermes instance dialing the edge tunnel. */
export class FakeInstance {
  ws!: WebSocket;
  received: TunnelFrame[] = [];
  closeCode: number | null = null;
  private waiters: Array<{ pred: (f: TunnelFrame) => boolean; resolve: (f: TunnelFrame) => void }> = [];
  constructor(public onReq: (f: ReqFrame, inst: FakeInstance) => void = (f, i) => i.reply(f.id, 200, { "content-type": "application/json" }, JSON.stringify({ ok: true, path: f.path }))) {}

  connect(wsBase: string, instToken: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`${wsBase}/v1/tunnel`, { headers: { authorization: `Instance ${instToken}` } });
      this.ws.on("open", () => resolve());
      this.ws.on("unexpected-response", (_req, res) => reject(Object.assign(new Error(`status ${res.statusCode}`), { status: res.statusCode })));
      this.ws.on("error", (e) => reject(e));
      this.ws.on("close", (code) => { this.closeCode = code; });
      this.ws.on("message", (d) => {
        const f = JSON.parse(d.toString()) as TunnelFrame;
        this.received.push(f);
        if (f.t === "ping") this.send({ t: "pong" });
        if (f.t === "req") this.onReq(f, this);
        this.waiters = this.waiters.filter((w) => (w.pred(f) ? (w.resolve(f), false) : true));
      });
    });
  }
  send(f: TunnelFrame) { this.ws.send(JSON.stringify(f)); }
  head(id: string, status: number, headers: Record<string, string>) { this.send({ t: "res", id, status, headers }); }
  data(id: string, s: string | Buffer) { this.send({ t: "data", id, b64: Buffer.from(s).toString("base64") }); }
  end(id: string) { this.send({ t: "end", id }); }
  reply(id: string, status: number, headers: Record<string, string>, body: string) { this.head(id, status, headers); if (body) this.data(id, body); this.end(id); }
  waitFor(pred: (f: TunnelFrame) => boolean, ms = 3000): Promise<TunnelFrame> {
    const hit = this.received.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("FakeInstance.waitFor timeout")), ms);
      this.waiters.push({ pred, resolve: (f) => { clearTimeout(timer); resolve(f); } });
    });
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

/** Client WebSocket that records frames. */
export class Client {
  ws!: WebSocket;
  frames: any[] = [];
  closed: { code: number; at: number } | null = null;
  private waiters: Array<{ pred: (f: any) => boolean; resolve: (f: any) => void }> = [];
  open(url: string, protocols?: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(url, protocols);
      this.ws.on("open", () => resolve());
      this.ws.on("unexpected-response", (_req, res) => reject(Object.assign(new Error(`status ${res.statusCode}`), { status: res.statusCode })));
      this.ws.on("error", (e) => reject(e));
      this.ws.on("close", (code) => { this.closed = { code, at: Date.now() }; });
      this.ws.on("message", (d) => {
        const f = JSON.parse(d.toString());
        this.frames.push(f);
        this.waiters = this.waiters.filter((w) => (w.pred(f) ? (w.resolve(f), false) : true));
      });
    });
  }
  send(f: unknown) { this.ws.send(JSON.stringify(f)); }
  waitFor(pred: (f: any) => boolean, ms = 3000): Promise<any> {
    const hit = this.frames.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Client.waitFor timeout")), ms);
      this.waiters.push({ pred, resolve: (f) => { clearTimeout(timer); resolve(f); } });
    });
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

export async function until(cond: () => boolean, ms = 3000, step = 10) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("until: timeout");
    await new Promise((r) => setTimeout(r, step));
  }
}

export type { Edge };
