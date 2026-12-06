import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyOutcome, applySessionActivity, applySessionDeleted, applySessionWorkspace, applyWorkspaceDeleted, b64url, createSseParser, deviceKeyFromSeed, deviceTimeZone, followCursor, fromB64url, HermesApiError, HermesClient, markStopped, memoryStore,
  isDuplicateMessage, pairOutcomes, renewRetryMs, StreamStalledError, toChatEvent, verify, type RunOutcome, type SessionMessage, type SessionState, type ToolCall,
} from "./index";

describe("keys", () => {
  it("base64url round trips", () => {
    for (const n of [0, 1, 2, 3, 31, 32, 64]) {
      const b = new Uint8Array(n).map((_, i) => (i * 37 + 11) & 255);
      expect(fromB64url(b64url(b))).toEqual(b);
    }
  });
  it("sign/verify", () => {
    const k = deviceKeyFromSeed(new Uint8Array(32).fill(7));
    expect(k.publicKey).toHaveLength(43);
    const sig = k.sign("refresh:d1:123");
    expect(verify(k.publicKey, "refresh:d1:123", sig)).toBe(true);
    expect(verify(k.publicKey, "refresh:d1:124", sig)).toBe(false);
  });
});

describe("sse", () => {
  it("parses split chunks, comments and named events", () => {
    const out: Array<{ event: string; data: string }> = [];
    const p = createSseParser((e) => out.push(e));
    p.push(": keepalive\n\nevent: assistant.delta\ndata: {\"delta\":\"He");
    p.push("llo\"}\n\nevent: run.completed\r\ndata: {}\r\n\r\n");
    p.end();
    expect(out.map((e) => e.event)).toEqual(["assistant.delta", "run.completed"]);
    expect(toChatEvent(out[0]!)).toMatchObject({ type: "assistant.delta", delta: "Hello" });
  });
});

describe("client refresh", () => {
  it("refreshes on 401 and retries once", async () => {
    const calls: string[] = [];
    let n = 0;
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/v1/auth/refresh")) {
        const b = JSON.parse(String(init?.body));
        expect(verify(key.publicKey, `refresh:d1:${b.ts}`, b.sig)).toBe(true);
        return new Response(JSON.stringify({ user: { id: "u" }, device: { id: "d1" }, accessToken: "new", refreshToken: "r2", expiresIn: 900 }));
      }
      if (url.endsWith("/v1/me")) {
        n++;
        const auth = (init?.headers as Record<string, string>).authorization;
        if (auth === "Bearer old") return new Response("{}", { status: 401 });
        return new Response(JSON.stringify({ user: { id: "u" }, instance: {}, settings: {} }));
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const key = deviceKeyFromSeed(new Uint8Array(32).fill(1));
    const store = memoryStore();
    await store.set("hermes.tokens", JSON.stringify({ accessToken: "old", refreshToken: "r1", deviceId: "d1", expiresAt: Date.now() + 600_000 }));
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => key, device: { name: "t", platform: "web" }, fetch: fake });
    await c.restore();
    await c.me();
    expect(n).toBe(2);
    expect(calls).toContain("POST https://api/v1/auth/refresh");
    expect(JSON.parse((await store.get("hermes.tokens"))!).refreshToken).toBe("r2");
  });
});

