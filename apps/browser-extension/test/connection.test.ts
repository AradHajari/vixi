import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSE_NO_PONG, Connection, MAX_FRAME_BYTES, tooBig, type WsCtor } from "../src/background/connection";
import { Dispatcher } from "../src/background/hnp";
import { FakeWebSocket, flush } from "./helpers";

const params = () => ({ node_id: "dev-1", name: "Chrome on Mac", os: "chrome", caps: ["browser", "browser.chrome"], workspaces: [], version: "0.1.0", coders: {}, policy: {} });

function setup(heartbeatMs = 20_000, maxPerSec = 40) {
  const dispatcher = new Dispatcher({
    tools: { "browser.tabs": async () => ({ browser: "chrome", tabs: [] }) },
    registerParams: params,
    notify: (m, p) => conn.notify(m, p),
  });
  const events: string[] = [];
  const conn: Connection = new Connection("wss://edge.test/v1/connect", "tok-123", dispatcher, params, {
    onPresence: (s) => events.push(`presence:${s}`),
    onRegistered: () => events.push("registered"),
    onRegisterFailed: (c) => events.push(`register_failed:${String(c)}`),
  }, FakeWebSocket as unknown as WsCtor, heartbeatMs, maxPerSec);
  return { conn, events, ws: () => FakeWebSocket.last() };
}

