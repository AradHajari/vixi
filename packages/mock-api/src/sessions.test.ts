// Cross-device sessions (docs/handoffs/cross-device-contract.md): client.attach against the mock's /stream.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HermesClient, deviceKeyFromSeed, memoryStore, runActiveId, type SeqChatEvent } from "@hermes/client";
import { WebSocket } from "ws";
import { createMockServer } from "./server";

const server = createMockServer({ apiPort: 0, edgePort: 0, provisionMs: 50, wakeMs: 50, chunkMs: 2 });
let urls: { apiUrl: string; edgeUrl: string };
const until = async (ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 400 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 10)); };

beforeAll(async () => { urls = await server.start(); });
afterAll(async () => { await server.stop(); });

describe("client.attach", () => {
  it("replays after the cursor, resumes with Last-Event-ID after a drop, stops on abort; 409 run_active", async () => {
    // Counts /stream connections and cuts the first one mid-run, to prove the resume.
    const opened: Array<{ after: string | null; lei: string | null }> = [];
    let cut: AbortController | null = null;
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input));
      if (!/\/hermes-cloud\/sessions\/[^/]+\/stream$/.test(u.pathname)) return fetch(input, init);
      const h = (init?.headers ?? {}) as Record<string, string>;
      opened.push({ after: u.searchParams.get("after"), lei: h["last-event-id"] ?? null });
      const ac = new AbortController();
      init?.signal?.addEventListener("abort", () => ac.abort());
      if (opened.length === 1) cut = ac;
      return fetch(input, { ...init, signal: ac.signal });
    }) as typeof fetch;
    const key = deviceKeyFromSeed(new Uint8Array(32).fill(9));
    const c = new HermesClient({ ...urls, store: memoryStore(), deviceKey: async () => key, device: { name: "a", platform: "web" }, fetch: f });
    await c.signup("attach@example.com", "password123", "A");
    const s = await c.createSession();
    expect((await c.setSessionOrigin(s.id, { kind: "cloud", deviceId: null, name: "Vixi cloud", os: null })).origin.kind).toBe("cloud");

    // Device B starts a run without holding its stream.
    const { runId } = await c.sendMessage(s.id, "tell me a long story");
    expect(runId).toMatch(/^run_/);
    await expect(c.chat(s.id, "again", () => {})).rejects.toSatisfy((e: unknown) => runActiveId(e) === runId);
    const st = await c.sessionState(s.id);
    expect(st).toMatchObject({ activeRunId: runId, runState: "running" });
    const list = await c.sessions();
    expect(list.find((x) => x.id === s.id)).toMatchObject({ run_state: "running", run_id: runId, origin: { kind: "cloud", online: true } });

    // Device A attaches after the first event: no replay of seq 1, every seq once, in order, across a dropped connection.
    const got: SeqChatEvent[] = [];
    const ac = new AbortController();
    const done = c.attach(s.id, (e) => {
      got.push(e);
      if (got.length === 3) cut?.abort();               // drop the socket mid-run: attach must resume from seq of #3
      if (e.type === "run.completed") ac.abort();
    }, { after: 1, signal: ac.signal });
    await until(() => ac.signal.aborted);
    await done;
    const seqs = got.map((e) => e.seq!);
    expect(seqs[0]).toBe(2);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs[seqs.length - 1]! - seqs[0]! + 1).toBe(seqs.length); // no gap
    expect(got.some((e) => e.type === "assistant.delta")).toBe(true);
    expect(opened.length).toBeGreaterThanOrEqual(2);
    expect(opened[0]).toEqual({ after: "1", lei: "1" });
    expect(opened[1]!.lei).toBe(String(seqs[2]));
    // Aborted: no further connections.
    const n = opened.length;
    await new Promise((r) => setTimeout(r, 600));
    expect(opened.length).toBe(n);
    expect((await c.sessionState(s.id)).runState).toBe("idle");
  });
});

