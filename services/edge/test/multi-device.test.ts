// Multi-device fix batch: in-band re-auth (contract A), device presence (C), `viewing` (D), per-stream back-pressure,
// socket open/close logs + close-code counters + connId, and event streams counted apart from ordinary requests.
import net from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClientFrame } from "@hermes/protocol";
import { InflightCounter } from "../src/inflight.ts";
import { createDevicePresence, MemoryPresenceStore } from "../src/presence.ts";
import { Client, FakeInstance, fakeControl, startEdge, token, until, type FakeControl } from "./helpers.ts";

let control: FakeControl;
let E: Awaited<ReturnType<typeof startEdge>>;
const cleanups: Array<() => unknown> = [];

beforeEach(async () => {
  control = await fakeControl();
  control.tokens.set("inst-tok-u1", { userId: "u1", instanceId: "i1" });
});
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  await E?.edge.close();
  await control.close();
});

async function edge(over = {}) { E = await startEdge(control, over); return E; }
async function instance(onReq?: ConstructorParameters<typeof FakeInstance>[0]) {
  const i = new FakeInstance(onReq);
  await i.connect(E.ws, "inst-tok-u1");
  cleanups.push(() => i.close());
  return i;
}
async function client(userId = "u1", deviceId = "d1", exp?: string) {
  const c = new Client();
  await c.open(`${E.ws}/v1/connect`, ["bearer", await token(userId, deviceId, exp ? { exp } : {})]);
  cleanups.push(() => c.close());
  return c;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("contract A: auth frame", () => {
  it("a fresh token for the same user and device moves the expiry, so the socket outlives its first token", async () => {
    await edge();
    const c = await client("u1", "d1", "2s");
    c.send({ ch: "auth", kind: "token", body: { token: await token("u1", "d1", { exp: "15m" }) } });
    const ok = await c.waitFor((f) => f.ch === "auth");
    expect(ClientFrame.safeParse(ok).success).toBe(true);
    expect(ok.kind).toBe("ok");
    expect(ok.body.exp).toBeGreaterThan(Date.now() / 1000 + 800);
    await sleep(2600);
    expect(c.closed).toBeNull();
    c.send({ ch: "ping", kind: "ping", id: "still" });
    expect(await c.waitFor((f) => f.ch === "pong")).toMatchObject({ id: "still" });
  });

  it("refuses another user's, another device's, a bad or a non-access token and keeps the old expiry (4004)", async () => {
    await edge();
    const c = await client("u1", "d1", "2s");
    const bad = [
      await token("u2", "d1"), await token("u1", "d2"), "garbage-garbage", await token("u1", "d1", { typ: "refresh" }),
      await token("u1", "d1", { secret: "wrong-secret-wrong-secret-wrong!" }),
    ];
    for (const [i, tok] of bad.entries()) c.send({ ch: "auth", id: `a${i}`, kind: "token", body: { token: tok } });
    c.send({ ch: "auth", id: "nobody", kind: "token" });
    c.send({ ch: "auth", id: "kind", kind: "nope", body: { token: await token("u1", "d1") } });
    for (const id of ["a0", "a1", "a2", "a3", "a4", "nobody", "kind"]) {
      expect(await c.waitFor((f) => f.ch === "auth" && f.id === id)).toEqual({ ch: "auth", id, kind: "error", body: { code: "invalid" } });
    }
    await until(() => !!c.closed, 5000);
    expect(c.closed!.code).toBe(4004);
  });

  it("refuses a revoked device and never shortens the expiry with an older token", async () => {
    await edge();
    const c = await client("u1", "d1", "10m");
    c.send({ ch: "auth", id: "older", kind: "token", body: { token: await token("u1", "d1", { exp: "1m" }) } });
    const older = await c.waitFor((f) => f.ch === "auth" && f.id === "older");
    expect(older.kind).toBe("ok");
    expect(older.body.exp).toBeGreaterThan(Date.now() / 1000 + 500); // still the 10-minute expiry
    E.edge.state.revoked.set("d1", Date.now() + 60_000);
    c.send({ ch: "auth", id: "rev", kind: "token", body: { token: await token("u1", "d1") } });
    expect((await c.waitFor((f) => f.ch === "auth" && f.id === "rev")).kind).toBe("error");
  });
});

describe("contract C: device presence", () => {
  const presenceOf = (c: Client, deviceId: string) => c.frames.filter((f) => f.ch === "events" && f.kind === "device.presence" && f.body.deviceId === deviceId);

  it("announces a device's first socket, keeps a Redis online key, and debounces the offline notice", async () => {
    await edge({ presenceDebounceMs: 300 });
    const phone = await client("u1", "phone");
    const stranger = await client("u2", "other");
    const mac = await client("u1", "mac");
    const on = await phone.waitFor((f) => f.kind === "device.presence" && f.body.deviceId === "mac");
    expect(ClientFrame.safeParse(on).success).toBe(true);
    expect(on.body).toMatchObject({ deviceId: "mac", online: true });
    expect(Number.isNaN(Date.parse(on.body.at))).toBe(false);
    expect(E.presenceStore.keys.has("hermes:online:mac")).toBe(true);
    expect(E.presenceStore.keys.has("hermes:online:_edge")).toBe(true);

    // A second socket of the same device is not a new arrival; a reconnect inside the debounce is silent.
    const mac2 = await client("u1", "mac");
    mac.close(); mac2.close();
    await until(() => !E.edge.state.clientsByDevice.has("mac"));
    const mac3 = await client("u1", "mac");
    await sleep(500);
    expect(presenceOf(phone, "mac").map((f) => f.body.online)).toEqual([true]);
    expect(E.presenceStore.keys.has("hermes:online:mac")).toBe(true);

    // Gone for longer than the debounce: one offline notice, key deleted.
    const closedAt = Date.now();
    mac3.close();
    const off = await phone.waitFor((f) => f.kind === "device.presence" && f.body.deviceId === "mac" && f.body.online === false);
    expect(Date.now() - closedAt).toBeGreaterThanOrEqual(250);
    expect(off.body.online).toBe(false);
    expect(E.presenceStore.keys.has("hermes:online:mac")).toBe(false);
    expect(stranger.frames.some((f) => f.kind === "device.presence" && f.body.deviceId === "mac")).toBe(false);
  });

  it("the instance still hears device.offline at once (not debounced)", async () => {
    await edge({ presenceDebounceMs: 5_000 });
    const inst = await instance();
    const mac = await client("u1", "mac");
    await mac.waitFor((f) => f.ch === "presence");
    mac.close();
    const off = await inst.waitFor((f) => f.t === "hands" && (f as any).frame?.method === "device.offline", 1000);
    expect(off).toMatchObject({ from: "mac" });
  });

  it("the beat refreshes the keys of connected devices and the edge marker; a failing store only warns", async () => {
    const store = new MemoryPresenceStore();
    const sent: any[] = [];
    const p = createDevicePresence({ prefix: "px", store, broadcast: (u, f) => sent.push([u, f]), warn: () => {}, debounceMs: 10 });
    p.opened("u1", "a");
    store.keys.clear();
    p.beat(["a"]);
    expect([...store.keys.keys()].sort()).toEqual(["px:online:_edge", "px:online:a"]);
    expect(sent).toHaveLength(1);
    const warns: string[] = [];
    const broken = createDevicePresence({ prefix: "px", store: { set: async () => { throw new Error("down"); }, del: async () => { throw new Error("down"); }, close: async () => {} }, broadcast: (u, f) => sent.push([u, f]), warn: (m) => warns.push(m), debounceMs: 10 });
    broken.opened("u1", "b");
    broken.closed("u1", "b");
    await sleep(60);
    expect(sent.map((x) => x[1].body.online)).toEqual([true, true, false]);
    expect(warns.length).toBeGreaterThan(0);
    await p.close(); await broken.close();
  });
});

describe("contract D: viewing", () => {
  it("forwards the chat on screen with the foreground frame; background or no chat forwards null; the connect beat sends none", async () => {
    await edge();
    const c = await client();
    await c.waitFor((f) => f.ch === "presence");
    const seen = () => control.calls.filter((x) => x.path === "/internal/edge/seen").map((x) => x.body);
    await until(() => seen().length === 1);
    expect(seen()[0]).toEqual({ userId: "u1", deviceId: "d1", foreground: false }); // connect: no `viewing` key at all
    c.send({ ch: "presence", kind: "foreground", body: { foreground: true, viewing: "sess_1" } });
    await until(() => seen().length === 2);
    expect(seen()[1]).toEqual({ userId: "u1", deviceId: "d1", foreground: true, viewing: "sess_1" });
    c.send({ ch: "presence", kind: "foreground", body: { foreground: true, viewing: null } });
    await until(() => seen().length === 3);
    expect(seen()[2]).toEqual({ userId: "u1", deviceId: "d1", foreground: true, viewing: null });
    c.send({ ch: "presence", kind: "foreground", body: { foreground: false, viewing: "sess_1" } });
    await until(() => seen().length === 4);
    expect(seen()[3]).toEqual({ userId: "u1", deviceId: "d1", foreground: false, viewing: null });
  });
});

describe("per-stream back-pressure", () => {
  /** A client that sends a request and then never reads the response. */
  async function deafRequest(path: string) {
    const sock = net.connect(E.port, "127.0.0.1");
    await new Promise<void>((r) => sock.once("connect", () => r()));
    sock.pause();
    sock.write(`GET ${path} HTTP/1.1\r\nHost: edge\r\nAuthorization: Bearer ${await token("u1", "d1")}\r\nAccept: text/event-stream\r\n\r\n`);
    cleanups.push(() => sock.destroy());
    return sock;
  }

  it("a backed-up event stream does not delay a hands frame, and is cancelled on its own when the client takes nothing", async () => {
    await edge({ streamStallMs: 600, streamBufferLimit: 256 * 1024 * 1024 });
    const chunk = Buffer.alloc(64 * 1024, 0x61);
    let streamId = "";
    const inst = await instance((f, i) => {
      if (f.path.includes("/stream")) {
        streamId = f.id;
        i.head(f.id, 200, { "content-type": "text/event-stream" });
        for (let k = 0; k < 8 * 16; k++) i.data(f.id, chunk); // 8 MiB into a client that reads nothing
        return;
      }
      i.reply(f.id, 200, { "content-type": "application/json" }, "{}");
    });
    const mac = await client("u1", "mac");
    await mac.waitFor((f) => f.ch === "presence");
    await deafRequest("/u/api/sessions/s1/chat/stream");
    await until(() => !!streamId);
    const t0 = Date.now();
    inst.send({ t: "hands", to: "mac", frame: { jsonrpc: "2.0", id: "c1", method: "tool.invoke", params: { call_id: "c1" } } });
    await mac.waitFor((f) => f.ch === "hands" && f.body.id === "c1", 5000);
    // The tunnel was never throttled for the event stream, and device -> instance still flows too.
    expect(E.edge.state.tunnels.get("u1")!.throttled).toBe(false);
    mac.send({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: "c1", result: { ok: true } } });
    await inst.waitFor((f) => f.t === "hands" && (f as any).frame?.result?.ok === true, 5000);
    expect(Date.now() - t0).toBeLessThan(5000); // the old tunnel-wide pause held hands for up to 30 s
    // An ordinary request of the same user is served while the stream is backed up.
    const r = await fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("u1", "d1")}` } });
    expect(r.status).toBe(200);
    // Only that stream is cancelled once it has taken nothing for streamStallMs.
    const cancel = await inst.waitFor((f) => f.t === "cancel", 8000);
    expect(cancel).toEqual({ t: "cancel", id: streamId });
    expect(E.edge.metrics.streamsStalled).toBe(1);
    expect(E.edge.state.tunnels.get("u1")!.closed).toBe(false);
  });

  it("a large download to a slow but reading client still arrives whole", async () => {
    await edge({ streamStallMs: 400, streamBufferLimit: 8 * 1024 * 1024 });
    const chunk = Buffer.alloc(64 * 1024, 7);
    await instance((f, i) => {
      i.head(f.id, 200, { "content-type": "application/octet-stream" });
      for (let k = 0; k < 320; k++) i.data(f.id, chunk); // 20 MiB, more than the per-stream buffer limit
      i.end(f.id);
    });
    const r = await fetch(`${E.http}/u/api/jobs/blob`, { headers: { authorization: `Bearer ${await token("u1", "d1")}` } });
    const reader = r.body!.getReader();
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n < 6 * 1024 * 1024) await sleep(3);
    }
    expect(n).toBe(320 * 64 * 1024);
  });
});

describe("observability", () => {
  it("logs every socket open and close with a connId the client also gets, and counts closes by code", async () => {
    await edge();
    const c = await client("u1", "d1");
    const p = await c.waitFor((f) => f.ch === "presence" && f.kind === "instance");
    expect(p.body.connId).toMatch(/^[A-Za-z0-9_-]{8}$/);
    const open = E.logs.find((l) => l.msg === "client_socket_open")!;
    expect(open.fields).toMatchObject({ userId: "u1", deviceId: "d1", connId: p.body.connId });
    c.ws.close(1000, "bye");
    await until(() => E.logs.some((l) => l.msg === "client_socket_close"));
    const close = E.logs.find((l) => l.msg === "client_socket_close")!;
    expect(close.fields).toMatchObject({ userId: "u1", deviceId: "d1", connId: p.body.connId, code: 1000, reason: "bye" });
    expect(close.fields!.lifetimeMs).toBeGreaterThanOrEqual(0);
    const expiring = await client("u1", "d2", "1s");
    await until(() => !!expiring.closed, 4000);
    await until(() => E.logs.filter((l) => l.msg === "client_socket_close").length === 2);
    const m = await (await fetch(`${E.http}/metrics`, { headers: { authorization: "Bearer test-edge-shared-secret" } })).text();
    expect(m).toContain('edge_sockets_closed_total{code="1000"} 1');
    expect(m).toContain('edge_sockets_closed_total{code="4004"} 1');
    expect(m).toContain("edge_inflight_streams 0");
  });
});

describe("in-flight caps", () => {
  it("event streams have their own cap, so open streams do not cause 429s on ordinary requests", async () => {
    await edge({ userMaxInflight: 2, userMaxStreams: 3 });
    await instance((f, i) => {
      if (f.path.includes("/stream")) { i.head(f.id, 200, { "content-type": "text/event-stream" }); i.data(f.id, "event: hi\ndata: {}\n\n"); return; }
      i.reply(f.id, 200, { "content-type": "application/json" }, "{}");
    });
    const auth = { authorization: `Bearer ${await token("u1", "d1")}` };
    const aborts: AbortController[] = [];
    const open = async () => {
      const ac = new AbortController(); aborts.push(ac);
      const r = await fetch(`${E.http}/u/api/sessions/s1/chat/stream`, { headers: auth, signal: ac.signal });
      expect(r.status).toBe(200);
      await r.body!.getReader().read();
    };
    cleanups.push(() => aborts.forEach((a) => a.abort()));
    await open(); await open(); await open();
    expect(E.edge.state.streams.get("u1")).toBe(3);
    expect(E.edge.state.inflight.get("u1")).toBeUndefined();
    for (let k = 0; k < 4; k++) expect((await fetch(`${E.http}/u/api/sessions`, { headers: auth })).status).toBe(200);
    // Past the stream cap a stream keeps an ordinary slot (it is never refused after reaching the instance).
    await open();
    expect(E.edge.state.streams.get("u1")).toBe(3);
    expect(E.edge.state.inflight.get("u1")).toBe(1);
    aborts.forEach((a) => a.abort());
    await until(() => E.edge.state.streams.size === 0 && E.edge.state.inflight.size === 0);
  });

  it("InflightCounter: cap on requests, move to the stream bucket, release on close", () => {
    const handlers = new Map<object, () => void>();
    const res = () => { const r = { destroyed: false, once: (_e: string, f: () => void) => { handlers.set(r, f); } }; return r as any; };
    const c = new InflightCounter(2, 1);
    const a = res(), b = res(), d = res();
    expect(c.take("u", a)).toBe(true);
    expect(c.take("u", b)).toBe(true);
    expect(c.take("u", d)).toBe(false);
    c.markStream("u", a); c.markStream("u", a);
    expect([c.requests.get("u"), c.streams.get("u")]).toEqual([1, 1]);
    c.markStream("u", b); // stream bucket full: stays a request
    expect([c.requests.get("u"), c.streams.get("u")]).toEqual([1, 1]);
    expect(c.take("u", d)).toBe(true); // the moved stream freed a request slot
    handlers.get(a)!(); handlers.get(b)!(); handlers.get(d)!();
    expect([c.requests.size, c.streams.size]).toEqual([0, 0]);
  });
});