describe("hermes session shapes", () => {
  it("unwraps {session} and {data}", async () => {
    const fake = (async (url: string) => {
      if (url.endsWith("/u/api/sessions")) return new Response(JSON.stringify({ object: "session", session: { id: "s1", title: "t" } }));
      if (url.includes("/messages")) return new Response(JSON.stringify({ object: "list", data: [{ id: 1, role: "user", content: "hi" }] }));
      if (url.includes("/u/api/sessions?")) return new Response(JSON.stringify({ object: "list", data: [{ id: "s1" }], has_more: false }));
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" }, fetch: fake });
    expect((await c.createSession("t")).id).toBe("s1");
    expect((await c.sessions()).map((s) => s.id)).toEqual(["s1"]);
    expect((await c.messages("s1"))[0]!.content).toBe("hi");
  });
});

describe("sessions merge", () => {
  const ctlRows = [
    { id: "s1", title: "Use the terminal tool to run", origin: { kind: "node", deviceId: "d1", name: "Mac", os: "macos", online: true }, runState: "running", runId: "r1", lastSeq: 4, lastActive: 2_000_000,
      devices: [{ id: "d1", name: "Mac", os: "macos", online: true, state: "connected", isDefault: true, lastUsedAt: 1_900_000 }] },
    { id: "s3", title: "Old chat", origin: { kind: "cloud", deviceId: null, name: "Vixi cloud", os: null, online: true }, runState: "idle", runId: null, lastSeq: 0, lastActive: 4_000_000 },
    { id: "ghost", title: "Deleted chat", origin: { kind: "cloud", deviceId: null, name: "Vixi cloud", os: null, online: true }, runState: "completed", runId: "r0", lastSeq: 2, lastActive: 3_000_000 },
  ];
  const mk = (inst: "ok" | "fail", ctl: "ok" | "fail") => new HermesClient({
    apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" },
    fetch: (async (url: string) => {
      if (url.includes("/u/api/sessions?")) return inst === "ok" ? new Response(JSON.stringify({ data: [{ id: "s1", title: "Sleep then touch a file", last_active: 1000 }, { id: "s2", title: "Other" }, { id: "s3", title: "Old chat", last_active: 5000 }] })) : new Response("{}", { status: 502 });
      if (url.includes("/v1/sessions?")) return ctl === "ok" ? new Response(JSON.stringify({ sessions: ctlRows })) : new Response("{}", { status: 500 });
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch,
  });

  it("keeps control-only rows when the instance answers (union by id, newest first); the instance title wins; control's origin and run state overlay", async () => {
    const l = await mk("ok", "ok").sessions();
    expect(l.map((s) => s.id)).toEqual(["s3", "ghost", "s1", "s2"]);
    const s1 = l.find((s) => s.id === "s1")!;
    expect(s1).toMatchObject({ title: "Sleep then touch a file", run_state: "running", run_id: "r1", origin: { kind: "node", name: "Mac" }, last_active: 2000 });
    expect(s1.devices).toEqual([{ id: "d1", name: "Mac", os: "macos", online: true, state: "connected", isDefault: true, lastUsedAt: 1_900_000 }]);
    expect(l.find((s) => s.id === "s2")).toEqual({ id: "s2", title: "Other" });
    // An older control time never moves the instance's (newer) one.
    expect(l[0]).toMatchObject({ title: "Old chat", run_state: "idle", last_active: 5000 });
    expect(l[1]).toMatchObject({ title: "Deleted chat" });
  });

  it("a partial instance list (inst=[A], ctl=[A,B,C]) still returns all three", async () => {
    const c = new HermesClient({
      apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" },
      fetch: (async (url: string) => {
        if (url.includes("/u/api/sessions?")) return new Response(JSON.stringify({ data: [{ id: "A", title: "A!", last_active: 100 }] }));
        if (url.includes("/v1/sessions?")) return new Response(JSON.stringify({ sessions: [{ id: "A", title: "a", lastActive: 50_000 }, { id: "B", title: "b", lastActive: 300_000 }, { id: "C", title: "c", lastActive: 200_000 }] }));
        return new Response("{}", { status: 404 });
      }) as unknown as typeof fetch,
    });
    const l = await c.sessions();
    expect(l.map((s) => [s.id, s.title])).toEqual([["B", "b"], ["C", "c"], ["A", "A!"]]);
  });

  it("falls back to control's rows when the instance can't answer, and to the instance when control fails", async () => {
    expect((await mk("fail", "ok").sessions()).map((s) => s.id)).toEqual(["s1", "s3", "ghost"]);
    expect((await mk("ok", "fail").sessions()).map((s) => s.title)).toEqual(["Sleep then touch a file", "Other", "Old chat"]);
    await expect(mk("fail", "fail").sessions()).rejects.toThrow();
  });

  it("session devices routes and the activity overlay", async () => {
    const seen: Array<[string, string, string | null]> = [];
    const view = { devices: [{ deviceId: "d1", state: "connected", addedBy: "user", addedAt: 1, lastUsedAt: null, isDefault: true }], defaultDeviceId: "d1" };
    const c = new HermesClient({
      apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" },
      fetch: (async (url: string, init?: RequestInit) => {
        seen.push([init?.method ?? "GET", url, typeof init?.body === "string" ? init.body : null]);
        return new Response(JSON.stringify(view));
      }) as unknown as typeof fetch,
    });
    expect(await c.sessionDevices("s 1")).toEqual(view);
    await c.connectSessionDevice("s 1", "d1", { default: true });
    await c.disconnectSessionDevice("s 1", "d1");
    expect(seen.map(([m, u, b]) => [m, u.replace(/^https:\/\/edge/, ""), b])).toEqual([
      ["GET", "/u/hermes-cloud/sessions/s%201/devices", null],
      ["PUT", "/u/hermes-cloud/sessions/s%201/devices/d1", '{"default":true}'],
      ["DELETE", "/u/hermes-cloud/sessions/s%201/devices/d1", null],
    ]);
    const devs = [{ id: "d1", name: "Mac", os: "macos", online: true, state: "connected" as const, isDefault: true, lastUsedAt: null }];
    expect(applySessionActivity([{ id: "a" }], { sessionId: "a", runId: null, runState: "idle", lastSeq: 1, devices: devs })[0]!.devices).toEqual(devs);
  });

  it("workspaces routes, the row overlay and events", async () => {
    const seen: Array<[string, string, string | null]> = [];
    const ws = { id: "w1", name: "Job hunt", emoji: null, color: null, addedBy: "user" as const };
    const c = new HermesClient({
      apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" },
      fetch: (async (url: string, init?: RequestInit) => {
        seen.push([init?.method ?? "GET", url.replace(/^https:\/\/api/, ""), typeof init?.body === "string" ? init.body : null]);
        if (url.includes("/v1/sessions?")) return new Response(JSON.stringify({ sessions: [{ id: "a", workspace: ws }, { id: "b", workspace: null }, { id: "c" }] }));
        return new Response(JSON.stringify({ sessionId: "s 1", workspace: ws }));
      }) as unknown as typeof fetch,
    });
    const rows = await c.controlSessions(10, "cloud", "none");
    expect(rows.map((r) => r.workspace)).toEqual([ws, null, undefined]);
    await c.setSessionWorkspace("s 1", "w1");
    await c.setWorkspaceBrief("w1", { summary: "x", done: [], facts: [] }, 3);
    expect(seen).toEqual([
      ["GET", "/v1/sessions?limit=10&device=cloud&workspace=none", null],
      ["PUT", "/v1/sessions/s%201/workspace", '{"workspaceId":"w1"}'],
      ["PUT", "/v1/workspaces/w1/brief", '{"brief":{"summary":"x","done":[],"facts":[]},"expectedVersion":3}'],
    ]);
    const l = applySessionWorkspace([{ id: "a" }, { id: "b" }], { sessionId: "a", workspace: ws });
    expect(l[0]!.workspace).toEqual(ws);
    expect(applyWorkspaceDeleted(l, "w1")[0]!.workspace).toBeNull();
    expect(applySessionActivity([{ id: "a", workspace: ws }], { sessionId: "a", runId: null, runState: "idle", lastSeq: 1, workspace: null })[0]!.workspace).toBeNull();
  });

  it("applySessionDeleted removes the row", () => {
    const l = [{ id: "a" }, { id: "b" }];
    expect(applySessionDeleted(l, "a")).toEqual([{ id: "b" }]);
    expect(applySessionDeleted(l, "x")).toBe(l);
  });
});

describe("run outcomes", () => {
  const T = 1_793_287_308_000;
  const out = (o: Partial<RunOutcome>): RunOutcome => ({ runId: "r", state: "cancelled", userText: "sleep 45", startedAt: T, endedAt: T + 9000, stoppedCalls: [], ...o });
  const user = (content: unknown, at: number): SessionMessage => ({ role: "user", content, timestamp: at / 1000 });

  it("pairs equal prompts by nearest start time, walking forward, and ignores unmatched outcomes", () => {
    const msgs: SessionMessage[] = [
      user("sleep 45", T - 60_000), { role: "assistant", content: "done" },
      user("  sleep\n45 ", T), { role: "assistant", content: "" },
      user("ls", T + 60_000),
    ];
    const m = pairOutcomes(msgs, [out({ runId: "a" }), out({ runId: "b", userText: "never sent" }), out({ runId: "c", userText: "sleep 45", startedAt: T + 20 * 60_000 })]);
    expect([...m.entries()].map(([i, o]) => [i, o.runId])).toEqual([[2, "a"]]);
    // text parts and the <attachments> block don't break the key
    const parts = pairOutcomes([user([{ type: "text", text: "sleep 45" }], T)], [out({})]);
    expect(parts.get(0)?.runId).toBe("r");
  });

  const call = (o: Partial<ToolCall>): ToolCall => ({ id: "t", name: "terminal", args: null, preview: null, status: "done", startedAt: null, endedAt: null, textOffset: 0, ...o });

  it("applyOutcome marks killed and unanswered calls stopped; a failed run fails unanswered calls", () => {
    const calls = [call({ callId: "c0", result: { ok: true, text: "x" } as never }), call({ callId: "c1" }), call({ callId: "c2", result: { text: "[Command interrupted]" } as never })];
    const s = applyOutcome(calls, out({ stoppedCalls: ["c2"] }));
    expect(s.map((c) => [c.status, !!c.stopped])).toEqual([["done", false], ["failed", true], ["failed", true]]);
    const f = applyOutcome(calls, out({ state: "failed", error: "boom" }));
    expect(f.map((c) => [c.status, !!c.stopped])).toEqual([["done", false], ["failed", false], ["done", false]]);
  });

  it("applyOutcome draws killed steps the transcript lacks, once, expanding wrapped batches and skipping internals", () => {
    const make = (s: { callId: string; name: string; args?: Record<string, unknown> | null; preview?: string | null; startedAt?: number }) =>
      call({ callId: s.callId, name: s.name, args: s.args ?? null, preview: s.preview ?? null, status: "failed", stopped: true, startedAt: s.startedAt ?? null });
    const o = out({ stoppedCalls: ["c1", "c2", "c3", "c4"], stoppedSteps: [
      { callId: "c1", name: "terminal", args: { command: "sleep 600" }, preview: "sleep 600", startedAt: 5 },
      { callId: "c2", name: "tool_call", args: { calls: [{ name: "read_file", arguments: "{}" }, { name: "terminal", arguments: "{}" }] }, startedAt: 6 },
      { callId: "c3", name: "_thinking" },
      { callId: "c0", name: "web_search" },
    ] });
    const have = [call({ callId: "c0", startedAt: 1, result: { ok: true, text: "x" } as never })];
    const r = applyOutcome(have, o, make);
    expect(r.map((c) => [c.callId, c.name, c.stopped ?? false])).toEqual([["c0", "terminal", false], ["c1", "terminal", true], ["c2", "read_file", true], ["c2", "terminal", true]]);
    expect(applyOutcome(have, o).length).toBe(1);   // without a factory nothing is added
    expect(applyOutcome(have, out({ state: "failed", stoppedSteps: o.stoppedSteps }), make).length).toBe(1);
  });

  it("markStopped honours the stop window", () => {
    const now = 100_000;
    const s = markStopped([call({ status: "running" }), call({ status: "failed", endedAt: now - 2000 }), call({ status: "failed", endedAt: now - 5000 }), call({ status: "done", endedAt: now - 100 })], now);
    expect(s.map((c) => [c.status, !!c.stopped])).toEqual([["failed", true], ["failed", true], ["failed", false], ["done", false]]);
  });
});

describe("multi-tab refresh", () => {
  it("a tab with stale tokens adopts the ones another tab already rotated instead of reusing the old refresh token", async () => {
    const key = deviceKeyFromSeed(new Uint8Array(32).fill(2));
    const store = memoryStore();
    let serverRefreshToken = "r1";
    const presented: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/auth/refresh")) {
        const b = JSON.parse(String(init?.body));
        presented.push(b.refreshToken);
        if (b.refreshToken !== serverRefreshToken) return new Response("{}", { status: 401 });
        serverRefreshToken = `r${Number(serverRefreshToken.slice(1)) + 1}`;
        return new Response(JSON.stringify({ user: { id: "u" }, device: { id: "d1" }, accessToken: "a-" + serverRefreshToken, refreshToken: serverRefreshToken, expiresIn: 900 }));
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    await store.set("hermes.tokens", JSON.stringify({ accessToken: "a0", refreshToken: "r1", deviceId: "d1", expiresAt: Date.now() - 1 }));
    const mk = () => new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => key, device: { name: "t", platform: "web" }, fetch: fake });
    const tabA = mk(), tabB = mk();
    await tabA.restore(); await tabB.restore();
    await tabA.refresh();
    let signedOut = false;
    tabB.opts.onAuthChange = (s) => { if (!s) signedOut = true; };
    await tabB.refresh();
    expect(presented).toEqual(["r1"]); // tab B never presented the rotated r1 again
    expect(signedOut).toBe(false);
    expect(JSON.parse((await store.get("hermes.tokens"))!).refreshToken).toBe("r2");
  });
});

describe("multi-window refresh (desktop windows and browser tabs share one session)", () => {
  /** A strict server: a refresh token works once; presenting a rotated-away one is theft and ends the session. */
  const strictServer = () => {
    let current = "r1", killed = false, calls = 0;
    const fetchFn = (async (url: string, init?: RequestInit) => {
      if (!url.endsWith("/v1/auth/refresh")) return new Response("{}", { status: 404 });
      calls++;
      await new Promise((r) => setTimeout(r, 15)); // network
      const b = JSON.parse(String(init?.body));
      if (killed || b.refreshToken !== current) { killed = true; return new Response("{}", { status: 401 }); }
      current = `r${Number(current.slice(1)) + 1}`;
      return new Response(JSON.stringify({ user: { id: "u" }, device: { id: "d1" }, accessToken: "a-" + current, refreshToken: current, expiresIn: 900 }));
    }) as unknown as typeof fetch;
    return { fetchFn, get killed() { return killed; }, get calls() { return calls; } };
  };
  /** Web Locks, as every same-origin window of the app shares them: one holder per name, the rest queue. */
  const fakeLocks = () => {
    const tails = new Map<string, Promise<unknown>>();
    return { request: (name: string, cb: () => Promise<void>) => { const run = (tails.get(name) ?? Promise.resolve()).then(cb, cb); tails.set(name, run.catch(() => undefined)); return run; } };
  };
  /** A store that, like the desktop's Rust file, is slow and shared by every window (no per-window cache of the tokens). */
  const slowShared = () => { const m = memoryStore(); return { get: async (k: string) => { await new Promise((r) => setTimeout(r, 3)); return m.get(k); }, set: async (k: string, v: string) => { await new Promise((r) => setTimeout(r, 3)); await m.set(k, v); }, delete: async (k: string) => m.delete(k) }; };
  const setup = async (n: number) => {
    const key = deviceKeyFromSeed(new Uint8Array(32).fill(2));
    const store = slowShared();
    const server = strictServer();
    await store.set("hermes.tokens", JSON.stringify({ accessToken: "a0", refreshToken: "r1", deviceId: "d1", expiresAt: Date.now() - 1 }));
    const windows = Array.from({ length: n }, () => new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => key, device: { name: "t", platform: "web" }, fetch: server.fetchFn }));
    for (const w of windows) await w.restore();
    return { store, server, windows };
  };
  afterEach(() => { vi.unstubAllGlobals(); });

  it("two windows refreshing at the same moment rotate the token once and nobody is signed out", async () => {
    vi.stubGlobal("navigator", { locks: fakeLocks() });
    const { server, windows, store } = await setup(2);
    let out = 0;
    for (const w of windows) w.opts.onAuthChange = (s) => { if (!s) out++; };
    await Promise.all(windows.map((w) => w.refresh()));
    expect(server.calls).toBe(1);
    expect(server.killed).toBe(false);
    expect(out).toBe(0);
    expect(JSON.parse((await store.get("hermes.tokens"))!).refreshToken).toBe("r2");
    expect(windows.every((w) => w.signedIn)).toBe(true);
  });

  it("four windows and a burst of requests: still exactly one rotation", async () => {
    vi.stubGlobal("navigator", { locks: fakeLocks() });
    const { server, windows } = await setup(4);
    await Promise.all(windows.flatMap((w) => [w.refresh(), w.refresh().catch(() => undefined)]));
    expect(server.calls).toBe(1);
    expect(server.killed).toBe(false);
    // The next expiry later: one more rotation, again from whoever asks first.
    for (const w of windows) (w as unknown as { tokens: { expiresAt: number } }).tokens.expiresAt = Date.now() - 1;
    await Promise.all(windows.map((w) => w.refresh()));
    expect(server.calls).toBe(2);
    expect(server.killed).toBe(false);
  });

  it("a window that saved new tokens tells the others (BroadcastChannel), and a sign-out follows too", async () => {
    vi.stubGlobal("navigator", { locks: fakeLocks() });
    const { windows, store } = await setup(2);
    const [a, b] = windows;
    let bOut = 0;
    b!.opts.onAuthChange = (s) => { if (!s) bOut++; };
    await a!.refresh();
    await new Promise((r) => setTimeout(r, 40)); // the channel delivers
    expect((b as unknown as { tokens: { refreshToken: string } }).tokens.refreshToken).toBe("r2");
    await a!.clear();
    await new Promise((r) => setTimeout(r, 40));
    expect(await store.get("hermes.tokens")).toBeNull();
    expect(bOut).toBe(1);
    expect(b!.signedIn).toBe(false);
  });
});

