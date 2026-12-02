import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ClientFrame, TunnelFrame } from "@hermes/protocol";
import { Client, EDGE_SECRET, FakeInstance, fakeControl, startEdge, testConfig, token, until, type FakeControl, type ReqFrame } from "./helpers.ts";
import { MemoryBus } from "../src/bus.ts";
import { makeControl } from "../src/control.ts";
import { createEdge } from "../src/server.ts";

let control: FakeControl;
let E: Awaited<ReturnType<typeof startEdge>>;
const cleanups: Array<() => unknown> = [];

beforeEach(async () => {
  control = await fakeControl();
  control.tokens.set("inst-tok-u1", { userId: "u1", instanceId: "i1" });
  control.tokens.set("inst-tok-u1b", { userId: "u1", instanceId: "i1b" });
  control.tokens.set("inst-tok-u2", { userId: "u2", instanceId: "i2" });
});
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  await E?.edge.close();
  await control.close();
});

async function edge(over = {}) { E = await startEdge(control, over); return E; }
async function instance(tok = "inst-tok-u1", onReq?: ConstructorParameters<typeof FakeInstance>[0]) {
  const i = new FakeInstance(onReq);
  await i.connect(E.ws, tok);
  cleanups.push(() => i.close());
  return i;
}
async function client(userId = "u1", deviceId = "d1") {
  const c = new Client();
  await c.open(`${E.ws}/v1/connect`, ["bearer", await token(userId, deviceId)]);
  cleanups.push(() => c.close());
  return c;
}
async function get(path: string, userId = "u1", deviceId = "d1", init: RequestInit = {}) {
  return fetch(E.http + path, { ...init, headers: { authorization: `Bearer ${await token(userId, deviceId)}`, ...(init.headers ?? {}) } });
}

