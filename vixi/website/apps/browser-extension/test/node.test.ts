import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WsCtor } from "../src/background/connection";
import type { ToolFn } from "../src/background/hnp";
import { BrowserNode, type Badge } from "../src/background/node";
import { memoryKV } from "../src/background/store";
import { FakeWebSocket, fakeFetch, flush, jwt } from "./helpers";

const SITE = "https://tavix.dev";
const DEVICE = "00000000-0000-4000-8000-0000000000aa";

async function until(cond: () => boolean, ms = 2000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

interface Opts {
  approveAfter?: number;
  tabTitle?: (tab: string | number) => Promise<string | null>;
  refresh?: () => { status?: number; json?: unknown };
  tools?: Record<string, ToolFn>;
  heartbeatMs?: number;
  graceMs?: number;
  minBackoffMs?: number;
  autoPair?: boolean;
  connectTimeoutMs?: number;
  probeMs?: number;
  fetchFails?: () => boolean;
  poll?: (n: number) => unknown;
}

const invoke = (id: number, callId: string, tool: string) =>
  ({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id, method: "tool.invoke", params: { call_id: callId, tool } } });

/** Answers the socket's latest node.register, as the instance does. */
function answerRegister(ws: FakeWebSocket) {
  const reg = ws.rpcs().filter((b) => b.method === "node.register").pop()!;
  ws.receive({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: reg.id, result: { ok: true } } });
  return reg;
}

/** Every node a test made; they are disconnected after it, so a leftover node's reconnects never land in the next test. */
const live: BrowserNode[] = [];

function setup(opts: Opts = {}) {
  let polls = 0;
  const now = () => Date.now();
  const exp = () => Math.floor(Date.now() / 1000) + 900;
  const ff = fakeFetch({
    "GET /config.json": () => ({ json: { apiUrl: "https://api.test", edgeUrl: "https://edge.test", androidApkUrl: null, webUrl: null } }),
    "POST /v1/nodes/pair/start": () => ({ json: { code: "ABCD-2345", pairingId: "11111111-1111-4111-8111-111111111111", expiresIn: 600 } }),
    "POST /v1/nodes/pair/poll": () => {
      polls++;
      if (opts.poll) return { json: opts.poll(polls) };
      if (polls < (opts.approveAfter ?? 2)) return { json: { state: "pending" } };
      return { json: { state: "approved", deviceId: DEVICE, accessToken: jwt(exp()), refreshToken: "r1" } };
    },
    "POST /v1/auth/refresh": () => opts.refresh?.() ?? ({ json: { accessToken: jwt(exp()), refreshToken: "r2", device: { id: DEVICE } } }),
    "DELETE /v1/devices/*": () => ({ status: 204 }),
    "POST /v1/nodes/pair/cancel": () => ({ json: { ok: true } }),
  });
  const local = memoryKV();
  const session = memoryKV();
  const opened: string[] = [];
  const badges: Badge[] = [];
  const node = new BrowserNode({
    local, session, fetch: (opts.fetchFails ? ((...a: Parameters<typeof fetch>) => { if (opts.fetchFails!()) throw new TypeError("Failed to fetch"); return ff.fetch(...a); }) : ff.fetch) as typeof fetch, WebSocket: FakeWebSocket as unknown as WsCtor,
    tools: { "browser.tabs": async () => ({ browser: "chrome", tabs: [] }), ...(opts.tools ?? {}) },
    ...(opts.heartbeatMs ? { heartbeatMs: opts.heartbeatMs } : {}), ...(opts.graceMs ? { graceMs: opts.graceMs } : {}),
    openTab: async (u) => { opened.push(u); },
    setBadge: (b) => badges.push(b),
    ...(opts.tabTitle ? { tabTitle: opts.tabTitle as never } : {}),
    version: "0.1.0", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0", now,
    // A short, fixed first backoff: tests that wait out a reconnect do not depend on real 1 s timers (flaky under load).
    autoPair: opts.autoPair ?? false, ...(opts.probeMs ? { probeMs: opts.probeMs } : {}), ...(opts.connectTimeoutMs ? { connectTimeoutMs: opts.connectTimeoutMs } : {}),
    pollIntervalMs: 5, random: () => 0.5, minBackoffMs: opts.minBackoffMs ?? 20,
  });
  live.push(node);
  return { node, ff, local, session, opened, badges };
}