describe("whatsapp link", () => {
  it("drives POST/GET/DELETE {edge}/u/hermes-cloud/whatsapp/link with the bearer token", async () => {
    const calls: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url} ${(init?.headers as Record<string, string>).authorization}`);
      const m = init?.method ?? "GET";
      const body = m === "POST" ? { status: "starting" } : m === "DELETE" ? { status: "idle" } : { status: "qr", qr: "2@abc", expiresIn: 280 };
      return new Response(JSON.stringify(body));
    }) as unknown as typeof fetch;
    const store = memoryStore();
    await store.set("hermes.tokens", JSON.stringify({ accessToken: "tok", refreshToken: "r1", deviceId: "d1", expiresAt: Date.now() + 600_000 }));
    const key = deviceKeyFromSeed(new Uint8Array(32).fill(2));
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => key, device: { name: "t", platform: "web" }, fetch: fake });
    await c.restore();
    expect(await c.whatsappLinkStart()).toEqual({ status: "starting" });
    expect(await c.whatsappLinkStatus()).toEqual({ status: "qr", qr: "2@abc", expiresIn: 280 });
    expect(await c.whatsappUnlink()).toEqual({ status: "idle" });
    expect(calls).toEqual([
      "POST https://edge/u/hermes-cloud/whatsapp/link Bearer tok",
      "GET https://edge/u/hermes-cloud/whatsapp/link Bearer tok",
      "DELETE https://edge/u/hermes-cloud/whatsapp/link Bearer tok",
    ]);
  });

  it("telegram account link: start/status/password/unlink go to the instance via the edge", async () => {
    const calls: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url} ${init?.body ?? ""}`);
      return new Response(JSON.stringify({ status: url.endsWith("/password") ? "linking" : "qr", qr: "tg://login?token=x" }));
    }) as unknown as typeof fetch;
    const store = memoryStore();
    await store.set("hermes.tokens", JSON.stringify({ accessToken: "tok", refreshToken: "r1", deviceId: "d1", expiresAt: Date.now() + 600_000 }));
    const key = deviceKeyFromSeed(new Uint8Array(32).fill(3));
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => key, device: { name: "t", platform: "web" }, fetch: fake });
    await c.restore();
    await c.telegramLinkStart();
    await c.telegramLinkStatus();
    expect((await c.telegramLinkPassword("pw")).status).toBe("linking");
    await c.telegramUnlink();
    expect(calls).toEqual([
      "POST https://edge/u/hermes-cloud/telegram/link {}",
      "GET https://edge/u/hermes-cloud/telegram/link ",
      'POST https://edge/u/hermes-cloud/telegram/link/password {"password":"pw"}',
      "DELETE https://edge/u/hermes-cloud/telegram/link ",
    ]);
    expect(calls.some((x) => x.startsWith("POST https://api"))).toBe(false); // the password never goes to control
  });

  it("approvals: parses approval.request and talks to the edge", async () => {
    const e = toChatEvent({ event: "approval.request", data: JSON.stringify({ event: "approval.request", run_id: "run_1", request_id: "rq1", command: "rm -rf build", description: "recursive delete", choices: ["once", "session", "always", "deny", "bogus"] }) });
    // Shaped like the edge does (shapeApprovalRequest): a recursive delete is sensitive, so no permanent "always".
    expect(e).toMatchObject({ type: "approval.request", approval: { runId: "run_1", requestId: "rq1", command: "rm -rf build", description: "recursive delete", choices: ["once", "session", "deny"], sensitive: true, kind: "deletion", what: { id: "deleteAt", target: "build" } } });
    const auto = toChatEvent({ event: "approval.request", data: JSON.stringify({ run_id: "r5", command: "<terminal> (plugin approval rule)", pattern_key: "plugin_rule:vixi_ask:install:terminal", description: "Install cowsay (pip). Not allowed in Auto yet.\n$ pip install cowsay", choices: ["once", "session", "always", "deny"] }) });
    expect(auto).toMatchObject({ approval: { command: "pip install cowsay", autoKey: "install", what: { id: "install", target: "cowsay" }, choices: ["once", "session", "deny"] } });
    // The session authority drops pattern_key: the marker line carries the Auto key
    const marked = toChatEvent({ event: "approval.request", data: JSON.stringify({ run_id: "r6", execution_generation: 1, command: "<terminal> (plugin approval rule)", description: "[[vixi-ask:install]]\nInstall cowsay (pip). Not allowed in Auto yet.\n$ pip install cowsay", choices: ["once", "session", "always", "deny"] }) });
    expect(marked).toMatchObject({ approval: { command: "pip install cowsay", description: "Install cowsay (pip).", autoKey: "install", askKey: "install", generation: 1, choices: ["once", "session", "deny"] } });
    const sens = toChatEvent({ event: "approval.request", data: JSON.stringify({ run_id: "r3", sensitive: true, kind: "payment" }) });
    expect(sens).toMatchObject({ approval: { sensitive: true, kind: "payment" } });
    expect(toChatEvent({ event: "approval.request", data: JSON.stringify({ run_id: "r4", sensitive: false }) })).toMatchObject({ approval: { sensitive: false } });
    const bare = toChatEvent({ event: "message", data: JSON.stringify({ type: "approval.request", run_id: "r2" }) });
    expect(bare).toMatchObject({ approval: { runId: "r2", requestId: null, choices: ["once", "deny"] } });

    const calls: string[] = [];
    let pending = true;
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url} ${init?.body ?? ""}`);
      if (url.includes("/approval") && init?.method === "POST") {
        if (url.includes("run_t")) return new Response(JSON.stringify({ error: { code: "already_answered", message: "no", details: { choice: "once", via: "timer", after_s: 20 } } }), { status: 409 });
        if (!pending) return new Response(JSON.stringify({ error: { code: "approval_not_pending", message: "no" } }), { status: 409 });
        pending = false;
        return new Response(JSON.stringify({ resolved: 1 }));
      }
      if (url.includes("/settings/refresh")) return new Response(JSON.stringify({ ok: true, mode: "smart" }));
      return new Response(JSON.stringify({ mode: "smart", sessionMode: url.includes("approval-mode") ? "auto" : null, effective: "smart", floors: [] }));
    }) as unknown as typeof fetch;
    const store = memoryStore();
    await store.set("hermes.tokens", JSON.stringify({ accessToken: "tok", refreshToken: "r1", deviceId: "d1", expiresAt: Date.now() + 600_000 }));
    const key = deviceKeyFromSeed(new Uint8Array(32).fill(4));
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => key, device: { name: "t", platform: "web" }, fetch: fake });
    await c.restore();
    expect(await c.respondApproval("run_1", "once", "rq1")).toBe(true);
    expect(await c.respondApproval("run_1", "deny", "rq1")).toBe(false);
    // QA-012: a card the timer (or Auto, or another device) answered first says so, with that answer
    expect(await c.answerApproval("run_t", "once", "rq2")).toEqual({ ok: false, answered: { choice: "once", via: "timer", afterS: 20 } });
    expect(await c.answerApproval("run_1", "once", "rq1")).toEqual({ ok: false });
    calls.splice(-2);
    expect((await c.approvalState("s 1")).mode).toBe("smart");
    expect((await c.setSessionApprovalMode("s1", "auto")).sessionMode).toBe("auto");
    expect((await c.refreshInstanceSettings()).ok).toBe(true);
    expect(calls).toEqual([
      'POST https://edge/u/v1/runs/run_1/approval {"choice":"once","request_id":"rq1"}',
      'POST https://edge/u/v1/runs/run_1/approval {"choice":"deny","request_id":"rq1"}',
      "GET https://edge/u/hermes-cloud/approvals?session=s%201 ",
      'PUT https://edge/u/hermes-cloud/sessions/s1/approval-mode {"mode":"auto"}',
      "POST https://edge/u/hermes-cloud/settings/refresh {}",
    ]);
    calls.length = 0;
    expect(await c.sessionModel("s 1")).toMatchObject({ mode: "smart" });
    await c.setSessionModel("s1", "fast");
    await c.setSessionModel("s1", null);
    await c.sessionModel(null);
    expect(calls).toEqual([
      "GET https://edge/u/hermes-cloud/sessions/s%201/model ",
      'PUT https://edge/u/hermes-cloud/sessions/s1/model {"tier":"fast"}',
      'PUT https://edge/u/hermes-cloud/sessions/s1/model {"tier":null}',
      "GET https://edge/u/hermes-cloud/model ",
    ]);
  });

  it("qrMatrix encodes a module grid as one SVG path", async () => {
    const { qrMatrix } = await import("./qr");
    const q = qrMatrix("2@AbCdEf,GhIjKl,MnOpQr==", 2);
    expect(q.size).toBeGreaterThanOrEqual(21);
    expect((q.size - 17) % 4).toBe(0); // QR versions are 21, 25, 29, … modules wide
    expect(q.viewBox).toBe(q.size + 4);
    // top-left finder pattern: a 7-module dark run starting inside the quiet zone
    expect(q.path.startsWith("M2 2h7v1h-7z")).toBe(true);
    expect(qrMatrix("x").path).not.toEqual(qrMatrix("y").path);
  });
});

describe("live browser", () => {
  const view = { version: 1, state: "ready", epoch: "e", seq: 1, tabs: [], pointer: null, pointerEvents: [] };
  const mk = (fake: typeof fetch) => new HermesClient({ apiUrl: "http://api", edgeUrl: "http://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" }, fetch: fake });
  it("streams view and frame events, dropping malformed ones", async () => {
    const urls: string[] = [];
    const body = `event: view\ndata: ${JSON.stringify(view)}\n\nevent: frame\ndata: {"tab":"a","id":1,"w":2,"h":2,"at":1,"data":"QUJD"}\n\nevent: view\ndata: {"version":9}\n\n`;
    const c = mk((async (u: string) => { urls.push(u); return new Response(body); }) as unknown as typeof fetch);
    const views: number[] = [], frames: string[] = [];
    await c.browserStream({ tabs: ["a", "b c"], onView: (v) => views.push(v.seq), onFrame: (f) => frames.push(f.tab) });
    expect(urls[0]).toBe("http://edge/u/hermes-cloud/browser/stream?tabs=a,b%20c");
    expect(views).toEqual([1]);
    expect(frames).toEqual(["a"]);
  });
  it("calls the tab routes", async () => {
    const calls: string[] = [];
    const c = mk((async (u: string, init?: RequestInit) => { calls.push(`${init?.method ?? "GET"} ${u}`); return new Response(u.endsWith("/view") ? JSON.stringify(view) : "{\"ok\":true}"); }) as unknown as typeof fetch);
    await c.browserView();
    await c.releaseBrowserTab("t/1");
    await c.closeBrowserTab("t1");
    await c.activateBrowserTab("t1");
    await c.browserInput({ tab: "t1", type: "text", text: "hi" });
    expect(calls).toEqual([
      "GET http://edge/u/hermes-cloud/browser/view",
      "POST http://edge/u/hermes-cloud/browser/tabs/t%2F1/release",
      "DELETE http://edge/u/hermes-cloud/browser/tabs/t1",
      "POST http://edge/u/hermes-cloud/browser/tabs/t1/activate",
      "POST http://edge/u/hermes-cloud/browser/input",
    ]);
  });
});

describe("client_update_required", () => {
  it("is recognised by code, by status 426, and as redirect text", async () => {
    const { HermesApiError, isClientUpdateRequired, isClientUpdateMessage } = await import("./index");
    expect(isClientUpdateRequired(new HermesApiError(426, "client_update_required", "Please update Vixi AI to sign in."))).toBe(true);
    expect(isClientUpdateRequired(new HermesApiError(426, "x", "m"))).toBe(true);
    expect(isClientUpdateRequired(new HermesApiError(400, "invalid", "m"))).toBe(false);
    expect(isClientUpdateRequired(new Error("Please update Vixi AI to sign in."))).toBe(false);
    expect(isClientUpdateMessage("Please update Vixi AI to sign in.")).toBe(true);
    expect(isClientUpdateMessage("Sign-in link expired")).toBe(false);
  });

  it("isUpgradeRequired matches only the 403 upgrade_required API error", async () => {
    const { HermesApiError, isUpgradeRequired } = await import("./index");
    expect(isUpgradeRequired(new HermesApiError(403, "upgrade_required", "Pro only"))).toBe(true);
    expect(isUpgradeRequired(new HermesApiError(403, "forbidden", "no"))).toBe(false);
    expect(isUpgradeRequired(new Error("upgrade_required"))).toBe(false);
    expect(isUpgradeRequired(null)).toBe(false);
  });

  it("planLimitOf reads a 429 plan_limit (the daily allowance is used up) with its upgrade and reset", async () => {
    const { HermesApiError, planLimitOf } = await import("./index");
    const e = new HermesApiError(429, "plan_limit", "You've used today's AI allowance on the Free plan.");
    e.details = { upgradeTo: "plus", resetsAt: "2026-11-09T14:00:00Z", plan: "free" };
    expect(planLimitOf(e)).toEqual({ upgradeTo: "plus", resetsAt: "2026-11-09T14:00:00Z" });
    const top = new HermesApiError(429, "plan_limit", "x");
    top.details = { upgradeTo: null };
    expect(planLimitOf(top)).toEqual({ upgradeTo: null, resetsAt: null });
    expect(planLimitOf(new HermesApiError(429, "rate_limited", "slow down"))).toBeNull();
    expect(planLimitOf(new Error("plan_limit"))).toBeNull();
  });
});

describe("followCursor", () => {
  const st = (extra: Partial<SessionState>): SessionState =>
    ({ sessionId: "s1", activeRunId: "run_1", runState: "running", pendingApprovals: [], lastSeq: 42, origin: null, ...extra });
  it("full replay (0) for an older instance, a different run or no state", () => {
    expect(followCursor(st({}), "run_1")).toBe(0);
    expect(followCursor(st({ runStartSeq: 30 }), "run_2")).toBe(0);
    expect(followCursor(null, "run_1")).toBe(0);
  });
  it("attaches from the run's run.started, else after lastSeq", () => {
    expect(followCursor(st({ runStartSeq: 30 }), "run_1")).toBe(29);
    expect(followCursor(st({ runStartSeq: null }), "run_1")).toBe(42);
  });
});

describe("invalid errors", () => {
  it("invalidFields reads details.fields, falls back to the legacy text, and ignores other errors", async () => {
    const { HermesApiError, invalidFields } = await import("./index");
    const withDetails = new HermesApiError(400, "invalid", "email: Invalid email");
    withDetails.details = { fields: [{ path: "email", code: "invalid_string" }] };
    expect(invalidFields(withDetails)).toEqual(["email"]);
    expect(invalidFields(new HermesApiError(400, "invalid", "email: Invalid email"))).toEqual(["email"]);
    expect(invalidFields(new HermesApiError(400, "invalid", "email: Invalid email; password: String must contain at least 8 character(s)"))).toEqual(["email", "password"]);
    expect(invalidFields(new HermesApiError(400, "invalid", "Invalid request"))).toEqual([]);
    expect(invalidFields(new HermesApiError(401, "unauthorized", "email: x"))).toEqual([]);
    expect(invalidFields(new Error("email: Invalid email"))).toEqual([]);
    expect(invalidFields(null)).toEqual([]);
  });

  it("toError keeps error.details on the thrown HermesApiError", async () => {
    const { HermesApiError } = await import("./index");
    const fake = (async () => new Response(JSON.stringify({ error: { code: "invalid", message: "email: Invalid email", details: { fields: [{ path: "email", code: "invalid_string" }] } } }), { status: 400 })) as unknown as typeof fetch;
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32).fill(2)), device: { name: "t", platform: "web" }, fetch: fake });
    const err = await c.magicStart("a@b").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HermesApiError);
    expect((err as InstanceType<typeof HermesApiError>).code).toBe("invalid");
    expect((err as InstanceType<typeof HermesApiError>).details).toEqual({ fields: [{ path: "email", code: "invalid_string" }] });
  });

  it("isFullEmail needs a dotted domain with a real top-level label", async () => {
    const { isFullEmail } = await import("./index");
    expect(isFullEmail("a@example")).toBe(false);
    expect(isFullEmail("a@example.com")).toBe(true);
    expect(isFullEmail(" A@B.IO ")).toBe(true);
    expect(isFullEmail("user@bücher.de")).toBe(true);
    expect(isFullEmail("user@xn--bcher-kva.xn--p1ai")).toBe(true);
    expect(isFullEmail("a@b.c")).toBe(false);
  });
});

describe("attach liveness (watchRun)", () => {
  const enc = new TextEncoder();
  function client(opts: { active: string | null; frames?: string[] }) {
    let streams = 0;
    const fake = (async (url: string, init?: RequestInit) => {
      if (url.includes("/state")) return new Response(JSON.stringify({ sessionId: "s1", activeRunId: opts.active, runState: opts.active ? "running" : "idle", pendingApprovals: [], lastSeq: 1, origin: null }));
      if (url.includes("/stream")) {
        streams++;
        const first = streams === 1;
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            if (first) for (const f of opts.frames ?? []) c.enqueue(enc.encode(f));
            init?.signal?.addEventListener("abort", () => { try { c.error(new DOMException("aborted", "AbortError")); } catch { /* closed */ } });
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const store = memoryStore();
    return store.set("hermes.tokens", JSON.stringify({ accessToken: "tok", refreshToken: "r1", deviceId: "d1", expiresAt: Date.now() + 600_000 })).then(async () => {
      const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32).fill(2)), device: { name: "t", platform: "web" }, fetch: fake, streamFetch: fake });
      await c.restore();
      return c;
    });
  }

  it("ends with a synthetic run.failed(run_lost) when the run is gone and no terminal event arrives", async () => {
    const c = await client({ active: null, frames: ['id: 1\nevent: assistant.delta\ndata: {"delta":"Hi","run_id":"r1"}\n\n'] });
    const seen: Array<{ type: string; raw: unknown }> = [];
    await c.attach("s1", (e) => seen.push(e), { watchRun: "r1", idleMs: 20, graceMs: 20, signal: AbortSignal.timeout(3000) });
    expect(seen.map((e) => e.type)).toEqual(["assistant.delta", "run.failed"]);
    expect(seen[1]!.raw).toMatchObject({ run_id: "r1", code: "run_lost" });
  });

  it("keeps following while the instance says the run is still active", async () => {
    const c = await client({ active: "r1" });
    const seen: string[] = [];
    await c.attach("s1", (e) => seen.push(e.type), { watchRun: "r1", idleMs: 20, graceMs: 20, signal: AbortSignal.timeout(300) });
    expect(seen).toEqual([]);
  });

  it("a real terminal event ends the watching (no synthetic event afterwards)", async () => {
    const c = await client({ active: null, frames: ['id: 1\nevent: run.failed\ndata: {"run_id":"r1","code":"node_offline","error":"Your computer went offline."}\n\n'] });
    const seen: Array<{ type: string; raw: unknown }> = [];
    await c.attach("s1", (e) => seen.push(e), { watchRun: "r1", idleMs: 20, graceMs: 20, signal: AbortSignal.timeout(400) });
    expect(seen.map((e) => e.type)).toEqual(["run.failed"]);
    expect(seen[0]!.raw).toMatchObject({ code: "node_offline" });
  });

  it("maps a bare `error` event of an older instance to run.failed", () => {
    expect(toChatEvent({ event: "error", data: JSON.stringify({ message: "boom" }) })).toMatchObject({ type: "run.failed", raw: { code: "agent_error", error: "boom" } });
  });
});

describe("streams survive a bad connection", () => {
  const enc = new TextEncoder();
  async function make(fake: typeof fetch) {
    const store = memoryStore();
    await store.set("hermes.tokens", JSON.stringify({ accessToken: "tok", refreshToken: "r1", deviceId: "d1", expiresAt: Date.now() + 600_000 }));
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32).fill(2)), device: { name: "t", platform: "web" }, fetch: fake, streamFetch: fake });
    await c.restore();
    return c;
  }

  it("attach reconnects after silence and resumes from the last seq (Last-Event-ID)", async () => {
    const asked: Array<{ after: string | null; lastId: string | null }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      asked.push({ after: u.searchParams.get("after"), lastId: (init?.headers as Record<string, string>)["last-event-id"] ?? null });
      const n = asked.length;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          // First connection: two events, then it goes silent without closing (a dead connection). Second: the rest.
          if (n === 1) c.enqueue(enc.encode('id: 4\nevent: assistant.delta\ndata: {"delta":"a","run_id":"r1"}\n\nid: 5\nevent: assistant.delta\ndata: {"delta":"b","run_id":"r1"}\n\n'));
          else c.enqueue(enc.encode('id: 5\nevent: assistant.delta\ndata: {"delta":"b","run_id":"r1"}\n\nid: 6\nevent: run.completed\ndata: {"run_id":"r1"}\n\n'));
          init?.signal?.addEventListener("abort", () => { try { c.error(new DOMException("aborted", "AbortError")); } catch { /* closed */ } });
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const c = await make(fake);
    const ac = new AbortController();
    const seen: Array<[string, number | undefined]> = [];
    await c.attach("s1", (e) => { seen.push([e.type, e.seq]); if (e.type === "run.completed") ac.abort(); }, { after: 3, signal: ac.signal, silenceMs: 40, kicks: null });
    expect(asked[0]).toEqual({ after: "3", lastId: "3" });
    expect(asked[1]).toEqual({ after: "5", lastId: "5" });
    expect(seen).toEqual([["assistant.delta", 4], ["assistant.delta", 5], ["run.completed", 6]]); // seq 5 is not applied twice
  });

  it("chat(): a stream that dies after the instance took the message is told apart from a refused send", async () => {
    let accepted = 0;
    const midStream = (async () => new Response(new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(enc.encode('event: run.started\ndata: {"run_id":"r1","seq":7}\n\n')); setTimeout(() => c.error(new TypeError("network error")), 5); },
    }), { headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
    const c = await make(midStream);
    const seen: string[] = [];
    const err = await c.chat("s1", "hi", (e) => seen.push(e.type), undefined, undefined, undefined, { idempotencyKey: "k1", onAccepted: () => { accepted++; } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect(accepted).toBe(1);
    expect(seen).toEqual(["run.started"]);

    const refused = (async () => new Response(JSON.stringify({ error: { code: "duplicate_message", message: "That message was already received." } }), { status: 409 })) as unknown as typeof fetch;
    const c2 = await make(refused);
    accepted = 0;
    const err2 = await c2.chat("s1", "hi", () => undefined, undefined, undefined, undefined, { idempotencyKey: "k1", onAccepted: () => { accepted++; } }).catch((e: unknown) => e);
    expect(isDuplicateMessage(err2)).toBe(true);
    expect(accepted).toBe(0);
  });

  it("chat(): an accepted stream that goes quiet is dropped with StreamStalledError (the run goes on)", async () => {
    const quiet = (async (_u: string, init?: RequestInit) => new Response(new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(enc.encode(": keepalive\n\n")); init?.signal?.addEventListener("abort", () => { try { c.error(new DOMException("aborted", "AbortError")); } catch { /* closed */ } }); },
    }), { headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
    const c = await make(quiet);
    const err = await c.chat("s1", "hi", () => undefined, undefined, undefined, undefined, { idleMs: 30 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StreamStalledError);
  });
});

describe("realtime sign-out (UX-ACC-10)", () => {
  class FakeWS {
    static all: FakeWS[] = [];
    readyState = 0;
    onopen: (() => void) | null = null;
    onclose: ((e: { code: number }) => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    sent: string[] = [];
    constructor(public url: string, public protocols: string[]) { FakeWS.all.push(this); }
    send(d: string) { this.sent.push(d); }
    close() { this.readyState = 3; }
    open() { this.readyState = 1; this.onopen?.(); }
    drop(code: number) { this.readyState = 3; this.onclose?.({ code }); }
  }
  const key = deviceKeyFromSeed(new Uint8Array(32).fill(3));
  const tick = () => new Promise((r) => setTimeout(r, 0));
  async function setup(o: { me?: number; refresh?: number; tokens?: boolean } = {}) {
    FakeWS.all = [];
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url.replace("https://api", ""));
      if (url.endsWith("/v1/auth/refresh")) {
        if ((o.refresh ?? 401) !== 200) return new Response(JSON.stringify({ error: { code: "unauthorized", message: "Device revoked" } }), { status: o.refresh ?? 401 });
        return new Response(JSON.stringify({ user: { id: "u" }, device: { id: "d1" }, accessToken: "fresh", refreshToken: "r2", expiresIn: 900 }));
      }
      if (url.endsWith("/v1/me")) return new Response(JSON.stringify({ user: { id: "u" } }), { status: o.me ?? 401 });
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const store = memoryStore();
    if (o.tokens !== false) await store.set("hermes.tokens", JSON.stringify({ accessToken: "a1", refreshToken: "r1", deviceId: "d1", expiresAt: Date.now() + 600_000 }));
    const auth: boolean[] = [];
    const c = new HermesClient({
      apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => key, device: { name: "t", platform: "web" }, fetch: fake,
      WebSocketImpl: FakeWS as unknown as typeof WebSocket, onAuthChange: (s) => auth.push(s),
    });
    await c.restore();
    return { c, calls, auth };
  }

  it("4003 probes the session; a revoked device signs out and stops reconnecting", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const { c, calls, auth } = await setup();
      const states: string[] = [];
      c.connect({ onState: (s) => states.push(s), isForeground: () => true });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      FakeWS.all[0]!.open();
      FakeWS.all[0]!.drop(4003);
      await vi.waitFor(() => expect(auth).toEqual([false]));
      expect(calls).toEqual(["/v1/me", "/v1/auth/refresh"]);
      expect(c.signedIn).toBe(false);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(FakeWS.all).toHaveLength(1);
      expect(states.at(-1)).toBe("closed");
    } finally { vi.useRealTimers(); }
  });

  it("two closes without ever opening probe once; a live session keeps reconnecting", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const { c, calls, auth } = await setup({ me: 200 });
      c.connect({ isForeground: () => true });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      FakeWS.all[0]!.drop(1006);
      expect(calls).toEqual([]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(FakeWS.all).toHaveLength(2);
      FakeWS.all[1]!.drop(1006);
      await vi.waitFor(() => expect(calls).toEqual(["/v1/me"]));
      await vi.advanceTimersByTimeAsync(3_000);
      expect(FakeWS.all).toHaveLength(3);
      FakeWS.all[2]!.drop(1006); // within 30 s of the last probe: no second probe
      await vi.advanceTimersByTimeAsync(5_000);
      expect(calls).toEqual(["/v1/me"]);
      expect(auth).toEqual([]);
      expect(c.signedIn).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("a failing renew of the open socket's token backs off instead of retrying every 5 s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
    const rnd = vi.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      const { c, calls } = await setup({ refresh: 503 });
      c.connect({ isForeground: () => true });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      const ws = FakeWS.all[0]!;
      ws.send = (d: string) => { ws.sent.push(d); ws.onmessage?.({ data: JSON.stringify({ ch: "pong", kind: "pong" }) }); }; // a live edge
      ws.open();
      await vi.advanceTimersByTimeAsync(511_000); // expiry 600 s - 90 s ahead: the first renewal
      expect(calls.filter((u) => u === "/v1/auth/refresh")).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(80_000); // retries at +5, +15, +35, +75 s (was every 5 s: 16 more)
      expect(calls.filter((u) => u === "/v1/auth/refresh")).toHaveLength(5);
      expect(FakeWS.all).toHaveLength(1);
      // Renewed meanwhile by another path (a request's 401 refresh): the pending retry re-arms instead of rotating again.
      (c as unknown as { tokens: { expiresAt: number } }).tokens.expiresAt = Date.now() + 600_000;
      await vi.advanceTimersByTimeAsync(80_000);
      expect(calls.filter((u) => u === "/v1/auth/refresh")).toHaveLength(5);
      expect(renewRetryMs(1, () => 0.5)).toBe(5_000);
      expect(renewRetryMs(9, () => 0.5)).toBe(60_000);
    } finally { rnd.mockRestore(); vi.useRealTimers(); }
  });

  it("4004 refreshes before reconnecting with the new token", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const { c, calls } = await setup({ refresh: 200 });
      c.connect({ isForeground: () => true });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      expect(FakeWS.all[0]!.protocols).toEqual(["bearer", "a1"]);
      FakeWS.all[0]!.open();
      FakeWS.all[0]!.drop(4004);
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(2));
      expect(calls).toEqual(["/v1/auth/refresh"]);
      expect(FakeWS.all[1]!.protocols).toEqual(["bearer", "fresh"]);
    } finally { vi.useRealTimers(); }
  });

  it("no tokens: no reconnect loop", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const { c } = await setup({ tokens: false });
      const states: string[] = [];
      c.connect({ onState: (s) => states.push(s) });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(FakeWS.all).toHaveLength(0);
      expect(states).toEqual(["closed"]);
    } finally { vi.useRealTimers(); }
  });

  it("onReconnect fires on every open after the first, never on the first (resync after sleep or a deploy)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const { c } = await setup({ me: 200 });
      const again: number[] = [];
      c.connect({ isForeground: () => true, onReconnect: (i) => again.push(i.downMs) });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      FakeWS.all[0]!.open();
      expect(again).toEqual([]);
      FakeWS.all[0]!.drop(1006);
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(2));
      FakeWS.all[1]!.open();
      // An older edge sends no `subscribed`: the resync runs 1.5 s after open.
      expect(again).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(again).toHaveLength(1);
      FakeWS.all[1]!.drop(1006);
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(3));
      FakeWS.all[2]!.open();
      expect(again).toHaveLength(1);
      // A newer edge says the socket is subscribed: the resync runs at once, and only once.
      FakeWS.all[2]!.onmessage?.({ data: JSON.stringify({ ch: "events", kind: "subscribed" }) });
      expect(again).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(again).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  it("C1: a jump in the account events' seq that is not filled within 1.5 s fires onReconnect once; crossed frames do not", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const { c } = await setup({ me: 200 });
      const again: number[] = [];
      const opens: boolean[] = [];
      c.events.onSocket("open", (i) => opens.push(i.reconnect));
      c.connect({ isForeground: () => true, onReconnect: (i) => again.push(i.downMs) });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      const ws = FakeWS.all[0]!;
      ws.open();
      const ev = (seq?: number) => ws.onmessage?.({ data: JSON.stringify({ ch: "events", kind: "todo.changed", body: {}, ...(seq ? { seq } : {}) }) });
      ev(10); ev(11); ev(); ev(13); ev(12); // 12 arrives late: no loss
      await vi.advanceTimersByTimeAsync(2_000);
      expect(again).toEqual([]);
      ev(15); // 14 never comes
      await vi.advanceTimersByTimeAsync(1_000);
      expect(again).toEqual([]);
      await vi.advanceTimersByTimeAsync(600);
      expect(again).toEqual([0]);
      expect(opens).toEqual([false, true]);
      expect(c.events.connected).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("contract A: a refreshed token is sent in band on the open socket, and an error answer changes nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const { c } = await setup({ refresh: 200 });
      const states: string[] = [];
      c.connect({ isForeground: () => true, onState: (s) => states.push(s) });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      const ws = FakeWS.all[0]!;
      ws.open();
      await c.refresh();
      expect(ws.sent.map((x) => JSON.parse(x))).toContainEqual({ ch: "auth", kind: "token", body: { token: "fresh" } });
      // An older edge does not know the frame: its error answer is ignored and the socket stays as it is.
      ws.onmessage?.({ data: JSON.stringify({ ch: "error", kind: "bad_frame" }) });
      ws.onmessage?.({ data: JSON.stringify({ ch: "auth", kind: "error", body: { code: "invalid" } }) });
      expect(states.at(-1)).toBe("open");
      expect(FakeWS.all).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("contract A: the socket's owner refreshes ahead of the expiry, so an idle tab is never cut", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const { c, calls } = await setup({ refresh: 200 });
      c.connect({ isForeground: () => true });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      const ws = FakeWS.all[0]!;
      ws.open();
      expect(calls).toEqual([]);
      await vi.advanceTimersByTimeAsync(600_000); // the stored token had 10 minutes left
      await vi.waitFor(() => expect(calls).toContain("/v1/auth/refresh"));
      await vi.waitFor(() => expect(ws.sent.some((x) => x.includes('"ch":"auth"'))).toBe(true));
      expect(FakeWS.all).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("no pong for two beats: the dead socket is dropped and a new one is opened", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
    try {
      const { c } = await setup({ me: 200 });
      const states: string[] = [];
      c.connect({ isForeground: () => true, onState: (s) => states.push(s) });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      const ws = FakeWS.all[0]!;
      ws.open();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(ws.sent.filter((x) => x.includes('"ping"'))).toHaveLength(1);
      ws.onmessage?.({ data: JSON.stringify({ ch: "pong", kind: "pong" }) }); // alive: nothing happens
      await vi.advanceTimersByTimeAsync(20_000);
      expect(FakeWS.all).toHaveLength(1);
      expect(states.at(-1)).toBe("open");
      await vi.advanceTimersByTimeAsync(20_000); // two beats with no frame at all since that pong
      expect(ws.readyState).toBe(3);
      expect(states.at(-1) === "closed" || states.at(-1) === "connecting").toBe(true);
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(2));
    } finally { vi.useRealTimers(); }
  });

  it("contract D: presence frames carry the chat on screen, repeat every 60 s in the foreground and clear in the background", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
    try {
      const { c } = await setup({ me: 200 });
      let viewing: string | null = "s1";
      const conn = c.connect({ isForeground: () => true, viewing: () => viewing });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      const ws = FakeWS.all[0]!;
      ws.open();
      const presence = () => ws.sent.map((x) => JSON.parse(x)).filter((f) => f.ch === "presence").map((f) => f.body);
      expect(presence()).toEqual([{ foreground: true, viewing: "s1" }]);
      viewing = "s2";
      conn.viewingChanged();
      expect(presence().at(-1)).toEqual({ foreground: true, viewing: "s2" });
      ws.onmessage?.({ data: "{}" });
      await vi.advanceTimersByTimeAsync(30_000);
      ws.onmessage?.({ data: "{}" });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(presence()).toHaveLength(3); // the 60 s repeat
      conn.setForeground(false);
      expect(presence().at(-1)).toEqual({ foreground: false, viewing: null });
    } finally { vi.useRealTimers(); }
  });

  it("without a viewing handler the presence frame is the old one (no `viewing` key)", async () => {
    const { c } = await setup({ me: 200 });
    const conn = c.connect({ isForeground: () => true });
    await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
    FakeWS.all[0]!.open();
    expect(JSON.parse(FakeWS.all[0]!.sent[0]!)).toEqual({ ch: "presence", kind: "foreground", body: { foreground: true } });
    conn.close();
  });

  it("a sign-in notice is kept for the UI", async () => {
    const fake = (async () => new Response(JSON.stringify({ user: { id: "u" }, device: { id: "d9" }, accessToken: "a", refreshToken: "r", expiresIn: 900, notice: "password_cleared" }))) as unknown as typeof fetch;
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => key, device: { name: "t", platform: "web" }, fetch: fake });
    const r = await c.magicVerify("a@b.c", "123456");
    expect(r.notice).toBe("password_cleared");
    expect(c.lastNotice).toBe("password_cleared");
  });
});

describe("API errors", () => {
  it("carries error.details (e.g. the invite's address, the seat shortage)", async () => {
    const c = new HermesClient({ apiUrl: "http://api", edgeUrl: "http://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" },
      fetch: (async () => new Response(JSON.stringify({ error: { code: "forbidden", message: "This invite is for bob@acme.test. Sign in with that email to accept it.", details: { email: "bob@acme.test" } } }), { status: 403 })) as unknown as typeof fetch });
    const e = await c.ssoDiscover("x@acme.test").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HermesApiError);
    expect(e).toMatchObject({ status: 403, code: "forbidden", details: { email: "bob@acme.test" } });
  });
});

describe("time zone sync (UX-CONN-13)", () => {
  afterEach(() => vi.restoreAllMocks());
  const zone = (tz: string | undefined) => vi.spyOn(Intl, "DateTimeFormat").mockImplementation(
    (() => ({ resolvedOptions: () => ({ timeZone: tz }) })) as unknown as typeof Intl.DateTimeFormat);

  it("reads the device zone, null when unknown", () => {
    zone("America/Toronto");
    expect(deviceTimeZone()).toBe("America/Toronto");
    zone("Etc/Unknown");
    expect(deviceTimeZone()).toBeNull();
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(() => { throw new Error("no Intl"); });
    expect(deviceTimeZone()).toBeNull();
  });

  it("PATCHes only when the zone differs, then asks the instance to apply it", async () => {
    const calls: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url} ${init?.body ?? ""}`);
      if (url.endsWith("/v1/settings")) return new Response(JSON.stringify({ timeZone: "America/Toronto" }));
      return new Response(JSON.stringify({ ok: true }));
    }) as unknown as typeof fetch;
    const store = memoryStore();
    await store.set("hermes.tokens", JSON.stringify({ accessToken: "a", refreshToken: "r", deviceId: "d1", expiresAt: Date.now() + 600_000 }));
    const key = deviceKeyFromSeed(new Uint8Array(32).fill(1));
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => key, device: { name: "t", platform: "web" }, fetch: fake });
    await c.restore();
    zone("America/Toronto");
    expect(await c.syncTimeZone({ timeZone: "America/Toronto" })).toBeNull();
    expect(calls).toEqual([]);
    expect(await c.syncTimeZone({ timeZone: null })).toEqual({ timeZone: "America/Toronto" });
    await new Promise((r) => setTimeout(r, 0));
    expect(calls[0]).toBe('PATCH https://api/v1/settings {"timeZone":"America/Toronto"}');
    expect(calls[1]).toMatch(/^POST https:\/\/edge\/u\/hermes-cloud\/settings\/refresh/);
  });
});