describe("auth", () => {
  it("rejects /u/* without, with bad, or with non-access tokens", async () => {
    await edge();
    await instance();
    expect((await fetch(`${E.http}/u/api/sessions`)).status).toBe(401);
    const bad = await fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("u1", "d1", { secret: "wrong-secret-wrong-secret-wrong!" })}` } });
    expect(bad.status).toBe(401);
    expect((await bad.json()).error.code).toBe("unauthorized");
    const refresh = await fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("u1", "d1", { typ: "refresh" })}` } });
    expect(refresh.status).toBe(401);
    const expired = await fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("u1", "d1", { exp: "-1m" })}` } });
    expect(expired.status).toBe(401);
  });

  it("rejects WS connect without a valid token and accepts the Sec-WebSocket-Protocol bearer form", async () => {
    await edge();
    await expect(new Client().open(`${E.ws}/v1/connect`)).rejects.toMatchObject({ status: 401 });
    await expect(new Client().open(`${E.ws}/v1/connect`, ["bearer", "nope"])).rejects.toMatchObject({ status: 401 });
    // A token in the URL is not a credential (it would sit in proxy logs).
    await expect(new Client().open(`${E.ws}/v1/connect?token=${await token("u1", "d1")}`)).rejects.toMatchObject({ status: 401 });
    const c = new Client();
    await c.open(`${E.ws}/v1/connect`, ["bearer", await token("u1", "d1")]);
    cleanups.push(() => c.close());
    expect(c.ws.protocol).toBe("bearer");
    const p = await c.waitFor((f) => f.ch === "presence");
    expect(ClientFrame.safeParse(p).success).toBe(true);
  });

  it("rejects tunnels with a bad instance credential", async () => {
    await edge();
    await expect(new FakeInstance().connect(E.ws, "nope")).rejects.toMatchObject({ status: 401 });
    const raw = new WebSocket(`${E.ws}/v1/tunnel`);
    const status = await new Promise<number>((r) => raw.on("unexpected-response", (_q, res) => r(res.statusCode!)));
    expect(status).toBe(401);
    expect(control.calls.find((c) => c.path === "/internal/edge/tunnel-auth")?.auth).toBe("Edge test-edge-shared-secret");
  });
});

describe("passthrough", () => {
  it("enforces the path allowlist", async () => {
    await edge();
    await instance();
    for (const p of ["/u/etc/passwd", "/u/api/sessions/../admin", "/u/api/sessions/%2e%2e/admin", "/u/api/sessionsX", "/u/", "/u/v1/runs%2F..%2Fx", "/u/api/sessions//x"]) {
      const r = await get(p);
      expect(r.status, p).toBe(403);
    }
    expect((await get("/u/api/sessions")).status).toBe(200);
    expect((await get("/u/v1/runs/abc")).status).toBe(200);
    expect((await get("/u/hermes-cloud/activity")).status).toBe(200);
    expect((await get("/u/api/sessions?limit=5")).status).toBe(200);
  });

  it("forwards method, path, body and headers; strips client credentials; adds identity headers", async () => {
    await edge();
    const inst = await instance("inst-tok-u1", (f, i) => {
      i.reply(f.id, 201, { "content-type": "application/json", "x-inst": "yes", "access-control-allow-origin": "*" }, JSON.stringify({
        method: f.method, path: f.path, headers: f.headers, body: Buffer.from(f.body ?? "", "base64").toString(),
      }));
    });
    const body = JSON.stringify({ title: "hello", big: "x".repeat(200_000) });
    const r = await get("/u/api/sessions?x=1", "u1", "d1", {
      method: "POST", body, headers: { "content-type": "application/json", cookie: "a=b", "x-hermes-user": "spoof", accept: "application/json" },
    });
    expect(r.status).toBe(201);
    expect(r.headers.get("x-inst")).toBe("yes");
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
    expect(r.headers.get("x-hermes-woke")).toBeNull();
    const j = await r.json();
    expect(j.method).toBe("POST");
    expect(j.path).toBe("/api/sessions?x=1");
    expect(j.body).toBe(body);
    expect(j.headers.authorization).toBeUndefined();
    expect(j.headers.cookie).toBeUndefined();
    expect(j.headers["x-hermes-user"]).toBe("u1");
    expect(j.headers["x-hermes-device"]).toBe("d1");
    expect(j.headers["content-type"]).toBe("application/json");
    expect(j.headers.host).toBeUndefined();
    const req = inst.received.find((f) => f.t === "req")!;
    expect(TunnelFrame.safeParse(req).success).toBe(true);
  });

  it("compresses finished JSON answers (br, else gzip); never small, encoded, ETag'd or event-stream ones", async () => {
    await edge();
    const big = JSON.stringify({ data: Array.from({ length: 400 }, (_, n) => ({ id: n, role: "tool", content: `line ${n}\n`.repeat(40) })) });
    await instance("inst-tok-u1", (f, i) => {
      if (f.path.startsWith("/api/sessions/big/")) {
        i.head(f.id, 200, { "content-type": "application/json; charset=utf-8", "content-length": String(Buffer.byteLength(big)) });
        for (let o = 0; o < big.length; o += 16_384) i.data(f.id, big.slice(o, o + 16_384));   // arrives in tunnel chunks
        i.end(f.id);
      } else if (f.path.startsWith("/api/sessions/small/")) i.reply(f.id, 200, { "content-type": "application/json", "content-length": "11" }, "{\"ok\":true}");
      else if (f.path.startsWith("/api/sessions/etag/")) i.reply(f.id, 200, { "content-type": "application/json", etag: "\"v1\"" }, big);
      else i.reply(f.id, 200, { "content-type": "text/event-stream" }, `data: ${"x".repeat(4000)}\n\n`);
    });
    const raw = async (path: string, ae: string) => {
      const r = await get(path, "u1", "d1", { headers: { "accept-encoding": ae } });
      return { r, enc: r.headers.get("content-encoding"), vary: r.headers.get("vary") };
    };
    const br = await raw("/u/api/sessions/big/messages", "gzip, deflate, br");
    expect(br.enc).toBe("br");
    expect(br.vary).toContain("Accept-Encoding");
    expect(br.r.headers.get("content-length")).toBeNull();
    expect(await br.r.text()).toBe(big);   // fetch decodes it: same bytes as the instance sent
    const gz = await raw("/u/api/sessions/big/messages?x=1", "gzip");
    expect(gz.enc).toBe("gzip");
    expect(await gz.r.text()).toBe(big);
    const none = await raw("/u/api/sessions/big/messages?x=2", "identity");
    expect(none.enc).toBeNull();
    expect(await none.r.text()).toBe(big);
    expect((await raw("/u/api/sessions/small/messages", "br")).enc).toBeNull();
    expect((await raw("/u/api/sessions/etag/messages", "br")).enc).toBeNull();
    expect((await raw("/u/api/sessions/sse/messages", "br")).enc).toBeNull();
  });

  it("returns 413 above the body limit", async () => {
    await edge({ bodyLimitBytes: 1024 });
    await instance();
    const r = await get("/u/api/sessions", "u1", "d1", { method: "POST", body: "x".repeat(2048) });
    expect(r.status).toBe(413);
    expect((await r.json()).error.code).toBe("too_large");
  });

  it("TST-sw4-w-008: a global body budget answers 503 + Retry-After instead of buffering past the memory limit", async () => {
    await edge({ bodyBudgetBytes: 1024 });
    await instance();
    const big = await get("/u/api/sessions", "u1", "d1", { method: "POST", body: "x".repeat(2048) });
    expect(big.status).toBe(503);
    expect(big.headers.get("retry-after")).toBe("2");
    const small = await get("/u/api/sessions", "u1", "d1", { method: "POST", body: "x".repeat(200) });
    expect(small.status).toBe(200);
  });

  it("streams SSE chunk by chunk (first chunk arrives before the instance ends the response)", async () => {
    await edge();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let ended = false;
    await instance("inst-tok-u1", (f, i) => {
      i.head(f.id, 200, { "content-type": "text/event-stream" });
      i.data(f.id, "event: delta\ndata: {\"text\":\"Hel\"}\n\n");
      void gate.then(() => {
        i.data(f.id, "event: delta\ndata: {\"text\":\"lo\"}\n\n");
        i.data(f.id, "event: done\ndata: {}\n\n");
        ended = true;
        i.end(f.id);
      });
    });
    const r = await get("/u/api/sessions/s1/chat/stream", "u1", "d1", { method: "POST", body: JSON.stringify({ message: "hi" }), headers: { accept: "text/event-stream" } });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    expect(r.headers.get("x-accel-buffering")).toBe("no");
    expect(r.headers.get("cache-control")).toBe("no-cache");
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    const first = await reader.read();
    expect(ended).toBe(false);
    expect(dec.decode(first.value)).toContain("Hel");
    release();
    let rest = "";
    for (;;) { const { done, value } = await reader.read(); if (done) break; rest += dec.decode(value); }
    expect(ended).toBe(true);
    expect(rest).toContain("lo");
    expect(rest).toContain("event: done");
  });

  it("streams a large response intact to a slow reader (backpressure)", async () => {
    await edge();
    const chunk = Buffer.alloc(64 * 1024, 7);
    await instance("inst-tok-u1", (f, i) => {
      i.head(f.id, 200, { "content-type": "application/octet-stream" });
      for (let k = 0; k < 160; k++) i.data(f.id, chunk); // 10 MiB
      i.end(f.id);
    });
    const r = await get("/u/api/jobs/blob");
    const reader = r.body!.getReader();
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n < 2 * 1024 * 1024) await new Promise((res) => setTimeout(res, 2));
    }
    expect(n).toBe(160 * 64 * 1024);
  });

  it("ends a cut event stream with stream.interrupted instead of resetting the socket", async () => {
    await edge();
    const inst = await instance("inst-tok-u1", (f, i) => { i.head(f.id, 200, { "content-type": "text/event-stream" }); i.data(f.id, "event: delta\ndata: {\"text\":\"Hi\"}\n\n"); });
    const r = await get("/u/hermes-cloud/sessions/s1/stream", "u1", "d1", { headers: { accept: "text/event-stream" } });
    const reader = r.body!.getReader();
    await reader.read();
    inst.close(); // the tunnel drops while the stream is open
    const dec = new TextDecoder();
    let text = "";
    for (;;) { const c = await reader.read(); if (c.done) break; text += dec.decode(c.value); }
    expect(text).toContain("event: stream.interrupted");
    expect(text).not.toContain("run.failed");
  });

  it("propagates client aborts to the instance as cancel", async () => {
    await edge();
    const inst = await instance("inst-tok-u1", (f, i) => { i.head(f.id, 200, { "content-type": "text/event-stream" }); i.data(f.id, "data: 1\n\n"); });
    const ac = new AbortController();
    const r = await get("/u/api/sessions/s1/chat/stream", "u1", "d1", { method: "POST", signal: ac.signal });
    const reader = r.body!.getReader();
    await reader.read();
    ac.abort();
    const req = inst.received.find((f) => f.t === "req") as { id: string };
    const cancel = await inst.waitFor((f) => f.t === "cancel");
    expect(cancel).toEqual({ t: "cancel", id: req.id });
    await until(() => E.edge.state.inflight.size === 0);
  });

  it("maps instance err frames to 502 and handles CORS preflight", async () => {
    await edge();
    await instance("inst-tok-u1", (f, i) => i.send({ t: "err", id: f.id, message: "boom" }));
    const r = await get("/u/api/sessions", "u1", "d1", { headers: { origin: "https://app.203-0-113-10.example.net" } });
    expect(r.status).toBe(502);
    expect(r.headers.get("access-control-allow-origin")).toBe("https://app.203-0-113-10.example.net");
    const pre = await fetch(`${E.http}/u/api/sessions`, { method: "OPTIONS", headers: { origin: "http://localhost:8081", "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("http://localhost:8081");
    expect(pre.headers.get("access-control-allow-headers")).toContain("authorization");
    const evil = await fetch(`${E.http}/u/api/sessions`, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
    expect(evil.status).toBe(403);
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("rate-limits per user", async () => {
    await edge({ userRatePerSec: 1, userRateBurst: 3 });
    await instance();
    await instance("inst-tok-u2");
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await get("/u/api/sessions")).status);
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes[4]).toBe(429);
    expect((await get("/u/api/sessions", "u2", "d9")).status).toBe(200);
  });
});

describe("wake on request", () => {
  it("holds the request, wakes, broadcasts waking presence, flushes when the tunnel connects", async () => {
    await edge();
    const c = await client();
    const initial = await c.waitFor((f) => f.ch === "presence");
    expect(initial.body.status).toBe("asleep");
    let inst: FakeInstance | null = null;
    control.setOnWake(() => { setTimeout(async () => { inst = await instance(); }, 300); });
    const t0 = Date.now();
    const [r, r2] = await Promise.all([get("/u/api/sessions"), get("/u/v1/models")]);
    expect(r.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r2.headers.get("x-hermes-woke")).not.toBeNull();
    expect(control.calls.some((x) => x.path === "/internal/edge/wake" && x.body.userId === "u1")).toBe(true);
    const woke = Number(r.headers.get("x-hermes-woke"));
    expect(woke).toBeGreaterThanOrEqual(250);
    expect(woke).toBeLessThanOrEqual(Date.now() - t0 + 5);
    expect(c.frames.some((f) => f.ch === "presence" && f.body.status === "waking")).toBe(true);
    await c.waitFor((f) => f.ch === "presence" && f.body.status === "running");
    expect(inst).not.toBeNull();
    await until(() => control.calls.some((x) => x.path === "/internal/edge/tunnel" && x.body.connected === true));
    // Concurrent held requests share one wake.
    expect(control.calls.filter((x) => x.path === "/internal/edge/wake").length).toBe(1);
  });

  it("returns 503 instance_unavailable when the tunnel does not come up in time", async () => {
    await edge({ wakeHoldMs: 400 });
    const t0 = Date.now();
    const [a, b] = await Promise.all([get("/u/api/sessions"), get("/u/v1/models")]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(380);
    for (const r of [a, b]) {
      expect(r.status).toBe(503);
      expect((await r.json()).error.code).toBe("instance_unavailable");
    }
    expect(control.calls.filter((x) => x.path === "/internal/edge/wake").length).toBe(1);
    expect(E.edge.state.held.size).toBe(0);
  });

  it("holds longer for an account whose runner is a computer (it reconnects ~20 s after an app restart), then still 503s", async () => {
    await edge({ wakeHoldMs: 300, deviceWakeHoldMs: 1200 });
    control.setWakeDevice(true);
    const t0 = Date.now();
    const r = await get("/u/api/sessions");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1100); // past the cloud hold (300 ms)
    expect(r.status).toBe(503);
    expect(r.headers.get("retry-after")).toBe("5");
    expect(E.edge.state.held.size).toBe(0);
  });

  it("answers 429 + Retry-After (not a 5xx) when control refuses the wake for capacity", async () => {
    await edge({ wakeHoldMs: 5000 });
    control.setWakeStatus(429);
    const r = await get("/u/api/sessions");
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBeTruthy();
  });

  it("forwards control's Retry-After (the queue ETA) on a capacity 429, clamped to 5..300 s", async () => {
    await edge({ wakeHoldMs: 5000 });
    control.setWakeStatus(429, "75");
    const r = await get("/u/api/sessions");
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("75");
    await new Promise((res) => setTimeout(res, 50));
    control.setWakeStatus(429, "9999");
    expect((await get("/u/api/sessions")).headers.get("retry-after")).toBe("300");
  });

  it("QA-090: refused wakes of a queued instance do not flap presence waking/asleep", async () => {
    await edge({ wakeHoldMs: 5000 });
    const c = await client();
    await c.waitFor((f) => f.ch === "presence");
    const queued = { status: "asleep", lastActiveAt: null, wokeAt: null, image: null, node: null, queue: { position: 1, etaSec: 30, since: "2026-11-09T00:00:00.000Z" } };
    E.bus.publish("hermes:user:u1", JSON.stringify({ ch: "presence", kind: "instance", body: queued }));
    await c.waitFor((f) => f.ch === "presence" && f.body.queue);
    control.setWakeStatus(429, "30");
    const before = c.frames.length;
    for (let i = 0; i < 3; i++) {
      expect((await get("/u/api/sessions")).status).toBe(429);
      E.bus.publish("hermes:user:u1", JSON.stringify({ ch: "presence", kind: "instance", body: queued }));
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(c.frames.slice(before).filter((f) => f.ch === "presence")).toEqual([]);
  });

  it("QA-090: running is announced once per wake, not once per source (edge, control reply, bus)", async () => {
    await edge();
    const c = await client();
    await c.waitFor((f) => f.ch === "presence");
    await instance();
    await until(() => control.calls.some((x) => x.path === "/internal/edge/tunnel" && x.body.connected === true));
    await new Promise((r) => setTimeout(r, 100));
    E.bus.publish("hermes:user:u1", JSON.stringify({ ch: "presence", kind: "instance", body: { status: "running", lastActiveAt: null, wokeAt: "2030-01-01T00:00:00.000Z", image: null, node: null } }));
    await new Promise((r) => setTimeout(r, 100));
    expect(c.frames.filter((f) => f.ch === "presence" && f.body.status === "running").length).toBe(1);
  });

  it("fails held requests fast when control cannot wake", async () => {
    await edge({ wakeHoldMs: 5000 });
    control.setWakeStatus(500);
    const t0 = Date.now();
    const r = await get("/u/api/sessions");
    expect(r.status).toBe(503);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe("client socket", () => {
  it("sends presence on connect, answers ping, reports foreground, forwards bus events", async () => {
    await edge();
    await instance();
    const c = await client();
    const p = await c.waitFor((f) => f.ch === "presence");
    expect(p).toMatchObject({ ch: "presence", kind: "instance", body: { status: "running" } });
    c.send({ ch: "ping", kind: "ping", id: "p1" });
    expect(await c.waitFor((f) => f.ch === "pong")).toEqual({ ch: "pong", kind: "pong", id: "p1" });
    c.send({ ch: "presence", kind: "foreground", body: { foreground: true } });
    const fg = (x: { path: string; body: unknown }) => x.path === "/internal/edge/seen" && (x.body as { foreground?: boolean }).foreground === true;
    await until(() => control.calls.some(fg));
    expect(control.calls.find(fg)!.body).toEqual({ userId: "u1", deviceId: "d1", foreground: true, viewing: null });
    // connecting alone also marks the device seen (paired computers' online dot)
    expect(control.calls.some((x) => x.path === "/internal/edge/seen" && (x.body as { foreground?: boolean }).foreground === false)).toBe(true);
    const other = await client("u2", "d2");
    E.bus.publish("hermes:user:u1", JSON.stringify({ ch: "events", kind: "credential_request", body: { id: "cr1" } }));
    expect(await c.waitFor((f) => f.ch === "events" && f.kind === "credential_request")).toEqual({ ch: "events", kind: "credential_request", body: { id: "cr1" } });
    await new Promise((r) => setTimeout(r, 50));
    expect(other.frames.some((f) => f.ch === "events" && f.kind === "credential_request")).toBe(false);
    E.bus.publish("hermes:user:u1", JSON.stringify({ ch: "presence", kind: "instance", body: { status: "draining", lastActiveAt: null, wokeAt: null, image: null, node: null } }));
    await c.waitFor((f) => f.ch === "presence" && f.body.status === "draining");
  });

  it("TST-sw4-w-004: a socket closes (4004) when the token that opened it expires", async () => {
    await edge();
    await instance();
    const c = new Client();
    await c.open(`${E.ws}/v1/connect`, ["bearer", await token("u1", "d1", { exp: "2s" })]);
    cleanups.push(() => c.close());
    await until(() => !!c.closed, 5000);
    expect(c.closed!.code).toBe(4004);
  });

  it("tells the user's instance that a revoked device is gone (node.revoked)", async () => {
    await edge();
    const inst = await instance();
    const dev = await client("u1", "node-mac");
    await dev.waitFor((f) => f.ch === "presence");
    E.bus.publish("hermes:revocations", "revoke:node-mac");
    const frame = await inst.waitFor((f) => f.t === "hands" && (f as any).frame?.method === "node.revoked");
    expect(frame).toMatchObject({ t: "hands", from: "node-mac", frame: { jsonrpc: "2.0", method: "node.revoked" } });
  });

  it("closes a revoked device's sockets within 5 s and rejects its HTTP and reconnects", async () => {
    await edge();
    await instance();
    const c = await client("u1", "d1");
    const keep = await client("u1", "d2");
    await c.waitFor((f) => f.ch === "presence");
    const t0 = Date.now();
    E.bus.publish("hermes:revocations", "revoke:d1");
    await until(() => !!c.closed, 5000);
    expect(c.closed!.at - t0).toBeLessThan(5000);
    expect(c.closed!.code).toBe(4003);
    expect(keep.closed).toBeNull();
    expect((await get("/u/api/sessions", "u1", "d1")).status).toBe(401);
    expect((await get("/u/api/sessions", "u1", "d2")).status).toBe(200);
    await expect(new Client().open(`${E.ws}/v1/connect`, ["bearer", await token("u1", "d1")])).rejects.toMatchObject({ status: 401 });
  });

  it("an edge that starts after a revocation loads it from control's set, and picks up ones the feed never delivered", async () => {
    await edge();
    await instance();
    E.bus.revokedSet.set("d-old", Date.now() + 60_000);
    E.bus.revokedSet.set("d-stale", Date.now() - 1); // already forgettable: ignored
    const c = await client("u1", "d-old");
    await E.edge.syncRevoked();
    await until(() => !!c.closed, 3000);
    expect(c.closed!.code).toBe(4003);
    expect((await get("/u/api/sessions", "u1", "d-old")).status).toBe(401);
    expect((await get("/u/api/sessions", "u1", "d-stale")).status).toBe(200);
    // A fresh edge (restart) reads the set before it listens.
    const bus2 = new MemoryBus();
    bus2.revokedSet.set("d-old", Date.now() + 60_000);
    const e2 = createEdge({ config: testConfig(control.url), bus: bus2, control: makeControl(control.url, EDGE_SECRET, 2000), log: () => {} });
    const port = await e2.listen(0, "127.0.0.1");
    cleanups.push(() => e2.close());
    expect(e2.state.revoked.has("d-old")).toBe(true);
    await expect(new Client().open(`ws://127.0.0.1:${port}/v1/connect`, ["bearer", await token("u1", "d-old")])).rejects.toMatchObject({ status: 401 });
  });
});