describe("Connection", () => {
  beforeEach(() => FakeWebSocket.reset());
  afterEach(() => vi.useRealTimers());

  it("sends the token in the bearer subprotocol and registers on open", async () => {
    const { conn, ws } = setup();
    await conn.opened;
    expect(ws().url).toBe("wss://edge.test/v1/connect");
    expect(ws().protocols).toEqual(["bearer", "tok-123"]);
    const reg = ws().rpcs().find((b) => b.method === "node.register")!;
    expect(reg).toMatchObject({ jsonrpc: "2.0", method: "node.register", params: params() });
    expect(ws().sent[0]).toMatchObject({ ch: "hands", kind: "rpc" });
  });

  it("re-registers when presence turns running after an instance_unavailable error", async () => {
    const { conn, events, ws } = setup();
    await conn.opened;
    const first = ws().rpcs().find((b) => b.method === "node.register")!;
    ws().receive({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: first.id, error: { code: -32003, message: "instance_unavailable" } } });
    await flush();
    expect(conn.registered).toBe(false);
    ws().receive({ ch: "presence", kind: "instance", body: { status: "sleeping" } });
    ws().receive({ ch: "presence", kind: "instance", body: { status: "running", lastActiveAt: null } });
    await flush();
    const regs = ws().rpcs().filter((b) => b.method === "node.register");
    expect(regs).toHaveLength(2);
    ws().receive({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: regs[1]!.id, result: { ok: true } } });
    await flush();
    expect(conn.registered).toBe(true);
    expect(events).toEqual(["register_failed:-32003", "presence:sleeping", "presence:running", "registered"]);
  });

  it("accepts presence bodies that use `state` instead of `status`", async () => {
    const { conn, ws } = setup();
    await conn.opened;
    ws().receive({ ch: "presence", kind: "instance", body: { state: "running" } });
    expect(conn.instanceStatus).toBe("running");
  });

  it("serves tool.invoke over hands and answers with the same id", async () => {
    const { conn, ws } = setup();
    await conn.opened;
    ws().receive({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: "i-1", method: "tool.invoke", params: { call_id: "c1", tool: "browser.tabs", args: {}, timeout_s: 5 } } });
    await flush();
    const resp = ws().rpcs().find((b) => b.id === "i-1");
    expect(resp).toEqual({ jsonrpc: "2.0", id: "i-1", result: { call_id: "c1", ok: true, result: { browser: "chrome", tabs: [] }, truncated: false } });
  });

  it("sends a tool.result notification for notification invokes", async () => {
    const { conn, ws } = setup();
    await conn.opened;
    ws().receive({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", method: "tool.invoke", params: { call_id: "n1", tool: "browser.tabs" } } });
    await flush();
    expect(ws().rpcs().find((b) => b.method === "tool.result")).toMatchObject({ params: { call_id: "n1", ok: true } });
  });

  it("heartbeats every 20 s with node.heartbeat and a ping frame", async () => {
    vi.useFakeTimers();
    const { conn, ws } = setup();
    await vi.advanceTimersByTimeAsync(0);
    await conn.opened;
    const before = ws().sent.length;
    await vi.advanceTimersByTimeAsync(20_000);
    const after = ws().sent.slice(before) as Array<{ ch: string; body?: { method?: string; params?: unknown } }>;
    expect(after.find((f) => f.body?.method === "node.heartbeat")?.body?.params).toEqual({ node_id: "dev-1", running: 0, calls: [] });
    expect(after.some((f) => f.ch === "ping")).toBe(true);
    conn.close();
  });

  it("a missing pong for two beats closes the socket (half-open line), so the node reconnects", async () => {
    vi.useFakeTimers();
    const { conn, ws } = setup();
    await vi.advanceTimersByTimeAsync(0);
    await conn.opened;
    let closed: unknown = null;
    void conn.closed.then((i) => { closed = i; });
    await vi.advanceTimersByTimeAsync(20_000); // first ping
    ws().receive({ ch: "pong", kind: "pong" });
    await vi.advanceTimersByTimeAsync(20_000); // answered: still fine, second ping goes out
    expect(closed).toBeNull();
    await vi.advanceTimersByTimeAsync(20_000); // one beat without a pong: wait
    expect(closed).toBeNull();
    await vi.advanceTimersByTimeAsync(20_000); // two beats: dead
    expect(closed).toEqual({ code: CLOSE_NO_PONG, reason: "no pong", opened: true });
    expect(conn.isOpen).toBe(false);
    expect(ws().closedWith?.code).toBe(CLOSE_NO_PONG);
  });

  it("measures frames in UTF-8 bytes, not UTF-16 units", () => {
    expect(tooBig("a".repeat(MAX_FRAME_BYTES))).toBe(false);
    expect(tooBig("é".repeat(MAX_FRAME_BYTES / 2 + 1))).toBe(true); // 2 bytes each, half the units
    expect(tooBig("字".repeat(400_000))).toBe(true); // 1.2 MB on the wire, 400 k units
    expect(tooBig("字".repeat(300_000))).toBe(false);
  });

  it("hands a result that finished after the socket closed to its owner instead of dropping it", async () => {
    let release!: (v: unknown) => void;
    const lost: Array<[Record<string, unknown>, Record<string, unknown>]> = [];
    const dispatcher = new Dispatcher({ tools: { "browser.slow": () => new Promise((r) => { release = r; }) }, registerParams: params, notify: () => undefined });
    const conn = new Connection("wss://edge.test/v1/connect", "tok", dispatcher, params, { onUndelivered: (q, r) => lost.push([q, r]) }, FakeWebSocket as unknown as WsCtor);
    await conn.opened;
    const ws = FakeWebSocket.last();
    ws.receive({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: "i-9", method: "tool.invoke", params: { call_id: "c9", tool: "browser.slow" } } });
    await flush();
    ws.serverClose(1006);
    await conn.closed;
    expect(dispatcher.running.has("c9")).toBe(true); // a drop does not cancel the call
    release({ done: true });
    await flush();
    expect(lost).toHaveLength(1);
    expect(lost[0]![1]).toMatchObject({ id: "i-9", result: { call_id: "c9", ok: true, result: { done: true } } });
  });

  it("rate-limits outgoing frames", async () => {
    vi.useFakeTimers();
    const { conn, ws } = setup(60_000, 5);
    await vi.advanceTimersByTimeAsync(0);
    await conn.opened;
    const base = ws().sent.length; // node.register
    for (let i = 0; i < 10; i++) conn.notify("x", { i });
    expect(ws().sent.length - base).toBe(5 - base);
    await vi.advanceTimersByTimeAsync(1010);
    expect(ws().sent.length).toBe(10); // 5 more in the next second
    await vi.advanceTimersByTimeAsync(1010);
    expect(ws().sent.length).toBe(base + 10);
    conn.close();
  });

  it("reports close codes and whether the socket ever opened", async () => {
    FakeWebSocket.autoOpen = false;
    const { conn, ws } = setup();
    ws().serverClose(1006);
    await expect(conn.opened).rejects.toThrow();
    expect(await conn.closed).toEqual({ code: 1006, reason: "", opened: false });
    FakeWebSocket.autoOpen = true;
    const b = setup();
    await b.conn.opened;
    b.ws().serverClose(4003, "revoked");
    expect(await b.conn.closed).toEqual({ code: 4003, reason: "revoked", opened: true });
  });
});