describe("edit, branch and steer", () => {
  const mk = (fake: typeof fetch) => new HermesClient({ apiUrl: "http://api", edgeUrl: "http://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" }, fetch: fake });
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  it("rewinds and branches through the sidecar", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const c = mk((async (u: string, init?: RequestInit) => {
      calls.push([init?.method ?? "GET", u, init?.body ? JSON.parse(String(init.body)) : null]);
      return u.endsWith("/rewind") ? json(200, { rewound_count: 4, text: "plan paris" }) : json(201, { session: { id: "api_2", title: "Trip #2" }, text: "and rome" });
    }) as unknown as typeof fetch);
    expect(await c.rewindSession("s/1", 7)).toMatchObject({ rewound_count: 4, text: "plan paris" });
    expect(await c.branchSession("s/1", 9)).toEqual({ session: { id: "api_2", title: "Trip #2" }, text: "and rome" });
    expect(calls).toEqual([
      ["POST", "http://edge/u/hermes-cloud/sessions/s%2F1/rewind", { message_id: 7 }],
      ["POST", "http://edge/u/hermes-cloud/sessions/s%2F1/branch", { message_id: 9 }],
    ]);
  });
  it("forks through an answer and asks control for the parent's workspace and project", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const c = mk((async (u: string, init?: RequestInit) => {
      calls.push([init?.method ?? "GET", u, init?.body ? JSON.parse(String(init.body)) : null]);
      return u.endsWith("/branch") ? json(201, { session: { id: "api_3" }, text: "" })
        : json(200, { sessionId: "api_3", workspace: { id: "w1", name: "Trip", emoji: null, color: null, addedBy: "user" }, project: { projectId: "p1", repoId: null, parentMode: "worktree" } });
    }) as unknown as typeof fetch);
    expect(await c.branchSession("s1", 9, { through: true })).toEqual({ session: { id: "api_3" }, text: "" });
    expect((await c.inheritSession("api_3", "s1")).project).toEqual({ projectId: "p1", repoId: null, parentMode: "worktree" });
    expect(calls[0]).toEqual(["POST", "http://edge/u/hermes-cloud/sessions/s1/branch", { message_id: 9, through: true }]);
    expect(calls[1]![0]).toBe("PUT");
    expect(calls[1]![2]).toEqual({ from: "s1" });
  });
  it("steers a running turn; a run that cannot take it says so (queue instead)", async () => {
    const calls: Array<[string, unknown]> = [];
    let status = 200;
    const c = mk((async (u: string, init?: RequestInit) => {
      calls.push([u, JSON.parse(String(init?.body))]);
      return status === 200 ? json(200, { accepted: true }) : json(status, { error: { code: "steer_refused", message: "no" } });
    }) as unknown as typeof fetch);
    expect(await c.steerRun("run_1", "also rome")).toBe(true);
    expect(calls[0]).toEqual(["http://edge/u/v1/runs/run_1/steer", { text: "also rome" }]);
    status = 409; expect(await c.steerRun("run_1", "x")).toBe(false);
    status = 404; expect(await c.steerRun("run_1", "x")).toBe(false);
    status = 500; await expect(c.steerRun("run_1", "x")).rejects.toBeTruthy();
  });
  it("reads a steer the turn ended before reading", async () => {
    const { pendingSteerOf } = await import("./index");
    expect(pendingSteerOf({ type: "run.completed", raw: { pending_steer: " also rome " } })).toBe("also rome");
    expect(pendingSteerOf({ type: "run.cancelled", raw: { pending_steer: "x" } })).toBe("x");
    expect(pendingSteerOf({ type: "run.completed", raw: {} })).toBeNull();
    expect(pendingSteerOf({ type: "assistant.delta", raw: { pending_steer: "x" } })).toBeNull();
  });
});