describe("device scope and socket hygiene", () => {
  it("a node token reaches the device channel and only the node's own /u calls; a browser token none; no claim = full", async () => {
    await edge();
    const inst = await instance();
    const as = async (scp: string | undefined, method: string, path: string) =>
      (await fetch(E.http + path, { method, headers: { authorization: `Bearer ${await token("u1", "node-1", { scp })}` } })).status;
    for (const [m, p] of [["POST", "/u/api/sessions"], ["PUT", "/u/hermes-cloud/sessions/s1/meta"], ["GET", "/u/hermes-cloud/sessions/s1/state"],
      ["POST", "/u/hermes-cloud/sessions/s1/messages"], ["POST", "/u/v1/runs/r1/stop"]] as const) expect([m, p, await as("node", m, p)]).toEqual([m, p, 200]);
    for (const [m, p] of [["GET", "/u/api/sessions"], ["DELETE", "/u/api/sessions/s1"], ["GET", "/u/hermes-cloud/files"], ["GET", "/u/hermes-cloud/sessions/s1/messages"],
      ["GET", "/u/hermes-cloud/sessions/s1%2Fx/state"], ["POST", "/u/hermes-cloud/sessions/s1/state"]] as const) expect([m, p, await as("node", m, p)]).toEqual([m, p, 403]);
    const denied = await fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("u1", "node-1", { scp: "node" })}` } });
    expect((await denied.json()).error.code).toBe("device_scope");
    expect(await as("browser", "POST", "/u/api/sessions")).toBe(403);
    expect(await as("something-new", "POST", "/u/api/sessions")).toBe(403);
    expect(await as(undefined, "GET", "/u/api/sessions")).toBe(200); // tokens issued before the claim, and app sessions
    // The device channel is open to scoped tokens: hands frames flow and user events still arrive.
    const dev = new Client();
    await dev.open(`${E.ws}/v1/connect`, ["bearer", await token("u1", "node-1", { scp: "node" })]);
    cleanups.push(() => dev.close());
    await dev.waitFor((f) => f.ch === "presence");
    dev.send({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: 1, method: "node.register", params: {} } });
    expect(await inst.waitFor((f) => f.t === "hands")).toMatchObject({ from: "node-1" });
    E.bus.publish("hermes:user:u1", JSON.stringify({ ch: "events", kind: "approval", body: { id: "a1" } }));
    await dev.waitFor((f) => f.ch === "events");
  });

  it("caps open sockets per device and per user (429), and frees the slot when one closes", async () => {
    await edge({ maxSocketsPerDevice: 2, maxSocketsPerUser: 3 });
    const a = await client("u1", "d1");
    await client("u1", "d1");
    await expect(new Client().open(`${E.ws}/v1/connect`, ["bearer", await token("u1", "d1")])).rejects.toMatchObject({ status: 429 });
    await client("u1", "d2");
    await expect(new Client().open(`${E.ws}/v1/connect`, ["bearer", await token("u1", "d3")])).rejects.toMatchObject({ status: 429 });
    await client("u2", "d9"); // another user is unaffected
    a.close();
    await until(() => (E.edge.state.clientsByUser.get("u1")?.size ?? 0) === 2);
    await client("u1", "d3");
  });

  it("rate-limits failed connect and tunnel credentials per IP; a valid client token still connects", async () => {
    await edge({ authFailPerMin: 3 });
    const bad = () => new Client().open(`${E.ws}/v1/connect`, ["bearer", "nope"]).then(() => 101, (e) => e.status as number);
    expect([await bad(), await bad(), await bad(), await bad()]).toEqual([401, 401, 401, 429]);
    await client("u1", "d1");
    const badTunnel = () => new FakeInstance().connect(E.ws, "wrong").then(() => 101, (e) => e.status as number);
    expect([await badTunnel(), await badTunnel(), await badTunnel(), await badTunnel()]).toEqual([401, 401, 401, 429]);
    const before = control.calls.length;
    expect(await badTunnel()).toBe(429);
    expect(control.calls.length).toBe(before); // refused before the control round trip
  });
});

describe("hands routing", () => {
  it("routes device → instance and instance → device, and errors for offline devices", async () => {
    await edge();
    const inst = await instance();
    const dev = await client("u1", "node-mac");
    const foreign = await client("u2", "node-other");
    await dev.waitFor((f) => f.ch === "presence");

    dev.send({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: 1, method: "node.register", params: { node_id: "node-mac", os: "darwin", caps: ["terminal"], workspaces: [], version: "1" } } });
    const up = await inst.waitFor((f) => f.t === "hands");
    expect(up).toMatchObject({ t: "hands", from: "node-mac", frame: { method: "node.register", id: 1 } });

    inst.send({ t: "hands", to: "node-mac", frame: { jsonrpc: "2.0", id: "c1", method: "tool.invoke", params: { call_id: "c1", tool: "terminal", args: { cmd: "ls" } } } });
    const down = await dev.waitFor((f) => f.ch === "hands");
    expect(down).toEqual({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: "c1", method: "tool.invoke", params: { call_id: "c1", tool: "terminal", args: { cmd: "ls" } } } });

    // Another user's device is never reachable from this instance.
    inst.send({ t: "hands", to: "node-other", frame: { jsonrpc: "2.0", id: "c2", method: "tool.invoke", params: {} } });
    const err = await inst.waitFor((f) => f.t === "hands" && (f as any).frame?.id === "c2");
    expect(err).toMatchObject({ t: "hands", from: "node-other", frame: { jsonrpc: "2.0", id: "c2", error: { code: -32004, message: "device_offline" } } });
    expect(foreign.frames.some((f) => f.ch === "hands")).toBe(false);

    inst.send({ t: "hands", to: "gone", frame: { jsonrpc: "2.0", id: 7, method: "phone.location", params: {} } });
    await inst.waitFor((f) => f.t === "hands" && (f as any).frame?.id === 7 && !!(f as any).frame.error);
  });

  it("tells the instance when a device's last socket closes (so its in-flight call fails now)", async () => {
    await edge();
    const inst = await instance();
    const first = await client("u1", "node-mac");
    const second = await client("u1", "node-mac");
    await first.waitFor((f) => f.ch === "presence");
    first.close();
    await new Promise((r) => setTimeout(r, 150));
    expect(inst.received.some((f) => f.t === "hands" && (f as any).frame?.method === "device.offline")).toBe(false); // another socket is still up
    second.close();
    const off = await inst.waitFor((f) => f.t === "hands" && (f as any).frame?.method === "device.offline");
    expect(off).toMatchObject({ t: "hands", from: "node-mac", frame: { jsonrpc: "2.0", method: "device.offline", params: { deviceId: "node-mac" } } });
  });

  it("answers device requests with instance_unavailable when no tunnel", async () => {
    await edge();
    const dev = await client("u1", "node-mac");
    dev.send({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: 5, method: "node.heartbeat", params: {} } });
    const r = await dev.waitFor((f) => f.ch === "hands");
    expect(r.body).toMatchObject({ id: 5, error: { code: -32003, message: "instance_unavailable" } });
  });
});

describe("tunnels", () => {
  it("replaces an older tunnel for the same user and routes to the new one", async () => {
    await edge();
    const a = await instance("inst-tok-u1", (f, i) => i.reply(f.id, 200, {}, "A"));
    expect(await (await get("/u/health")).text()).toBe("A");
    const b = await instance("inst-tok-u1b", (f, i) => i.reply(f.id, 200, {}, "B"));
    await until(() => a.closeCode !== null);
    expect(a.closeCode).toBe(4001);
    expect(await (await get("/u/health")).text()).toBe("B");
    expect(E.edge.state.tunnels.get("u1")!.instanceId).toBe("i1b");
    expect(E.edge.metrics.tunnelsReplaced).toBe(1);
    b.close();
    await until(() => !E.edge.state.tunnels.has("u1"));
  });

  it("pings the tunnel and drops a dead one; in-flight non-idempotent requests fail with 502", async () => {
    await edge({ tunnelPingMs: 100, tunnelDeadMs: 400 });
    const inst = new FakeInstance(() => { /* never answers */ });
    await inst.connect(E.ws, "inst-tok-u1");
    await new Promise<void>((r) => inst.ws.once("ping", () => r())); // the edge probes a quiet line with a WebSocket ping
    // Stop answering pings at the socket level: pause the instance's socket so nothing is read or sent.
    const pending = get("/u/api/sessions", "u1", "d1", { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    await inst.waitFor((f) => f.t === "req");
    (inst.ws as any)._socket.pause();
    inst.ws.pong = () => {};
    const r = await pending;
    expect(r.status).toBe(502);
    await until(() => !E.edge.state.tunnels.has("u1"), 2000);
    expect(E.edge.metrics.tunnelsDead).toBe(1);
    inst.ws.terminate();
  });

  it("replays an in-flight GET on the next tunnel when the instance goes to sleep", async () => {
    await edge();
    const first = await instance("inst-tok-u1", () => { /* holds the request, never answers */ });
    const pending = get("/u/api/sessions");
    await first.waitFor((f) => f.t === "req");
    first.ws.close(4002, "sleeping"); // instance tunnel drops with the GET in flight
    await until(() => !E.edge.state.tunnels.has("u1"), 2000);
    await instance("inst-tok-u1"); // woke again: default handler answers 200
    const r = await pending;
    expect(r.status).toBe(200);
    expect(E.edge.metrics.requestsReplayed).toBe(1);
  });

  it("QA-123: every response carries HSTS and nosniff (healthz, 404, error envelope)", async () => {
    await edge();
    for (const path of ["/healthz", "/nope", "/metrics", "/u/x"]) {
      const r = await fetch(E.http + path);
      expect(r.headers.get("strict-transport-security"), path).toBe("max-age=31536000; includeSubDomains");
      expect(r.headers.get("x-content-type-options"), path).toBe("nosniff");
    }
  });

  it("serves /healthz and /metrics", async () => {
    await edge();
    await instance();
    // TST-SEC-001: the public probe gets liveness only; counters need the operator key
    const pub = await (await fetch(`${E.http}/healthz`)).json();
    expect(pub).toMatchObject({ ok: true });
    expect(pub.tunnels).toBeUndefined();
    expect((await fetch(`${E.http}/metrics`)).status).toBe(401);
    expect((await fetch(`${E.http}/metrics`, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    const key = { authorization: "Bearer test-edge-shared-secret" };
    const h = await (await fetch(`${E.http}/healthz`, { headers: key })).json();
    expect(h).toMatchObject({ ok: true, tunnels: 1 });
    const m = await (await fetch(`${E.http}/metrics`, { headers: key })).text();
    expect(m).toContain("edge_tunnels 1");
    expect(m).toContain("edge_wake_latency_ms_p95");
  });
});

describe("malformed upgrade", () => {
  it("TST-sw4-w-001: an unparseable request target gets a 400 and the edge keeps serving", async () => {
    await edge();
    const net = await import("node:net");
    const reply = await new Promise<string>((resolve) => {
      const s = net.connect(E.port, "127.0.0.1", () => s.write("GET //[ HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"));
      let buf = ""; s.on("data", (d) => (buf += d)); s.on("close", () => resolve(buf));
    });
    expect(reply).toMatch(/^HTTP\/1.1 400/);
    expect((await fetch(E.http + "/healthz")).status).toBe(200);
  });
});

describe("public link", () => {
  const TOK = "A".repeat(40) + "_-b";
  const FID = "f_abcdefghijklmnopqrst";
  const live = (mime = "application/pdf") => control.links.set(TOK, [200, { linkId: "l1", userId: "u1", fileId: FID, mime, name: "r.pdf", pageUrl: `https://www.test/s/${TOK}` }]);
  const fileReply = (mime: string, disp = "inline") => (f: ReqFrame, i: FakeInstance) => i.reply(f.id, 200, {
    "content-type": mime, "content-disposition": `${f.path.includes("download=1") ? "attachment" : disp}; filename="r"`,
    "cache-control": "private, max-age=31536000, immutable", "x-hermes-file-kind": "pdf", "content-security-policy": "sandbox; default-src 'none'",
  }, "bytes!");
  const linkCalls = () => control.calls.filter((c) => c.path === "/internal/edge/file-link");

  it("streams the owner's file with no credentials forwarded and nothing cacheable", async () => {
    await edge();
    live();
    const inst = await instance("inst-tok-u1", fileReply("application/pdf"));
    const r = await fetch(`${E.http}/s/${TOK}`, { headers: { cookie: "sid=x", authorization: "Bearer stolen", "x-hermes-user": "u2", range: "bytes=0-" } });
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("bytes!");
    const req = (await inst.waitFor((f) => f.t === "req")) as ReqFrame;
    expect(req.path).toBe(`/hermes-cloud/files/${FID}?download=1`);
    expect(req.method).toBe("GET");
    expect(req.headers.authorization).toBeUndefined();
    expect(req.headers.cookie).toBeUndefined();
    expect(req.headers.range).toBe("bytes=0-");
    expect(req.headers["x-hermes-user"]).toBe("u1");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    expect(r.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(r.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(r.headers.get("content-security-policy")).toContain("sandbox");
    expect([...r.headers.keys()].filter((k) => k.startsWith("x-hermes-"))).toEqual([]);
    // Resolved without counting; the open is counted once the body has gone out in full.
    expect(linkCalls()[0]!.body).toEqual({ token: TOK, count: false });
    await until(() => linkCalls().length === 2);
    expect(linkCalls()[1]!.body).toEqual({ token: TOK, count: true });
  });

  it("serves an inline PDF preview without the CSP sandbox (browser PDF viewers need it), keeping the rest", async () => {
    await edge();
    live("application/pdf");
    await instance("inst-tok-u1", fileReply("application/pdf"));
    const pdf = await fetch(`${E.http}/s/${TOK}?inline=1`);
    expect(pdf.headers.get("content-disposition")).toMatch(/^inline/);
    expect(pdf.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(pdf.headers.get("x-content-type-options")).toBe("nosniff");
    await pdf.arrayBuffer();
    const dl = await fetch(`${E.http}/s/${TOK}`);
    expect(dl.headers.get("content-security-policy")).toContain("sandbox");
    await dl.arrayBuffer();
  });

  it("previews inline only for safe types, never html/svg", async () => {
    await edge();
    live("image/png");
    await instance("inst-tok-u1", fileReply("image/png"));
    const png = await fetch(`${E.http}/s/${TOK}?inline=1`);
    expect(png.headers.get("content-disposition")).toMatch(/^inline/);
    live("text/html");
    E.edge.state.tunnels.get("u1")!.close(1000, "swap");
    await until(() => !E.edge.state.tunnels.has("u1"));
    await instance("inst-tok-u1", fileReply("text/html"));
    const html = await fetch(`${E.http}/s/${TOK}?inline=1`);
    expect(html.headers.get("content-disposition")).toMatch(/^attachment/);
  });

  it("never renders what the sandbox sends without a disposition (its own HTML on our origin)", async () => {
    await edge();
    live("text/html");
    await instance("inst-tok-u1", (f, i) => i.reply(f.id, 200, { "content-type": "text/html" }, "<script>alert(1)</script>"));
    for (const q of ["", "?inline=1"]) {
      const r = await fetch(`${E.http}/s/${TOK}${q}`);
      expect(r.headers.get("content-disposition")).toBe("attachment");
      expect(r.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
      await r.arrayBuffer();
    }
  });

  it("sends browsers to the page when the link expired or stopped, JSON otherwise", async () => {
    await edge();
    control.links.set(TOK, [410, { error: { code: "expired", message: "This link has expired.", details: { pageUrl: `https://www.test/s/${TOK}` } } }]);
    const page = await fetch(`${E.http}/s/${TOK}`, { redirect: "manual", headers: { accept: "text/html,application/xhtml+xml" } });
    expect(page.status).toBe(303);
    expect(page.headers.get("location")).toBe(`https://www.test/s/${TOK}`);
    const api = await fetch(`${E.http}/s/${TOK}`);
    expect(api.status).toBe(410);
    expect((await api.json()).error.code).toBe("expired");
    expect(E.edge.metrics.wakes).toBe(0);
  });

  it("maps a file deleted on the instance to a stopped link", async () => {
    await edge();
    live();
    await instance("inst-tok-u1", (f, i) => i.reply(f.id, 404, { "content-type": "application/json" }, JSON.stringify({ error: { code: "not_found" } })));
    const r = await fetch(`${E.http}/s/${TOK}`);
    expect(r.status).toBe(410);
    expect((await r.json()).error.code).toBe("revoked");
    await new Promise((d) => setTimeout(d, 50));
    expect(linkCalls().every((c) => c.body.count === false)).toBe(true); // a failed download is not an open
  });

  it("malformed tokens 404 without a control call; other methods 405; ranges, previews and HEAD don't count", async () => {
    await edge();
    live();
    await instance("inst-tok-u1", fileReply("application/pdf"));
    expect((await fetch(`${E.http}/s/short`)).status).toBe(404);
    expect((await fetch(`${E.http}/s/${TOK}x`)).status).toBe(404);
    expect(linkCalls()).toHaveLength(0);
    expect((await fetch(`${E.http}/s/${TOK}`, { method: "POST" })).status).toBe(405);
    expect(linkCalls()).toHaveLength(0);
    await (await fetch(`${E.http}/s/${TOK}`, { headers: { range: "bytes=100-" } })).text();
    await fetch(`${E.http}/s/${TOK}`, { method: "HEAD" });
    await (await fetch(`${E.http}/s/${TOK}/thumb`)).text();
    await (await fetch(`${E.http}/s/${TOK}?inline=1`)).text();
    await new Promise((d) => setTimeout(d, 50));
    expect(linkCalls()).toHaveLength(4);
    expect(linkCalls().every((c) => c.body.count === false)).toBe(true);
  });

  it("rate limits per IP", async () => {
    await edge({ publicRatePerMin: 3 });
    live();
    await instance("inst-tok-u1", fileReply("application/pdf"));
    const codes: number[] = [];
    for (let n = 0; n < 5; n++) { const r = await fetch(`${E.http}/s/${TOK}`); codes.push(r.status); await r.arrayBuffer(); }
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes.at(-1)).toBe(429);
    const m = await (await fetch(`${E.http}/metrics`, { headers: { authorization: "Bearer test-edge-shared-secret" } })).text();
    expect(m).toContain("edge_public_link_requests_total 5");
  });
});

describe("signed media url", () => {
  const FID = "f_abcdefghijklmnopqrst";
  const mint = async (path: string, userId = "u1", init: RequestInit = {}) =>
    get("/u/edge/media-url", userId, "d1", { method: "POST", body: JSON.stringify({ path }), headers: { "content-type": "application/json" }, ...init });

  it("mints a URL for one file of the signed-in user and serves it with Range and no credentials", async () => {
    await edge();
    const inst = await instance("inst-tok-u1", (f, i) => i.reply(f.id, 206, {
      "content-type": "video/mp4", "content-range": "bytes 0-5/100", "x-hermes-file-kind": "video", "set-cookie": "a=b",
    }, "bytes!"));
    const r = await mint(`/hermes-cloud/files/${FID}`);
    expect(r.status).toBe(200);
    const { url, expiresAt } = await r.json() as { url: string; expiresAt: string };
    expect(url).toMatch(/^\/m\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(5 * 3600 * 1000);
    const v = await fetch(E.http + url, { headers: { range: "bytes=0-5", cookie: "sid=x", authorization: "Bearer stolen" } });
    expect(v.status).toBe(206);
    expect(await v.text()).toBe("bytes!");
    expect(v.headers.get("content-range")).toBe("bytes 0-5/100");
    expect(v.headers.get("cache-control")).toBe("no-store");
    expect(v.headers.get("set-cookie")).toBeNull();
    expect([...v.headers.keys()].filter((k) => k.startsWith("x-hermes-"))).toEqual([]);
    const req = (await inst.waitFor((f) => f.t === "req")) as ReqFrame;
    expect(req.path).toBe(`/hermes-cloud/files/${FID}`);
    expect(req.headers.range).toBe("bytes=0-5");
    expect(req.headers.authorization).toBeUndefined();
    expect(req.headers.cookie).toBeUndefined();
    expect(req.headers["x-hermes-user"]).toBe("u1");
    expect((await fetch(E.http + url, { method: "POST" })).status).toBe(405);
  });

  it("plays media inline but never renders HTML from the sandbox", async () => {
    await edge();
    let type = "video/mp4";
    await instance("inst-tok-u1", (f, i) => i.reply(f.id, 200, { "content-type": type, "content-disposition": "inline" }, "x"));
    const { url } = await (await mint(`/hermes-cloud/files/${FID}`)).json() as { url: string };
    const video = await fetch(E.http + url);
    expect(video.headers.get("content-disposition")).toBe("inline");
    expect(video.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    await video.arrayBuffer();
    for (type of ["text/html", "image/svg+xml", "application/xhtml+xml"]) {
      const r = await fetch(E.http + url);
      expect(r.headers.get("content-disposition")).toBe("attachment");
      expect(r.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
      await r.arrayBuffer();
    }
  });

  it("signs only file bytes and download streams, and rejects tampered or foreign tokens", async () => {
    await edge();
    await instance();
    expect((await mint("/hermes-cloud/files/media/m_0123456789abcdef")).status).toBe(400);
    expect((await mint("/api/sessions")).status).toBe(400);
    expect((await mint(`/hermes-cloud/files/${FID}/thumb`)).status).toBe(400);
    expect((await mint(`/hermes-cloud/files/${FID}`, "u1", { method: "GET", body: undefined })).status).toBe(405);
    expect((await fetch(`${E.http}/u/edge/media-url`, { method: "POST", body: "{}" })).status).toBe(401);
    const ok = await mint("/hermes-cloud/files/media/m_0123456789/stream");
    expect(ok.status).toBe(200);
    const { url } = await ok.json() as { url: string };
    const [payload, mac] = url.slice(3).split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, "base64url").toString()), u: "u2" })).toString("base64url");
    expect((await fetch(`${E.http}/m/${forged}.${mac}`)).status).toBe(403);
    expect((await fetch(`${E.http}/m/${payload}.${"A".repeat(43)}`)).status).toBe(403);
  });
});