describe("BrowserNode", () => {
  beforeEach(() => FakeWebSocket.reset());
  afterEach(async () => {
    await Promise.all(live.splice(0).map((n) => n.disconnect().catch(() => undefined)));
    FakeWebSocket.reset();
  });

  it("discovers config, pairs, opens the approval page, stores tokens and connects", async () => {
    const { node, ff, local, opened, badges } = setup();
    await node.init();
    expect(node.status.phase).toBe("unpaired");
    expect(node.status.server).toBe(SITE);
    const s = await node.startPairing();
    expect(s.phase).toBe("pairing");
    expect(s.pairing?.code).toBe("ABCD-2345");
    expect(ff.calls[0]!.url).toBe(`${SITE}/config.json`);
    const start = ff.calls.find((c) => c.url.endsWith("/v1/nodes/pair/start"))!;
    expect(start.body).toMatchObject({ name: "Chrome on Mac", os: "chrome" });
    expect(opened).toEqual([`${SITE}/app/connect/browser?code=ABCD-2345&name=Chrome%20on%20Mac`]);

    await until(() => FakeWebSocket.instances.length > 0 && node.status.phase === "online");
    const ws = FakeWebSocket.last();
    expect(ws.url).toBe("wss://edge.test/v1/connect");
    expect((ws.protocols as string[])[0]).toBe("bearer");
    expect(local.data.tokens).toMatchObject({ deviceId: DEVICE, refreshToken: "r1" });
    const reg = ws.rpcs().find((b) => b.method === "node.register")!;
    expect(reg.params).toMatchObject({ node_id: DEVICE, name: "Chrome on Mac", os: "chrome", caps: ["browser", "browser.chrome"], workspaces: [], coders: {}, policy: {} });
    expect(badges[badges.length - 1]).toBe("online");
  });

  it("md-pair: names the approving account, withdraws a cancelled code, and says when a code was declined", async () => {
    const a = setup({ poll: () => ({ state: "approved", deviceId: DEVICE, accessToken: jwt(Math.floor(Date.now() / 1000) + 900), refreshToken: "r1", approvedBy: { email: "a•••@d.com" } }) });
    await a.node.init();
    await a.node.startPairing();
    await until(() => a.node.status.phase === "online");
    expect(a.node.status.account).toBe("a•••@d.com");
    expect((a.local.data.paired as { account?: string }).account).toBe("a•••@d.com");
    await a.node.disconnect();
    expect(a.node.status.account).toBeNull();

    const b = setup({ poll: () => ({ state: "pending" }) });
    await b.node.init();
    await b.node.startPairing();
    await b.node.cancelPairing();
    await until(() => b.ff.calls.some((c) => c.url.endsWith("/v1/nodes/pair/cancel")));
    expect(b.ff.calls.find((c) => c.url.endsWith("/v1/nodes/pair/cancel"))!.body).toEqual({ pairingId: "11111111-1111-4111-8111-111111111111" });

    const c = setup({ poll: () => ({ state: "expired", reason: "denied" }) });
    await c.node.init();
    await c.node.startPairing();
    await until(() => c.node.status.phase === "unpaired");
    expect(c.node.status.error).toMatch(/declined on your other device/);
  });

  it("forgets its tokens and shows revoked on close code 4003", async () => {
    const { node, local, badges } = setup({ approveAfter: 1 });
    await node.init();
    await node.startPairing();
    await until(() => node.status.phase === "online");
    FakeWebSocket.last().serverClose(4003, "revoked");
    await until(() => node.status.phase === "revoked");
    expect(local.data.tokens).toBeUndefined();
    expect(node.status.error).toMatch(/removed/);
    expect(badges[badges.length - 1]).toBe("off");
  });

  it("returns paused while paused, and reports activity", async () => {
    const { node } = setup({ approveAfter: 1 });
    await node.init();
    await node.startPairing();
    await until(() => node.status.phase === "online");
    await node.setPaused(true);
    const ws = FakeWebSocket.last();
    ws.receive({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: 9, method: "tool.invoke", params: { call_id: "p", tool: "browser.tabs" } } });
    await flush();
    expect(ws.rpcs().find((b) => b.id === 9)).toMatchObject({ result: { ok: false, result: { error: { code: "paused" } } } });
    await node.setPaused(false);
    ws.receive({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: 10, method: "tool.invoke", params: { call_id: "q", tool: "browser.tabs" } } });
    await flush();
    expect(ws.rpcs().find((b) => b.id === 10)).toMatchObject({ result: { ok: true } });
  });

  it("TST-EXT-010: a call that ends while its tab title is still loading doesn't leave the busy state on", async () => {
    let release!: (t: string) => void;
    const { node, badges } = setup({ approveAfter: 1, tabTitle: () => new Promise<string>((r) => { release = r; }) });
    await node.init();
    await node.startPairing();
    await until(() => node.status.phase === "online");
    const ws = FakeWebSocket.last();
    ws.receive({ ch: "hands", kind: "rpc", body: { jsonrpc: "2.0", id: 21, method: "tool.invoke", params: { call_id: "slow-title", tool: "browser.tabs", args: { tab: "5" } } } });
    await flush();
    expect(ws.rpcs().find((b) => b.id === 21)).toMatchObject({ result: { ok: true } });
    release("Some page"); // the title arrives after the call already finished
    await flush();
    expect(node.status.activity).toBeNull();
    expect(badges.at(-1)).toBe("online");
  });

  it("reconnects with backoff after the socket drops", async () => {
    const { node } = setup({ approveAfter: 1 });
    await node.init();
    await node.startPairing();
    await until(() => node.status.phase === "online");
    FakeWebSocket.last().serverClose(1006);
    await until(() => node.status.phase === "offline");
    await until(() => FakeWebSocket.instances.length === 2 && node.status.phase === "online", 4500);
  });

  it("the popup's Reconnect replaces a socket stuck opening with a new one at once", async () => {
    const { node } = setup({ approveAfter: 1 });
    await node.init();
    await node.startPairing();
    await until(() => node.status.phase === "online");
    FakeWebSocket.autoOpen = false;
    FakeWebSocket.last().serverClose(1006);
    await until(() => FakeWebSocket.instances.length === 2 && node.status.phase === "connecting");
    const stuck = FakeWebSocket.last();
    FakeWebSocket.autoOpen = true;
    await node.reconnect();
    expect(stuck.closedWith?.code).toBe(1000);
    await until(() => FakeWebSocket.instances.length === 3 && node.status.phase === "online", 500);
    expect(node.conn?.isOpen).toBe(true);
  });

  it("a transient 401 on refresh does not forget the pairing; an explicit revoked answer does", async () => {
    let answer = { status: 401, json: { error: { code: "unauthorized", message: "Refresh token already rotated" } } };
    // The real 1 s backoff: this test looks at the "offline" pause between attempts.
    const { node, local, ff } = setup({ approveAfter: 1, refresh: () => answer, minBackoffMs: 1000 });
    await node.init();
    await node.startPairing();
    await until(() => node.status.phase === "online");
    // The socket drops and the next upgrade fails: the node checks its token with a forced refresh.
    FakeWebSocket.autoOpen = false;
    FakeWebSocket.last().serverClose(1006);
    await until(() => FakeWebSocket.instances.length === 2, 3000);
    FakeWebSocket.last().serverClose(1006);
    await until(() => ff.calls.some((c) => c.url.endsWith("/v1/auth/refresh")));
    await flush();
    expect(node.status.phase).toBe("offline");
    expect(local.data.tokens).toMatchObject({ deviceId: DEVICE, refreshToken: "r1" });
    expect(local.data.paired).toBeTruthy();

    answer = { status: 401, json: { error: { code: "unauthorized", message: "Device revoked" } } };
    (node as unknown as { lastForcedRefresh: number }).lastForcedRefresh = 0;
    await until(() => FakeWebSocket.instances.length === 3, 5000);
    FakeWebSocket.last().serverClose(1006);
    await until(() => node.status.phase === "revoked");
    expect(local.data.tokens).toBeUndefined();
  }, 10_000);

  it("a socket that goes quiet (no pong) is dropped and replaced", async () => {
    const { node } = setup({ approveAfter: 1, heartbeatMs: 15 });
    await node.init();
    await node.startPairing();
    await until(() => node.status.phase === "online");
    const first = FakeWebSocket.last();
    await until(() => FakeWebSocket.instances.length === 2 && node.status.phase === "online", 4000);
    expect(first.closedWith?.code).toBe(4900);
  });

  it("a call running across a reconnect is replayed, and its call_id never runs twice", async () => {
    let release!: (v: unknown) => void;
    let runs = 0;
    const { node, badges } = setup({ approveAfter: 1, tools: { "browser.slow": () => { runs++; return new Promise((r) => { release = r; }); } } });
    await node.init();
    await node.startPairing();
    await until(() => node.status.phase === "online");
    const a = FakeWebSocket.last();
    answerRegister(a);
    a.receive(invoke(7, "c1", "browser.slow"));
    await flush();
    a.serverClose(1006);
    await until(() => node.status.phase === "offline");
    expect(badges.at(-1)).toBe("reconnecting"); // not "off": Vixi's tabs are kept during the grace
    expect(node.dispatcher.running.has("c1")).toBe(true);
    release({ title: "done while away" });
    await until(() => FakeWebSocket.instances.length === 2 && node.status.phase === "online", 4500);
    const b = FakeWebSocket.last();
    expect(b.rpcs().some((m) => m.method === "tool.result")).toBe(false); // only after the register answer
    expect(answerRegister(b).params).toMatchObject({ resume: true, calls: [] });
    await flush();
    const replay = b.rpcs().filter((m) => m.method === "tool.result");
    expect(replay).toHaveLength(1);
    expect(replay[0]!.params).toEqual({ call_id: "c1", rpc_id: 7, result: { call_id: "c1", ok: true, result: { title: "done while away" }, truncated: false } });
    // The instance asks again with the same call_id: same result, no second run.
    b.receive(invoke(8, "c1", "browser.slow"));
    await flush();
    expect(b.rpcs().find((m) => m.id === 8)).toMatchObject({ result: { call_id: "c1", ok: true, result: { title: "done while away" } } });
    expect(runs).toBe(1);
  });

  it("a call still running after the reconnect is listed in register and answers its original request", async () => {
    let release!: (v: unknown) => void;
    const { node } = setup({ approveAfter: 1, tools: { "browser.slow": () => new Promise((r) => { release = r; }) } });
    await node.init();
    await node.startPairing();
    await until(() => node.status.phase === "online");
    const a = FakeWebSocket.last();
    answerRegister(a);
    a.receive(invoke(7, "c2", "browser.slow"));
    await flush();
    a.serverClose(4004, "token expired"); // too young for the fast path: normal backoff
    await until(() => FakeWebSocket.instances.length === 2 && node.status.phase === "online", 4500);
    const b = FakeWebSocket.last();
    expect(answerRegister(b).params).toMatchObject({ resume: true, calls: ["c2"] });
    await flush();
    release({ ok: 1 });
    await flush();
    expect(b.rpcs().find((m) => m.id === 7)).toMatchObject({ result: { call_id: "c2", ok: true } });
    expect(b.rpcs().some((m) => m.method === "tool.result")).toBe(false);
  });

  it("cancels what is still running and turns the badge off when the socket stays down past the grace", async () => {
    const { node, badges } = setup({ approveAfter: 1, graceMs: 40, tools: { "browser.slow": () => new Promise(() => undefined) } });
    await node.init();
    await node.startPairing();
    await until(() => node.status.phase === "online");
    const a = FakeWebSocket.last();
    a.receive(invoke(7, "c3", "browser.slow"));
    await flush();
    FakeWebSocket.autoOpen = false;
    a.serverClose(1006);
    await until(() => badges.at(-1) === "reconnecting");
    await until(() => badges.at(-1) === "off");
    expect(node.dispatcher.running.size).toBe(0);
  });

  it("sends the fresh token in-band after a refresh (auth frame)", async () => {
    const { node } = setup({ approveAfter: 1 });
    await node.init();
    await node.startPairing();
    await until(() => node.status.phase === "online");
    await node.tokens.refresh(true);
    const auth = (FakeWebSocket.last().sent as Array<{ ch: string; kind: string; body: { token: string } }>).find((f) => f.ch === "auth");
    expect(auth).toMatchObject({ ch: "auth", kind: "token", body: { token: node.tokens.tokens!.accessToken } });
  });

  it("cancel then connect again polls the new code at once", async () => {
    const { node, ff } = setup({ approveAfter: 1000 });
    await node.init();
    await node.startPairing();
    await node.cancelPairing();
    let n = 0;
    const next = "22222222-2222-4222-8222-222222222222";
    const orig = ff.fetch;
    (node as unknown as { d: { fetch: typeof fetch } }).d.fetch = (async (u: string, init?: RequestInit) => {
      if (String(u).endsWith("/pair/start") && n++ === 0) return new Response(JSON.stringify({ code: "WXYZ-6789", pairingId: next, expiresIn: 600 }), { status: 200 });
      return orig(u, init);
    }) as typeof fetch;
    await node.startPairing();
    expect(node.status.pairing?.code).toBe("WXYZ-6789");
    await until(() => ff.calls.some((c) => c.url.endsWith("/pair/poll") && (c.body as { pairingId: string }).pairingId === next), 500);
    await node.cancelPairing();
  });

  it("keeps the signed-out notice across a service worker restart", async () => {
    const a = setup({ approveAfter: 1 });
    await a.node.init();
    await a.node.startPairing();
    await until(() => a.node.status.phase === "online");
    FakeWebSocket.last().serverClose(4003, "revoked");
    await until(() => a.node.status.phase === "revoked");
    const b = setup();
    Object.assign(b.local.data, a.local.data);
    Object.assign(b.session.data, a.session.data);
    await b.node.init();
    expect(b.node.status.phase).toBe("revoked");
    expect(b.node.status.error).toMatch(/removed/);
  });

  it("disconnect revokes the device on the server and forgets it", async () => {
    const { node, ff, local } = setup({ approveAfter: 1 });
    await node.init();
    await node.startPairing();
    await until(() => node.status.phase === "online");
    const s = await node.disconnect();
    expect(s.phase).toBe("unpaired");
    expect(ff.calls.find((c) => c.method === "DELETE")?.url).toBe(`https://api.test/v1/devices/${DEVICE}`);
    expect(local.data.tokens).toBeUndefined();
    expect(FakeWebSocket.last().readyState).toBe(3);
  });

  it("restores a paired node from storage on worker start", async () => {
    const a = setup({ approveAfter: 1 });
    await a.node.init();
    await a.node.startPairing();
    await until(() => a.node.status.phase === "online");
    FakeWebSocket.reset();
    const b = setup();
    Object.assign(b.local.data, a.local.data);
    await b.node.init();
    await until(() => b.node.status.phase === "online");
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("shows a friendly error when the server cannot be reached", async () => {
    const { node } = setup();
    const failing = new BrowserNode({
      ...(node as unknown as { d: ConstructorParameters<typeof BrowserNode>[0] }).d,
      local: memoryKV(), session: memoryKV(),
      fetch: (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch,
    });
    await failing.init();
    const s = await failing.startPairing();
    expect(s.phase).toBe("unpaired");
    expect(s.error).toMatch(/Could not reach/);
  });

  // ---------------------------------------------------------------- reliability (lane ext-reliability)
  /** A paired node whose worker "restarts": same storage, fresh memory. */
  const paired = (tokenTtlS = 900, opts: Opts = {}) => {
    const s = setup(opts);
    s.local.data.tokens = { deviceId: DEVICE, accessToken: jwt(Math.floor(Date.now() / 1000) + tokenTtlS), refreshToken: "r1" };
    s.local.data.paired = { origin: SITE, apiUrl: "https://api.test", edgeUrl: "https://edge.test", appUrl: SITE };
    return s;
  };

  it("4002 (instance sleeping) reconnects at once, with no backoff, and says the instance is asleep", async () => {
    const { node } = paired(900, { minBackoffMs: 60_000 });
    await node.init();
    await until(() => node.status.phase === "online");
    await new Promise((r) => setTimeout(r, 2100)); // a socket that lived a moment
    FakeWebSocket.last().serverClose(4002, "sleeping");
    await until(() => FakeWebSocket.instances.length === 2 && node.status.phase === "online", 1500);
    expect(node.status.reason).toBeNull();
  }, 8000);

  it("registers again on every transition to running, and not while the instance is asleep", async () => {
    const { node } = paired();
    await node.init();
    await until(() => node.status.phase === "online");
    const ws = FakeWebSocket.last();
    ws.receive({ ch: "presence", kind: "instance", body: { status: "sleeping" } });
    await flush();
    expect(node.status.instance).toBe("sleeping");
    expect(node.status.registered).toBe(false);
    const before = ws.rpcs().filter((b) => b.method === "node.register").length;
    ws.receive({ ch: "presence", kind: "instance", body: { status: "running" } });
    await flush();
    expect(ws.rpcs().filter((b) => b.method === "node.register").length).toBe(before + 1);
    answerRegister(ws);
    await until(() => node.status.registered);
  });

  it("a socket stuck opening (dead network) is dropped after the connect timeout and tried again", async () => {
    const { node } = paired(900, { connectTimeoutMs: 40 });
    FakeWebSocket.autoOpen = false;
    await node.init();
    await until(() => FakeWebSocket.instances.length >= 2, 3000);
    FakeWebSocket.autoOpen = true;
    await until(() => node.status.phase === "online", 3000);
  });

  it("nudge (wake from sleep) drops a socket that no longer answers and reconnects at once", async () => {
    const { node } = paired(900, { probeMs: 60, minBackoffMs: 60_000 });
    await node.init();
    await until(() => node.status.phase === "online");
    const dead = FakeWebSocket.last();
    await node.nudge(); // nobody answers the ping
    await until(() => FakeWebSocket.instances.length === 2 && node.status.phase === "online", 1500);
    expect(FakeWebSocket.last()).not.toBe(dead);
  });

  it("nudge keeps a socket that answers", async () => {
    const { node } = paired(900, { probeMs: 300 });
    await node.init();
    await until(() => node.status.phase === "online");
    const ws = FakeWebSocket.last();
    const orig = ws.send.bind(ws);
    ws.send = (x: string) => { orig(x); if (JSON.parse(x).ch === "ping") ws.receive({ ch: "pong", kind: "pong" }); };
    await node.nudge();
    await new Promise((r) => setTimeout(r, 400));
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(node.status.phase).toBe("online");
  });

  it("nudge skips the backoff when there is no socket", async () => {
    const { node } = paired(900, { minBackoffMs: 60_000 });
    let down = true;
    FakeWebSocket.autoOpen = false;
    await node.init();
    await until(() => FakeWebSocket.instances.length === 1);
    FakeWebSocket.last().serverClose(1006);
    await until(() => node.status.phase === "offline");
    FakeWebSocket.autoOpen = true;
    void down;
    await node.nudge();
    await until(() => FakeWebSocket.instances.length === 2 && node.status.phase === "online", 1500);
  });

  it("the server answers but the socket will not open: every retry says so, never 'check your internet'", async () => {
    const { node } = paired(900, { minBackoffMs: 20 });
    FakeWebSocket.autoOpen = false;
    await node.init();
    await until(() => FakeWebSocket.instances.length === 1);
    FakeWebSocket.last().serverClose(1006);
    await until(() => node.status.phase === "offline");
    expect(node.status.reason).toBe("server");
    // The retries of the next minute fail the same way (the check is asked once a minute): the reason stays.
    const seen: Array<string | null> = [];
    for (let n = 2; n <= 3; n++) {
      await until(() => FakeWebSocket.instances.length === n, 3000);
      FakeWebSocket.last().serverClose(1006);
      await flush();
      await new Promise((r) => setTimeout(r, 20));
      seen.push(node.status.reason);
    }
    expect(seen).toEqual(["server", "server"]);
    // It opens again: the reason is gone.
    FakeWebSocket.autoOpen = true;
    await node.nudge();
    await until(() => node.status.phase === "online", 3000);
    expect(node.status.reason).toBeNull();
  }, 10000);

  it("a 5xx, a 429 or a dead network on refresh retries and never signs out", async () => {
    let mode: "503" | "429" | "net" | "ok" = "503";
    const { node, local } = paired(30, { refresh: () => (mode === "503" ? { status: 503, json: { error: { code: "unavailable", message: "try later" } } } : mode === "429" ? { status: 429, json: { error: { code: "rate_limited", message: "slow down" } } } : { json: { accessToken: jwt(Math.floor(Date.now() / 1000) + 900), refreshToken: "r2", device: { id: DEVICE } } }), minBackoffMs: 20, fetchFails: () => mode === "net" });
    await node.init();
    await until(() => node.status.phase === "offline");
    expect(node.status.reason).toBe("server");
    mode = "429";
    await until(() => (node.status.reason === "server") && FakeWebSocket.instances.length === 0, 500).catch(() => undefined);
    mode = "net";
    await new Promise((r) => setTimeout(r, 150));
    expect(node.status.reason).toBe("network");
    expect(local.data.tokens).toMatchObject({ refreshToken: "r1" });
    expect(local.data.paired).toBeTruthy();
    mode = "ok";
    await until(() => node.status.phase === "online", 3000);
    expect(local.data.tokens).toMatchObject({ refreshToken: "r2" });
  }, 10_000);

  it("an idle-expired session ('Session expired; sign in again') is a definitive sign-out", async () => {
    const { node, local } = paired(30, { refresh: () => ({ status: 401, json: { error: { code: "unauthorized", message: "Session expired; sign in again" } } }) });
    await node.init();
    await until(() => node.status.phase === "revoked");
    expect(local.data.tokens).toBeUndefined();
  });

  it("after a sign-out it opens the connect page by itself, once (throttled)", async () => {
    const { node, opened, local } = paired(900, { autoPair: true });
    await node.init();
    await until(() => node.status.phase === "online");
    FakeWebSocket.last().serverClose(4003, "revoked");
    await until(() => node.status.phase === "pairing");
    expect(opened).toHaveLength(1);
    expect(opened[0]).toContain("/app/connect/browser?code=");
    expect(typeof local.data.autoPairAt).toBe("number");
    // The same thing again within the throttle: the popup offers Connect, no second tab.
    await node.cancelPairing();
    await node.init();
    (node as unknown as { paired: unknown }).paired = { origin: SITE, apiUrl: "https://api.test", edgeUrl: "https://edge.test", appUrl: SITE };
    await node.tokens.save({ deviceId: DEVICE, accessToken: jwt(Math.floor(Date.now() / 1000) + 900), refreshToken: "r9" });
    await node.ensureConnected();
    await until(() => node.status.phase === "online");
    FakeWebSocket.last().serverClose(4003, "revoked");
    await until(() => node.status.phase === "revoked");
    await flush();
    expect(opened).toHaveLength(1);
  });

  it("a worker killed between saving the tokens and saving `paired` still connects after restart", async () => {
    const s = setup();
    s.local.data.tokens = { deviceId: DEVICE, accessToken: jwt(Math.floor(Date.now() / 1000) + 900), refreshToken: "r1" };
    await s.node.init();
    await until(() => s.node.status.phase === "online");
    expect(s.local.data.paired).toMatchObject({ origin: SITE, edgeUrl: "https://edge.test" });
  });

  it("a worker killed right after a refresh finds the new pair on disk", async () => {
    const a = paired(30);
    await a.node.init();
    await until(() => (a.local.data.tokens as { refreshToken: string }).refreshToken === "r2");
    FakeWebSocket.reset();
    const b = setup();
    Object.assign(b.local.data, a.local.data);
    await b.node.init();
    expect(b.node.tokens.tokens?.refreshToken).toBe("r2");
  });
});