describe("social sign-in for a site login (QA-160)", () => {
  it("posts only the provider id, never a password", async () => {
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
    const c = new HermesClient({ apiUrl: "http://api", edgeUrl: "http://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" },
      fetch: (async (u: string, init?: RequestInit) => { calls.push({ url: u, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined }); return new Response(null, { status: 204 }); }) as unknown as typeof fetch });
    await c.socialCredential("r1", "google");
    await c.socialCredential("r2", "apple", "instacart.com");
    await c.removeSiteLogin("x1");
    expect(calls).toEqual([
      { url: "http://api/v1/credential-requests/r1/social", method: "POST", body: { provider: "google" } },
      { url: "http://api/v1/credential-requests/r2/social", method: "POST", body: { provider: "apple", site: "instacart.com" } },
      { url: "http://api/v1/site-logins/x1", method: "DELETE", body: undefined },
    ]);
  });
});

describe("in-place step-up (passkey setup without signing out)", () => {
  it("confirmIdentity posts the password or code, reauthRecent reads recent, deletePasskey sends the proof", async () => {
    const calls: Array<{ m: string; u: string; b: unknown }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ m: init?.method ?? "GET", u: url.replace("https://api", ""), b: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/v1/me/reauth/confirm")) return new Response(JSON.stringify({ recent: true, via: "password" }));
      if (url.endsWith("/v1/me/reauth")) return new Response(JSON.stringify({ recent: true }));
      if (url.endsWith("/v1/me/reauth/google/start")) return new Response(JSON.stringify({ url: "https://accounts.google.com/x" }));
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const store = memoryStore();
    await store.set("hermes.tokens", JSON.stringify({ accessToken: "a", refreshToken: "r", deviceId: "d1", expiresAt: Date.now() + 600_000 }));
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" }, fetch: fake });
    await c.restore();
    expect(await c.confirmIdentity({ password: "pw" })).toEqual({ recent: true, via: "password" });
    await c.confirmIdentity({ code: "123456" });
    expect(await c.reauthRecent()).toBe(true);
    expect((await c.startGoogleReauth()).url).toContain("google");
    await c.sendReauthCode("passkey");
    await c.deletePasskey("k1", { id: "assertion" });
    await c.deletePasskey("k2");
    expect(calls.map((x) => `${x.m} ${x.u}`)).toEqual([
      "POST /v1/me/reauth/confirm", "POST /v1/me/reauth/confirm", "GET /v1/me/reauth", "POST /v1/me/reauth/google/start",
      "POST /v1/me/reauth-code", "DELETE /v1/passkeys/k1", "DELETE /v1/passkeys/k2",
    ]);
    expect(calls[0]!.b).toEqual({ password: "pw" });
    expect(calls[1]!.b).toEqual({ code: "123456" });
    expect(calls[4]!.b).toEqual({ purpose: "passkey" });
    expect(calls[5]!.b).toEqual({ proof: { id: "assertion" } });
    expect(calls[6]!.b).toBeUndefined();
  });
});

describe("same-origin web app (sf3-proxy)", () => {
  it("api/edge calls use the same-origin bases; the cookie-setting connect start and the SSO start use the API's own origin", async () => {
    const urls: string[] = [];
    const fake = (async (u: string) => { urls.push(u); return new Response("{}"); }) as unknown as typeof fetch;
    const c = new HermesClient({ apiUrl: "https://tavix.dev/_api", edgeUrl: "https://tavix.dev/_edge", directApiUrl: "https://api.tavix.dev",
      store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" }, fetch: fake });
    await c.request("api", "/v1/me");
    await c.request("edge", "/u/api/sessions");
    await c.startConnection("google");
    expect(urls).toEqual(["https://tavix.dev/_api/v1/me", "https://tavix.dev/_edge/u/api/sessions", "https://api.tavix.dev/v1/connections/google/start"]);
    expect(await c.ssoStartUrl("acme")).toMatch(/^https:\/\/api\.tavix\.dev\/v1\/sso\/acme\/start\?/);
  });
});