// Parity with control/edge/instance for the multi-device paths: list filter, online flags, account events, socket frames.
describe("multi-device parity", () => {
  type Frame = { ch: string; kind: string; body?: any };
  const mock = (path: string, b: unknown) => fetch(`${urls.apiUrl}/__mock/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json()) as Promise<Record<string, any>>;
  const signIn = async (email: string, seed: number) => {
    const key = deviceKeyFromSeed(new Uint8Array(32).fill(seed));
    const c = new HermesClient({ ...urls, store: memoryStore(), deviceKey: async () => key, device: { name: "a", platform: "web" }, WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket });
    await c.signup(email, "password123", "A");
    const token = (c as unknown as { tokens: { accessToken: string } }).tokens.accessToken;
    const list = async (q = "") => ((await (await fetch(`${urls.apiUrl}/v1/sessions${q}`, { headers: { authorization: `Bearer ${token}` } })).json()) as { sessions: Array<Record<string, any>> }).sessions;
    return { c, token, list };
  };
  const socket = async (token: string) => {
    const frames: Frame[] = [];
    const ws = new WebSocket(`${urls.edgeUrl.replace(/^http/, "ws")}/v1/connect`, ["bearer", token]);
    ws.on("message", (raw) => frames.push(JSON.parse(String(raw)) as Frame));
    await until(() => frames.length > 0); // the instance presence frame = open and registered
    return { ws, frames, send: (f: unknown) => ws.send(JSON.stringify(f)) };
  };

  it("GET /v1/sessions: device= filter, limit clamp, origin/devices online follow the computer", async () => {
    const { c, list } = await signIn("md-list@example.com", 11);
    const { deviceId: mac } = await mock("computer/seed", { email: "md-list@example.com", name: "Mac" });
    const { deviceId: pc } = await mock("computer/seed", { email: "md-list@example.com", name: "PC", os: "windows" });
    const cloud = await c.createSession("cloud chat");
    const onMac = await c.createSession("started on the Mac");
    const usedPc = await c.createSession("used the PC");
    await c.setSessionOrigin(onMac.id, { kind: "node", deviceId: mac, name: "Mac", os: "macos" });
    await mock("screens/seed", { email: "md-list@example.com", sessionId: usedPc.id, deviceIds: [pc] });

    expect((await list()).map((x) => x.id).sort()).toEqual([cloud.id, onMac.id, usedPc.id].sort());
    expect((await list(`?device=${mac}`)).map((x) => x.id)).toEqual([onMac.id]);
    expect((await list(`?device=${pc}`)).map((x) => x.id)).toEqual([usedPc.id]);
    expect((await list("?device=cloud")).map((x) => x.id)).toEqual([cloud.id]);
    expect(await list("?limit=0")).toHaveLength(1);
    expect(await list("?limit=9999")).toHaveLength(3);

    const row = async (id: string) => (await list()).find((x) => x.id === id)!;
    expect((await row(onMac.id)).origin).toMatchObject({ kind: "node", deviceId: mac, online: true });
    expect((await row(cloud.id)).origin).toMatchObject({ kind: "cloud", online: true });
    await mock("computer/status", { deviceId: mac, online: false });
    await mock("screens/override", { deviceId: pc, online: false });
    expect((await row(onMac.id)).origin.online).toBe(false);
    expect((await row(onMac.id)).devices).toMatchObject([{ id: mac, online: false }]);
    expect((await row(usedPc.id)).devices).toMatchObject([{ id: pc, online: false }]);
    expect((await row(cloud.id)).origin.online).toBe(true);
    expect((await c.computers()).map((n) => n.online)).toEqual([false, false]); // one flag for the control room and the rows
    // devices-live: device_offline is 503, as the instance answers (screen_view.py)
    await expect(c.request("edge", `/u/hermes-cloud/screens/${mac}/frame`)).rejects.toMatchObject({ status: 503, code: "device_offline" });
  });

  it("account socket: session.deleted / approval_mode / steered, device.presence, auth and foreground frames", async () => {
    const { c, token } = await signIn("md-ws@example.com", 12);
    const other = await signIn("md-ws-other@example.com", 13);
    const { ws, frames, send } = await socket(token);
    const ev = (kind: string) => frames.filter((f) => f.ch === "events" && f.kind === kind).map((f) => f.body);
    try {
      // Contract A: same user + device = ok with the expiry; someone else's token or junk = error frame; the socket stays open.
      send({ ch: "auth", kind: "token", body: { token } });
      send({ ch: "auth", kind: "token", body: { token: other.token } });
      send({ ch: "auth", kind: "token", body: {} });
      // Contract D: foreground with and without a chat on screen.
      send({ ch: "presence", kind: "foreground", body: { foreground: true, viewing: "ses_x" } });
      send({ ch: "presence", kind: "foreground", body: { foreground: false, viewing: null } });
      send({ ch: "ping", kind: "ping" });
      await until(() => frames.some((f) => f.ch === "pong"));
      const auth = frames.filter((f) => f.ch === "auth");
      expect(auth.map((f) => f.kind)).toEqual(["ok", "error", "error"]);
      expect(auth[0]!.body.exp).toBeGreaterThan(Date.now() / 1000);
      expect(Number.isInteger(auth[0]!.body.exp)).toBe(true);
      expect(auth[1]!.body).toEqual({ code: "invalid" });
      expect(ws.readyState).toBe(WebSocket.OPEN);

      const s = await c.createSession("chat");
      await c.setSessionApprovalMode(s.id, "auto");
      await until(() => ev("session.approval_mode").length > 0);
      expect(ev("session.approval_mode")).toEqual([{ sessionId: s.id }]);

      expect(await c.steerRun("run_none", "hi")).toBe(false); // no such run: 409, nothing announced
      const { runId } = await c.sendMessage(s.id, "tell me a long story");
      expect(await c.steerRun(runId, "  make it shorter ")).toBe(true);
      await until(() => ev("session.steered").length > 0);
      expect(ev("session.steered")).toEqual([{ sessionId: s.id, runId, text: "make it shorter" }]);
      await until(async () => (await c.sessionState(s.id)).runState === "idle");

      const { deviceId } = await mock("computer/seed", { email: "md-ws@example.com" });
      await mock("computer/status", { deviceId, online: false });
      await mock("computer/status", { deviceId, online: false }); // no change: no second frame
      server.setDeviceOnline(deviceId, true);
      await until(() => ev("device.presence").length >= 2);
      expect(ev("device.presence")).toMatchObject([{ deviceId, online: false }, { deviceId, online: true }]);
      expect(Number.isNaN(Date.parse(ev("device.presence")[0].at))).toBe(false);

      const gone = await c.createSession("to archive");
      await c.archiveSession(gone.id, true);
      await until(() => ev("session.deleted").length > 0);
      expect(ev("session.deleted")).toEqual([{ sessionId: gone.id }]);
      expect((await c.sessions()).some((x) => x.id === gone.id)).toBe(false);
      expect((await c.archivedSessions()).map((x) => x.id)).toEqual([gone.id]);
      await c.deleteSession(s.id);
      await until(() => ev("session.deleted").length > 1);
      expect(ev("session.deleted")[1]).toEqual({ sessionId: s.id });
    } finally { ws.close(); }
  });
});
