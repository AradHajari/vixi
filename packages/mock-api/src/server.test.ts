import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  HermesClient, PaymentApprovalError, alreadySubscribedSource, approvalOf, approvePayment, limitRaise, deviceKeyFromSeed, hermesFileIds, memoryStore, parseAttachments, paymentsForSession, pickDefaultMethod, signNodeApproval,
  type ApprovalDeps, type ChatEvent, type Payment,
} from "@hermes/client";
import { paymentChallenge, paymentHash } from "@hermes/protocol";
import { WebSocket } from "ws";
import { createMockServer } from "./server";

const server = createMockServer({ apiPort: 0, edgePort: 0, provisionMs: 150, wakeMs: 100, chunkMs: 1, deviceCodePolls: 2, paymentCaptureMs: 30 });
/** Poll instead of fixed sleeps: CI runners can be slow (e.g. to open the socket). */
const until = async (ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 25)); };
let urls: { apiUrl: string; edgeUrl: string };
const mk = (seed = 3) => {
  const key = deviceKeyFromSeed(new Uint8Array(32).fill(seed));
  return new HermesClient({ ...urls, store: memoryStore(), deviceKey: async () => key, device: { name: "vitest", platform: "web" }, WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket });
};

beforeAll(async () => { urls = await server.start(); });
afterAll(async () => { await server.stop(); });

describe("mock-api", () => {
  it("renames and deletes a session (Chats list long-press menu)", async () => {
    const c = mk(43);
    await c.signup("rename@example.com", "password123", "R");
    const s = await c.createSession();
    expect((await c.renameSession(s.id, "Trip plans")).title).toBe("Trip plans");
    expect((await c.sessions()).find((x) => x.id === s.id)?.title).toBe("Trip plans");
    await c.deleteSession(s.id);
    expect((await c.sessions()).some((x) => x.id === s.id)).toBe(false);
  });

  it("PATCH /v1/devices/:id renames your own device with control's rules", async () => {
    const c = mk(44);
    await c.signup("devname@example.com", "password123", "D");
    const mine = (await c.devices())[0]!;
    expect((await c.renameDevice(mine.id, "  Work Mac  ")).name).toBe("Work Mac");
    expect((await c.devices()).find((d) => d.id === mine.id)?.name).toBe("Work Mac");
    for (const bad of ["   ", "x".repeat(81), "evil\u202Ename", "a\nb"]) await expect(c.renameDevice(mine.id, bad)).rejects.toThrow();
    expect((await c.devices()).find((d) => d.id === mine.id)?.name).toBe("Work Mac");
    const other = mk(45);
    await other.signup("devname2@example.com", "password123", "E");
    await expect(other.renameDevice(mine.id, "Mine now")).rejects.toThrow(/not found/i);
  });

  it("DELETE /v1/me needs the account email, then removes the account and its sessions", async () => {
    const c = mk(41);
    await c.signup("gone@example.com", "password123", "Gone");
    await expect(c.deleteAccount("someone-else@example.com")).rejects.toThrow(/confirm/i);
    expect((await c.me()).user.email).toBe("gone@example.com");
    await c.deleteAccount(" Gone@Example.com ");
    await expect(c.me()).rejects.toBeTruthy();
    const again = mk(42);
    await expect(again.login("gone@example.com", "password123")).rejects.toThrow();
    await again.signup("gone@example.com", "password123", "Gone again");
  });

  it("signup → provisioning → running, then streams a chat reply", async () => {
    const c = mk();
    await c.signup("a@example.com", "password123", "A");
    expect((await c.instance()).status).toBe("provisioning");
    await new Promise((r) => setTimeout(r, 250));
    expect((await c.instance()).status).toBe("running");
    const s = await c.createSession();
    const events: ChatEvent[] = [];
    await c.chat(s.id, "write some python code", (e) => events.push(e));
    const types = events.map((e) => e.type);
    expect(types).toContain("tool.started");
    expect(types).toContain("tool.completed");
    expect(types.slice(-3)).toEqual(["assistant.completed", "run.completed", "done"]);
    const text = events.filter((e) => e.type === "assistant.delta").map((e) => (e as { delta: string }).delta).join("");
    expect(text).toContain("```python");
    expect((await c.messages(s.id)).map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect((await c.sessions())[0]!.title).toBe("write some python code");
  });

  it("chat accepts per-turn metadata (study mode) and rejects a non-object", async () => {
    const c = mk(41);
    await c.signup("meta@example.com", "password123", "M");
    await until(async () => (await c.instance()).status === "running");
    const s = await c.createSession();
    await c.chat(s.id, "hello there", () => undefined, undefined, undefined, { edu: { mode: "socratic", setId: "set1" } });
    const r = await fetch(`${urls.apiUrl}/__mock/edu/last-chat-metadata?email=meta@example.com`).then((x) => x.json());
    expect(r).toEqual({ metadata: { edu: { mode: "socratic", setId: "set1" } } });
    const bad = await c.raw("edge", `/u/api/sessions/${s.id}/chat/stream`, { method: "POST", json: { message: "x", metadata: "socratic" } }).catch((e) => e);
    expect((bad as { status?: number }).status).toBe(400);
  });

  it("aborting a stream stops it", async () => {
    const c = mk(4);
    await c.signup("b@example.com", "password123", "B");
    await new Promise((r) => setTimeout(r, 250));
    const s = await c.createSession();
    const ac = new AbortController();
    let deltas = 0;
    const p = c.chat(s.id, "a long answer please", (e) => { if (e.type === "assistant.delta" && ++deltas === 3) ac.abort(); }, ac.signal).catch(() => undefined);
    await p;
    expect(deltas).toBeLessThan(10);
  });

  it("stopRun cancels a run server-side (run.cancelled)", async () => {
    const c = mk(10);
    await c.signup("stop@example.com", "password123", "S");
    await new Promise((r) => setTimeout(r, 250));
    const s = await c.createSession();
    const types: string[] = [];
    let runId = "";
    let stopping: Promise<boolean> | null = null;
    await c.chat(s.id, "tell me a long story", (e) => {
      types.push(e.type);
      const id = (e.raw as { run_id?: string }).run_id;
      if (id && !runId) runId = id;
      if (e.type === "assistant.delta" && !stopping) stopping = c.stopRun(runId);
    });
    expect(await stopping).toBe(true);
    expect(types.slice(-2)).toEqual(["run.cancelled", "done"]);
    expect(await c.stopRun(runId)).toBe(false); // no longer active → 409
  });

  it("approvals: settings modes (legacy accepted), approval.request round trip, per-chat override", async () => {
    const c = mk(11);
    await c.signup("appr@example.com", "password123", "Ap");
    await new Promise((r) => setTimeout(r, 250));
    expect((await c.settings()).reviewMode).toBe("auto");
    expect((await c.updateSettings({ reviewMode: "never" as never })).reviewMode).toBe("auto");
    expect((await c.updateSettings({ reviewMode: "smart" })).reviewMode).toBe("smart");
    await expect(c.updateSettings({ reviewMode: "sometimes" as never })).rejects.toMatchObject({ status: 400 });
    expect((await c.refreshInstanceSettings()).mode).toBe("smart");
    const s = await c.createSession();
    expect(await c.approvalState(s.id)).toMatchObject({ mode: "smart", sessionMode: null, effective: "smart" });

    const run = async (choice: "once" | "deny") => {
      const types: string[] = [];
      let text = "";
      await c.chat(s.id, "do something dangerous", (e) => {
        types.push(e.type);
        if (e.type === "assistant.delta") text += (e as { delta: string }).delta;
        const a = approvalOf(e);
        if (a) {
          expect(a.command).toBe("rm -rf ./build");
          void c.respondApproval(a.runId, choice, a.requestId).then(async (ok) => {
            expect(ok).toBe(true);
            expect(await c.respondApproval(a.runId, choice, a.requestId)).toBe(false); // already answered
          });
        }
      });
      return { types, text };
    };
    const ok = await run("once");
    expect(ok.types).toContain("approval.request");
    expect(ok.types).toContain("tool.completed");
    expect(ok.text).toContain("deleted");
    const no = await run("deny");
    expect(no.types).toContain("tool.failed");
    expect(no.text).toContain("did **not**");

    expect((await c.setSessionApprovalMode(s.id, "auto")).effective).toBe("auto");
    const auto = await run("once");
    expect(auto.types).not.toContain("approval.request");
    expect((await c.setSessionApprovalMode(s.id, null)).sessionMode).toBeNull();
  });

  it("connections: shopify answers shop_install, then connects with an Admin API token", async () => {
    const c = mk(44);
    await c.signup("shop@example.com", "password123", "Shop");
    expect(await c.startConnection("shopify")).toMatchObject({ kind: "shop_install", oauthConfigured: false });
    await expect(c.shopify.connectStart("acme")).rejects.toMatchObject({ status: 501, code: "not_configured" });
    await expect(c.shopify.connectToken({ shop: "nope", token: "shpat_" + "0".repeat(32) })).rejects.toThrow(/did not answer/);
    const store = await c.shopify.connectToken({ shop: "acme", token: "shpat_" + "a".repeat(32) });
    expect(store).toMatchObject({ shop: "acme.myshopify.com", isDefault: true, installKind: "custom_app_token" });
    expect((await c.connections()).find((x) => x.id === "shopify")).toMatchObject({ state: "connected", account: "acme.myshopify.com" });
    await c.disconnect("shopify");
    expect(await c.shopify.stores()).toEqual([]);
  });

  it("connections: device code, paste token, secret, not_configured; engine choice", async () => {
    const c = mk(5);
    await c.signup("c@example.com", "password123", "C");
    const google = (await c.connections()).find((x) => x.id === "google")!;
    expect(google.configured).toBe(false);
    await expect(c.startConnection("google")).rejects.toMatchObject({ status: 501, code: "not_configured" });
    await expect(c.updateSettings({ codingDefaultEngine: "codex" })).rejects.toMatchObject({ status: 400, code: "engine_not_connected" });
    expect((await c.updateSettings({ codingDefaultEngine: null })).codingDefaultEngine).toBeNull();
    const dc = await c.startConnection("codex");
    expect(dc.kind).toBe("device_code");
    if (dc.kind !== "device_code") throw new Error();
    // "Connecting…" is the client's own: the card keeps its state while a flow runs.
    expect((await c.connections()).find((x) => x.id === "codex")!.state).toBe("not_connected");
    expect((await c.pollConnection("codex", dc.flowId)).state).toBe("connecting");
    expect((await c.pollConnection("codex", dc.flowId)).state).toBe("connected");
    const pt = await c.startConnection("claude_code");
    if (pt.kind !== "paste_token") throw new Error();
    expect((await c.completeConnection("claude_code", { flowId: pt.flowId, token: "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz" })).state).toBe("connected");
    expect(await c.codingEngine()).toMatchObject({ needsChoice: true });
    await c.updateSettings({ codingDefaultEngine: "codex" });
    expect(await c.codingEngine()).toMatchObject({ engine: "codex", needsChoice: false });
    // Telegram (UX-CONN-7): managed bot, no token and no pairing code; the second poll finds the bot made in Telegram.
    const tg = await c.startConnection("telegram");
    if (tg.kind !== "telegram_bot" || tg.mode !== "managed") throw new Error();
    expect(tg.link).toContain(`/${tg.suggested}?name=Vixi`);
    expect((await c.pollConnection("telegram", tg.flowId)).state).toBe("connecting");
    expect(await c.pollConnection("telegram", tg.flowId)).toMatchObject({ state: "connected", account: "@vixi_mock1234_bot" });
    expect((await c.connections()).find((x) => x.id === "telegram")!.state).toBe("connected");
  });

  it("telegram own bot (no manager bot): BotFather token, then Start in the bot; a cancelled flow changes nothing", async () => {
    const own = createMockServer({ apiPort: 0, edgePort: 0, telegramOwnBot: true });
    const u = await own.start();
    try {
      const key = deviceKeyFromSeed(new Uint8Array(32).fill(77));
      const c = new HermesClient({ ...u, store: memoryStore(), deviceKey: async () => key, device: { name: "vitest", platform: "web" }, WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket });
      await c.signup("tg-own@example.com", "password123", "T");
      const s = await c.startConnection("telegram");
      if (s.kind !== "telegram_bot" || s.mode !== "own") throw new Error();
      expect(s.botFatherUrl).toBe("https://t.me/BotFather");
      expect(await c.pollConnection("telegram", s.flowId)).toMatchObject({ state: "connecting", step: "token" });
      await expect(c.telegramOwnToken(s.flowId, "nope")).rejects.toThrow(/bot token/);
      const r = await c.telegramOwnToken(s.flowId, "123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdef");
      expect(r.startLink).toBe(`https://t.me/${r.bot}?start=${s.flowId}`);
      expect(await c.pollConnection("telegram", s.flowId)).toMatchObject({ state: "connecting", step: "start" });
      expect(await c.pollConnection("telegram", s.flowId)).toMatchObject({ state: "connected", account: `@${r.bot}` });
      // A cancelled flow stays cancelled and the card keeps what it had.
      const again = await c.startConnection("telegram");
      expect((await c.cancelConnection("telegram", again.kind === "telegram_bot" ? again.flowId : "")).state).toBe("connected");
      expect((await c.pollConnection("telegram", again.kind === "telegram_bot" ? again.flowId : "")).state).toBe("not_connected");
    } finally { await own.stop(); }
  });

  it("browser pairing: extension start, pair info, approve → platform browser + chrome connected; revoke disconnects", async () => {
    const c = mk(11);
    await c.signup("browser@example.com", "password123", "B");
    const start = await c.startConnection("chrome");
    expect(start).toMatchObject({ kind: "extension", browser: "chrome" });
    expect((await c.startConnection("safari"))).toMatchObject({ kind: "extension", browser: "safari" });
    const pk = deviceKeyFromSeed(new Uint8Array(32).fill(12)).publicKey;
    const st = await (await fetch(`${urls.apiUrl}/v1/nodes/pair/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Chrome on Mac", os: "chrome", publicKey: pk }) })).json() as { code: string };
    expect(await c.pairInfo(st.code)).toMatchObject({ name: "Chrome on Mac", os: "chrome", platform: "browser" });
    await expect(c.pairInfo("ZZZZ-ZZZZ")).rejects.toMatchObject({ status: 404 });
    const ap = await c.approveNode(st.code);
    const dev = (await c.devices()).find((d) => d.id === ap.deviceId)!;
    expect(dev).toMatchObject({ platform: "browser", os: "chrome" });
    expect((await c.connections()).find((x) => x.id === "chrome")).toMatchObject({ state: "connected", account: "Chrome on Mac" });
    expect((await c.connections()).find((x) => x.id === "computers")!.state).toBe("not_connected");
    await c.revokeDevice(ap.deviceId);
    expect((await c.connections()).find((x) => x.id === "chrome")!.state).toBe("not_connected");
    const st2 = await (await fetch(`${urls.apiUrl}/v1/nodes/pair/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Brave", os: "brave", publicKey: pk }) })).json() as { code: string };
    expect(st2.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const ap2 = await c.approveNode(st2.code.replace("-", "").toLowerCase());
    expect((await c.connections()).find((x) => x.id === "chrome")!.state).toBe("connected");
    await c.disconnect("chrome");
    expect((await c.devices()).some((d) => d.id === ap2.deviceId)).toBe(false);
  });

  it("control room: node status, remote approval (phone first, Mac first, timeout), emergency stop", async () => {
    const c = mk(21);
    await c.signup("room@example.com", "password123", "R");
    await until(async () => (await c.instance()).status === "running");
    const post = (path: string, b: unknown) => fetch(`${urls.apiUrl}/__mock/computer/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json()) as Promise<Record<string, any>>;
    expect(await c.computers()).toEqual([]);
    const { deviceId } = await post("seed", { email: "room@example.com", name: "Alex's MacBook" });
    let [mac] = await c.computers();
    expect(mac).toMatchObject({ id: deviceId, name: "Alex's MacBook", online: true, computer_status: { ready: true, stopped: false } });
    await post("status", { deviceId, status: { permissions: { accessibility: false, screen_recording: true } } });
    [mac] = await c.computers();
    expect(mac!.computer_status).toMatchObject({ ready: false });
    expect(mac!.caps).not.toContain("computer_use");
    await post("status", { deviceId, status: { permissions: { accessibility: true, screen_recording: true } } });

    const frames: Array<{ kind: string }> = [];
    const conn = c.connect({ onFrame: (f) => frames.push(f) });
    await until(() => frames.length > 0);

    // phone answers first
    expect(await c.nodeApprovals()).toEqual([]);
    const a1 = await post("approval", { email: "room@example.com", deviceId, summary: "click element_index=4" });
    await until(() => frames.some((f) => f.kind === "node_approval"));
    expect(await c.nodeApprovals()).toMatchObject([{ id: a1.id, nodeName: "Alex's MacBook", summary: "click element_index=4" }]);
    // An Allow needs the phone's biometric payment-key signature (the computer verifies it; the relay only passes it on)
    expect((await c.nodeApprovals())[0]!.nonce).toMatch(/^[0-9a-f]{32}$/);
    await expect(c.answerNodeApproval(a1.id, true)).rejects.toMatchObject({ status: 403, code: "signature_rejected" }); // unsigned (old phone) is refused
    const phoneKey = deviceKeyFromSeed(new Uint8Array(32).fill(7));
    await c.registerPaymentKey(phoneKey.publicKey);
    const me = (await c.devices()).find((d) => d.current)!;
    const sign = async (m: string) => phoneKey.sign(m);
    const pending = (await c.nodeApprovals())[0]!;
    const good = await signNodeApproval(pending, me.id, sign);
    await expect(c.answerNodeApproval(a1.id, true, { ...good, sig: await sign("something else") })).rejects.toMatchObject({ status: 403 });
    await expect(c.answerNodeApproval(a1.id, true, { ...good, nonce: "0".repeat(32) })).rejects.toMatchObject({ status: 403 });
    await expect(c.answerNodeApproval(a1.id, true, await signNodeApproval(pending, me.id, sign, Date.now() - 600_000))).rejects.toMatchObject({ status: 403 }); // stale
    await expect(c.answerNodeApproval(a1.id, true, { ...good, signer: "dev_unknown" })).rejects.toMatchObject({ status: 403 });
    expect((await c.nodeApprovals()).length).toBe(1);   // every refusal left it open
    expect(await c.answerNodeApproval(a1.id, true, good)).toBe(true);
    expect(await c.answerNodeApproval(a1.id, false)).toBe(false); // first answer wins
    expect(await c.nodeApprovals()).toEqual([]);
    expect((await fetch(`${urls.apiUrl}/__mock/computer/state`).then((r) => r.json()) as any).approvals.find((x: any) => x.id === a1.id).answer).toEqual({ by: "phone", allow: true });

    // the Mac answers first: the phone's late tap is a no-op
    const a2 = await post("approval", { email: "room@example.com", deviceId });
    expect(await post("mac-answer", { id: a2.id, allow: false })).toEqual({ result: "ok" });
    expect(await c.answerNodeApproval(a2.id, true, await signNodeApproval((await c.nodeApprovals()).find((x) => x.id === a2.id) ?? { id: a2.id, nodeId: deviceId, nonce: "x".repeat(32) }, me.id, sign))).toBe(false);

    // expiry denies
    const a3 = await post("approval", { email: "room@example.com", deviceId, ttlMs: 30 });
    await until(async () => (await c.nodeApprovals()).length === 0);
    expect(await c.answerNodeApproval(a3.id, false)).toBe(false);   // a Decline needs no signature

    // emergency stop denies what is pending, marks stopped, and the phone cannot resume
    const a4 = await post("approval", { email: "room@example.com", deviceId });
    expect(await c.emergencyStopNode(deviceId)).toEqual({ stopped: true });
    [mac] = await c.computers();
    expect(mac!.computer_status).toMatchObject({ stopped: true, ready: false });
    expect(await c.answerNodeApproval(a4.id, false)).toBe(false);
    await expect(c.emergencyStopNode("dev_nope")).rejects.toMatchObject({ status: 404 });
    await post("status", { deviceId, online: false });
    await expect(c.emergencyStopNode(deviceId)).rejects.toMatchObject({ status: 409 });
    conn.close();
  });

  it("whatsapp: qr_link through the edge — qr, then connected, then unlink", async () => {
    const c = mk(9);
    await c.signup("wa@example.com", "password123", "W");
    expect((await c.connections()).find((x) => x.id === "whatsapp")).toMatchObject({ kind: "qr_link", configured: true });
    expect((await c.connections()).find((x) => x.id === "signal")!.configured).toBe(false);
    const s = await c.startConnection("whatsapp");
    expect(s).toMatchObject({ kind: "qr_link", via: "edge", path: "/u/hermes-cloud/whatsapp/link" });
    expect((await c.whatsappLinkStart()).status).toBe("starting"); // wakes/holds until the instance runs
    const q = await c.whatsappLinkStatus();
    expect(q.status).toBe("qr");
    expect(q.qr).toMatch(/^2@mock-whatsapp-qr-/);
    await c.whatsappLinkStatus();
    expect(await c.whatsappLinkStatus()).toEqual({ status: "connected", account: "+15550100" });
    expect((await c.connections()).find((x) => x.id === "whatsapp")).toMatchObject({ state: "connected", account: "+15550100" });
    expect(await c.whatsappUnlink()).toEqual({ status: "idle" });
    expect((await c.connections()).find((x) => x.id === "whatsapp")!.state).toBe("not_connected");
  });

  it("pushes presence + credential_request + payment (and legacy mandate) frames over the WS", async () => {
    const c = mk(6);
    await c.signup("d@example.com", "password123", "D");
    const frames: Array<{ ch: string; kind: string; body?: unknown }> = [];
    const conn = c.connect({ onFrame: (f) => frames.push(f) });
    await until(() => frames.length > 0);
    expect(frames[0]).toMatchObject({ ch: "presence", kind: "instance" });
    server.addCredentialRequest(server.userIdByEmail("d@example.com")!);
    const p = server.addPayment(server.userIdByEmail("d@example.com")!);
    await until(() => frames.some((f) => f.kind === "payment") && frames.some((f) => f.kind === "credential_request"));
    expect(frames.find((f) => f.kind === "payment")!.body).toMatchObject({ id: p.id, status: "proposed" });
    expect(frames.find((f) => f.kind === "mandate")!.body).toMatchObject({ id: p.id });
    conn.close();
  });

  describe("payments (fake processor)", () => {
    const signedUp = async (seed: number, email: string) => {
      const c = mk(seed);
      await c.signup(email, "password123", "P");
      return { c, userId: (await c.me()).user.id };
    };
    const passkeyDeps = (c: HermesClient, userId: string, threeDs: "complete" | "fail" = "complete"): ApprovalDeps => ({
      client: c, userId,
      prove: async ({ paymentId, route, paymentMethodId, ts, hash, raise }) => {
        const opts = await c.passkeyAssertOptions(paymentId, route, paymentMethodId, ts, raise);
        expect(opts.challenge).toBe(paymentChallenge(hash, ts, raise)); // challenge binds the canonical hash (+ any limit raise)
        expect(opts.userVerification).toBe("required");
        return { kind: "passkey", response: { id: "cred-1", type: "public-key", response: {} } };
      },
      handleNextAction: async () => ({ fake3ds: threeDs }),
    });
    const addCard = async (c: HermesClient, card: "visa" | "visa_3ds" | "declined") => {
      const s = await c.setupPaymentMethod("web");
      expect(s.setupIntentId).toMatch(/^fake_seti_/);
      return c.syncPaymentMethod(s.setupIntentId, card);
    };
    /** Pay with a card network token using this saved card. */
    const nt = (paymentMethodId: string | null) => ({ route: "network_token" as const, paymentMethodId });
    const addPasskey = async (c: HermesClient) => {
      const o = await c.passkeyRegisterOptions("Laptop");
      expect(o).toMatchObject({ rp: { name: "Vixi AI" }, authenticatorSelection: { userVerification: "required" } });
      return c.passkeyRegisterVerify({ id: "cred-1", type: "public-key", response: {} });
    };

    it("config advertises the fake processor; methods: add, idempotent sync, default, remove", async () => {
      const { c } = await signedUp(20, "pm@example.com");
      expect((await c.config()).payments).toEqual({ processor: "fake", publishableKey: null, country: "CA", testMode: true });
      const s = await c.setupPaymentMethod("web");
      const visa = await c.syncPaymentMethod(s.setupIntentId, "visa");
      expect(visa).toMatchObject({ brand: "visa", last4: "4242", isDefault: true, wallet: null });
      expect((await c.syncPaymentMethod(s.setupIntentId, "visa")).id).toBe(visa.id);
      const tds = await addCard(c, "visa_3ds");
      expect(tds).toMatchObject({ last4: "3184", isDefault: false });
      expect((await c.setDefaultPaymentMethod(tds.id)).find((m) => m.isDefault)!.id).toBe(tds.id);
      await c.removePaymentMethod(tds.id);
      expect(await c.paymentMethods()).toEqual([expect.objectContaining({ id: visa.id, isDefault: true })]);
      await expect(c.syncPaymentMethod("fake_seti_nope", "visa")).rejects.toMatchObject({ status: 404 });
      await expect(c.syncPaymentMethod((await c.setupPaymentMethod("web")).setupIntentId, "amex" as never)).rejects.toMatchObject({ status: 400 });
    });

    it("approve with a passkey → authorized → completed with a receipt (verified by Stripe); refunds go to the merchant; legacy sign → 410", async () => {
      const { c, userId } = await signedUp(21, "pay@example.com");
      const visa = await addCard(c, "visa");
      await addPasskey(c);
      const p = server.addPayment(userId);
      expect(p).toMatchObject({ status: "proposed", newMerchant: true, amountMinor: 1475, currency: "CAD", cap: { currency: "CAD", amountMinor: 1475, fxRate: null }, paymentMethodId: null, route: null, refundable: false });
      expect(p.routes).toEqual([
        { kind: "network_token", available: true, reason: null, label: "Card network token", detail: "Visa ••4242", params: { networkBusinessProfile: "profile_test_mockseller0000" } },
        { kind: "merchant_account", available: true, reason: null, label: "Your Test Coffee Co account", detail: "card on file", params: { account: "Test Coffee Co", savedMethod: null } },
      ]);
      const r = await approvePayment(passkeyDeps(c, userId), p, nt(pickDefaultMethod(await c.paymentMethods(), p)));
      expect(r).toMatchObject({ status: "authorized", approvedVia: "passkey", route: "network_token", paymentMethodId: visa.id, method: { last4: "4242" } });
      await until(async () => (await c.payment(p.id)).status === "succeeded");
      const paid = await c.payment(p.id);
      expect(paid.amountCapturedMinor).toBe(1475);
      expect(paid.receiptUrl).toMatch(/\/__mock\/receipt\/pay_/);
      expect(paid).toMatchObject({ verifiedBy: "stripe", reference: expect.stringMatching(/^MOCK-[0-9A-F]{8}$/), refundable: false });
      expect((await c.passkeys())[0]!.lastUsedAt).not.toBeNull();
      await expect(c.approvePayment(p.id, { route: "network_token", paymentMethodId: visa.id, ts: Math.floor(Date.now() / 1000), proof: { kind: "passkey", response: {} } })).rejects.toMatchObject({ status: 409 });
      // Routed payments are refunded by the merchant, not by Hermes.
      await expect(c.refundPayment(p.id, { amountMinor: 475 })).rejects.toMatchObject({ status: 409, code: "refund_by_merchant" });
      expect((await c.payment(p.id)).status).toBe("succeeded");
      // Second payment to the same merchant is not "new".
      expect(server.addPayment(userId).newMerchant).toBe(false);
      await expect(c.request("api", `/v1/mandates/${p.id}/sign`, { method: "POST", json: { sig: "x", ts: 1 } })).rejects.toMatchObject({ status: 410, code: "update_required" });
      expect((await c.mandates()).length).toBe(2);
    });

    it("3-D Secure: complete → authorized, fail → failed; declining card → failed; decline; expiry", async () => {
      const { c, userId } = await signedUp(22, "tds@example.com");
      await addPasskey(c);
      const tds = await addCard(c, "visa_3ds");
      const a = server.addPayment(userId);
      let seen: Payment | null = null;
      const deps = { ...passkeyDeps(c, userId), handleNextAction: async (x: Payment) => { seen = x; return { fake3ds: "complete" as const }; } };
      expect((await approvePayment(deps, a, nt(tds.id))).status).toBe("authorized");
      expect(seen!.status).toBe("requires_action");
      expect(seen!.nextAction).toEqual({ type: "use_stripe_sdk", hashedValue: expect.stringMatching(/^fake_hv_/) });
      expect((await approvePayment(passkeyDeps(c, userId, "fail"), server.addPayment(userId), nt(tds.id)))).toMatchObject({ status: "failed", failureReason: expect.stringMatching(/3-D Secure/) });

      const bad = await addCard(c, "declined");
      expect(await approvePayment(passkeyDeps(c, userId), server.addPayment(userId), nt(bad.id))).toMatchObject({ status: "failed", failureReason: "Your card was declined." });

      const d = server.addPayment(userId);
      expect((await c.declinePayment(d.id)).status).toBe("declined");
      await expect(c.declinePayment(d.id)).rejects.toMatchObject({ status: 409 });

      const e = server.addPayment(userId, { ttlMs: 60 });
      await new Promise((r) => setTimeout(r, 120));
      expect((await c.payment(e.id)).status).toBe("expired");
      await expect(c.approvePayment(e.id, { route: "network_token", paymentMethodId: tds.id, ts: Math.floor(Date.now() / 1000), proof: { kind: "passkey", response: {} } })).rejects.toMatchObject({ status: 409, code: "expired" });
      await expect(approvePayment(passkeyDeps(c, userId), { ...e, status: "proposed" }, nt(tds.id))).rejects.toBeInstanceOf(PaymentApprovalError);
    });

    it("caps are enforced server-side (per purchase, monthly, FX-converted)", async () => {
      const { c, userId } = await signedUp(23, "cap@example.com");
      await addPasskey(c);
      const visa = await addCard(c, "visa");
      const big = server.addPayment(userId, { amountMinor: 25_000 });
      await expect(approvePayment(passkeyDeps(c, userId), big, nt(visa.id))).rejects.toMatchObject({ status: 403, code: "over_cap", message: expect.stringMatching(/above your per-purchase limit of \$100\.00\. You can raise it in Settings → Spending limits\./) });
      const fresh = await c.payment(big.id);
      expect(fresh.status).toBe("proposed");
      expect(fresh.overLimit).toMatchObject({ kind: "per_purchase", currency: "CAD", perPurchaseMinor: 10_000, raiseTo: { perPurchaseMinor: 25_000 } });
      const usd = server.addPayment(userId, { amountMinor: 8_000, currency: "USD" });
      expect(usd.cap).toEqual({ currency: "CAD", amountMinor: 10_960, fxRate: 1.37 });
      await expect(approvePayment(passkeyDeps(c, userId), usd, nt(visa.id))).rejects.toMatchObject({ code: "over_cap" });
      await c.updateSettings({ spendCapPerTxn: 100, spendCapMonthly: 150 });
      for (const amt of [9_000, 5_000]) expect((await approvePayment(passkeyDeps(c, userId), server.addPayment(userId, { amountMinor: amt }), nt(visa.id))).status).toBe("authorized");
      await expect(approvePayment(passkeyDeps(c, userId), server.addPayment(userId, { amountMinor: 2_000 }), nt(visa.id))).rejects.toMatchObject({ code: "over_cap", message: expect.stringMatching(/monthly limit/), details: { kind: "monthly" } });
    });

    it("raise limit and approve: one passkey approval raises the limit; declining an over-limit request says why", async () => {
      const { c, userId } = await signedUp(26, "raise@example.com");
      await addPasskey(c);
      const visa = await addCard(c, "visa");
      await c.updateSettings({ spendCapPerTxn: 5, spendCapMonthly: 500 });
      const p = await c.payment(server.addPayment(userId, { amountMinor: 1_000 }).id);
      expect(p.overLimit).toEqual({ kind: "per_purchase", currency: "CAD", perPurchaseMinor: 500, monthlyMinor: 50_000, monthUsedMinor: 0, raiseTo: { perPurchaseMinor: 1_000, monthlyMinor: 50_000 } });
      const raise = limitRaise(p)!;
      expect((await approvePayment(passkeyDeps(c, userId), p, { ...nt(visa.id), raise })).status).toBe("authorized");
      expect(await c.settings()).toMatchObject({ spendCapPerTxn: 10, spendCapMonthly: 500 });
      const q = await c.payment(server.addPayment(userId, { amountMinor: 2_000 }).id);
      expect(q.overLimit?.kind).toBe("per_purchase");
      expect(await c.declinePayment(q.id)).toMatchObject({ status: "declined", failureReason: "Declined: it is above the user's per-purchase limit of $10.00." });
    });

    it("passkeys need a passkey to approve and a recent sign-in to add; payment key; device proof", async () => {
      const { c, userId } = await signedUp(24, "pk@example.com");
      const visa = await addCard(c, "visa");
      const p = server.addPayment(userId);
      await expect(c.passkeyAssertOptions(p.id, "network_token", visa.id, Math.floor(Date.now() / 1000))).rejects.toMatchObject({ status: 409, code: "conflict", message: expect.stringMatching(/Add a passkey first/) });
      const k = await addPasskey(c);
      expect(await c.passkeys()).toEqual([expect.objectContaining({ id: k.id, name: "Laptop" })]);
      await c.deletePasskey(k.id);
      expect(await c.passkeys()).toEqual([]);
      await expect(c.approvePayment(p.id, { route: "network_token", paymentMethodId: visa.id, ts: Math.floor(Date.now() / 1000), proof: { kind: "device", sig: "0123456789abc" } })).rejects.toMatchObject({ code: "payment_key_required" });
      await c.registerPaymentKey("A".repeat(43));
      expect((await c.approvePayment(p.id, { route: "network_token", paymentMethodId: visa.id, ts: Math.floor(Date.now() / 1000), proof: { kind: "device", sig: "0123456789abc" } })).approvedVia).toBe("device");
      await fetch(`${urls.apiUrl}/__mock/stale-auth`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "pk@example.com" }) });
      await expect(c.passkeyRegisterOptions()).rejects.toMatchObject({ status: 403, code: "reauth_required" });
      await expect(c.registerPaymentKey("B".repeat(43))).rejects.toMatchObject({ code: "reauth_required" });
      // Step-up: no passkey → still reauth; with one, an assertion stands in for the recent sign-in (single use).
      await expect(c.request("api", "/v1/passkeys/step-up/options", { method: "POST", json: {} })).rejects.toMatchObject({ code: "reauth_required" });
      const fresh = mk(26);
      await fresh.login("pk@example.com", "password123");
      await addPasskey(fresh);
      await fetch(`${urls.apiUrl}/__mock/stale-auth`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "pk@example.com" }) });
      const su = await c.request<{ challenge: string; userVerification: string }>("api", "/v1/passkeys/step-up/options", { method: "POST", json: {} });
      expect(su.userVerification).toBe("required");
      const proof = { id: "cred-1", type: "public-key", response: {} };
      expect(await c.request("api", "/v1/passkeys/register/options", { method: "POST", json: { name: "Second", proof } })).toMatchObject({ challenge: expect.any(String) });
      await expect(c.request("api", "/v1/passkeys/register/options", { method: "POST", json: { name: "Again", proof } })).rejects.toMatchObject({ code: "reauth_required" });
    });

    it("WS payment events never carry the client secret; payment_method events on add/default/remove", async () => {
      const { c, userId } = await signedUp(27, "ws@example.com");
      const frames: Array<{ kind: string; body?: unknown }> = [];
      const conn = c.connect({ onFrame: (f) => frames.push(f) });
      await until(() => frames.length > 0);
      await addPasskey(c);
      const tds = await addCard(c, "visa_3ds");
      const visa = await addCard(c, "visa");
      await c.setDefaultPaymentMethod(visa.id);
      await c.removePaymentMethod(visa.id);
      await until(() => frames.filter((f) => f.kind === "payment_method").length >= 4);
      expect(frames.filter((f) => f.kind === "payment_method").map((f) => f.body)).toEqual([
        { action: "added", id: tds.id }, { action: "added", id: visa.id }, { action: "default", id: visa.id }, { action: "removed", id: visa.id },
      ]);
      const p = server.addPayment(userId);
      const r = await c.approvePayment(p.id, { route: "network_token", paymentMethodId: tds.id, ts: Math.floor(Date.now() / 1000), proof: { kind: "passkey", response: { id: "cred-1" } } });
      expect(r.nextAction?.hashedValue).toMatch(/^fake_hv_/); // the approving device gets it directly
      await until(() => frames.some((f) => f.kind === "payment" && (f.body as Payment).status === "requires_action"));
      expect(frames.filter((f) => f.kind === "payment").every((f) => (f.body as Payment).nextAction === null)).toBe(true);
      expect((await c.payments()).every((x) => x.nextAction === null)).toBe(true);
      expect((await c.payment(p.id)).nextAction?.hashedValue).toMatch(/^fake_hv_/); // other devices fetch it
      conn.close();
    });

    it("chat 'buy …' runs request_payment around a payment tied to the session and answers with the outcome", async () => {
      const { c, userId } = await signedUp(25, "chat@example.com");
      await new Promise((r) => setTimeout(r, 250));
      await addPasskey(c);
      const visa = await addCard(c, "visa");
      const s = await c.createSession();
      const frames: Array<{ kind: string; body?: unknown }> = [];
      const conn = c.connect({ onFrame: (f) => frames.push(f) });
      const events: ChatEvent[] = [];
      let text = "";
      await c.chat(s.id, "Please buy me a coffee", (e) => {
        events.push(e);
        if (e.type === "assistant.delta") text += (e as { delta: string }).delta;
        if (e.type === "tool.started") {
          void until(() => frames.some((f) => f.kind === "payment")).then(async () => {
            const p = frames.find((f) => f.kind === "payment")!.body as Payment;
            expect(p).toMatchObject({ sessionId: s.id, toolCallId: "call_0", merchant: { name: "Test Coffee Co", domain: "test.example" } });
            await approvePayment(passkeyDeps(c, userId), p, nt(visa.id));
          });
        }
      });
      conn.close();
      expect(events.filter((e) => e.type === "tool.started" || e.type === "tool.completed").map((e) => [e.type, (e as { name: string }).name])).toEqual([["tool.started", "request_payment"], ["tool.completed", "request_payment"]]);
      expect(text).toMatch(/I paid \*\*\$14\.75\*\* to Test Coffee Co with Visa ••4242/);
      const msgs = await c.messages(s.id);
      const tool = msgs.find((m) => m.role === "tool")!;
      expect(JSON.parse(String(tool.content))).toMatchObject({ status: "succeeded", method: "Visa ••4242" });
      expect(JSON.parse(String(tool.content))).toMatchObject({ route: "network_token", verified_by: "stripe", reference: expect.stringMatching(/^MOCK-/) });
      expect(String(tool.content)).not.toMatch(/fake_pi_|fake_hv_|secret|pm_fake|spt_/);
      expect(paymentsForSession(await c.payments(), s.id)).toHaveLength(1);

      // Declining ends the turn with a "didn't buy" answer.
      let t2 = "";
      await c.chat(s.id, "buy a laptop for $250", (e) => {
        if (e.type === "assistant.delta") t2 += (e as { delta: string }).delta;
        if (e.type === "tool.started") void until(async () => (await c.payments({ status: "proposed" })).length > 0).then(async () => { await c.declinePayment((await c.payments({ status: "proposed" }))[0]!.id); });
      });
      expect(t2).toMatch(/You declined the \$250\.00 payment/);
    });

    it("cancel: an approved payment the merchant hasn't completed can be canceled; nothing else can", async () => {
      const { c, userId } = await signedUp(29, "cancel@example.com");
      await addPasskey(c);
      const held = server.addPayment(userId, { captureMs: 0 });
      await expect(c.cancelPayment(held.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/decline it instead/) });
      expect(await approvePayment(passkeyDeps(c, userId), held, { route: "merchant_account", paymentMethodId: null })).toMatchObject({ status: "authorized" });
      await new Promise((r) => setTimeout(r, 100)); // the simulated merchant would have completed by now (captureMs 30)
      expect((await c.payment(held.id)).status).toBe("authorized");
      expect(await c.cancelPayment(held.id)).toMatchObject({ status: "canceled", failureReason: "You canceled this payment." });
      await expect(c.cancelPayment(held.id)).rejects.toMatchObject({ status: 409 });
      const done = server.addPayment(userId);
      await approvePayment(passkeyDeps(c, userId), done, { route: "merchant_account", paymentMethodId: null });
      await until(async () => (await c.payment(done.id)).status === "succeeded");
      await expect(c.cancelPayment(done.id)).rejects.toMatchObject({ status: 409 });
    });

    it("routes: preference order from settings, merchant account → reported by Hermes, route-bound hash, old clients → 410", async () => {
      const { c, userId } = await signedUp(28, "routes@example.com");
      await addPasskey(c);
      await expect(c.updateSettings({ paymentRoutes: ["merchant_api", "merchant_api", "network_token"] as never })).rejects.toMatchObject({ status: 400 });
      await expect(c.updateSettings({ paymentRoutes: ["network_token"] as never })).rejects.toMatchObject({ status: 400 });
      expect((await c.updateSettings({ paymentRoutes: ["merchant_account", "network_token", "merchant_api"] })).paymentRoutes).toEqual(["merchant_account", "network_token", "merchant_api"]);
      const p = server.addPayment(userId, { routes: { networkToken: { networkBusinessProfile: "profile_test_shop000000" }, merchantAccount: { account: "Uber", savedMethod: "Visa ••1234" } } });
      expect(p.routes.map((r) => [r.kind, r.label, r.detail])).toEqual([["merchant_account", "Your Uber account", "card on file · Visa ••1234"], ["network_token", "Card network token", null]]);
      // The challenge binds the route: a different route gives a different hash.
      const ts = Math.floor(Date.now() / 1000);
      const o = await c.passkeyAssertOptions(p.id, "merchant_account", null, ts);
      expect(o.challenge).toBe(paymentChallenge(paymentHash(p, userId, "merchant_account", null), ts));
      expect(paymentHash(p, userId, "merchant_account", null)).not.toBe(paymentHash(p, userId, "network_token", "pm_x"));
      // Old builds approve without a route.
      await expect(c.request("api", `/v1/payments/${p.id}/approve`, { method: "POST", json: { paymentMethodId: null, ts, proof: { kind: "passkey", response: {} } } })).rejects.toMatchObject({ status: 410, code: "update_required" });
      await expect(c.approvePayment(p.id, { route: "merchant_api", paymentMethodId: null, ts, proof: { kind: "passkey", response: {} } })).rejects.toMatchObject({ status: 400 });
      await expect(c.approvePayment(p.id, { route: "merchant_account", paymentMethodId: "pm_fake_x", ts, proof: { kind: "passkey", response: {} } })).rejects.toMatchObject({ status: 400 });
      const r = await approvePayment(passkeyDeps(c, userId), p, { route: "merchant_account", paymentMethodId: "ignored" });
      expect(r).toMatchObject({ status: "authorized", route: "merchant_account", paymentMethodId: null, method: null });
      await until(async () => (await c.payment(p.id)).status === "succeeded");
      expect(await c.payment(p.id)).toMatchObject({ verifiedBy: "hermes", reference: expect.stringMatching(/^MOCK-/), amountCapturedMinor: 1475, receiptUrl: expect.stringMatching(/__mock\/receipt/), refundable: false });
      await expect(c.refundPayment(p.id)).rejects.toMatchObject({ code: "refund_by_merchant" });
      // Invalid / missing-route proposals are rejected.
      const bad = await fetch(`${urls.apiUrl}/v1/test/payments`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userEmail: "routes@example.com", amountMinor: 100, routes: {} }) });
      expect(bad.status).toBe(400);
      // Only a Duffel offer, but Duffel isn't connected: nobody could pay it, so it's refused like control does.
      expect(() => server.addPayment(userId, { routes: { merchantApi: { provider: "duffel", reference: "off_0000000000abc", passengers: [{ givenName: "Ada", familyName: "Lovelace", bornOn: "1990-12-10" }] } } })).toThrow(/None of the offered ways to pay is available: Connect Duffel/);
    });

    it("flight in chat proposes a Duffel offer: hidden until Duffel is connected, then verified with Duffel", async () => {
      const { c, userId } = await signedUp(29, "fly@example.com");
      await new Promise((r) => setTimeout(r, 250));
      await addPasskey(c);
      const s = await c.createSession();
      let text = "";
      let seen: Payment | null = null;
      await c.chat(s.id, "Book me a flight to Seattle", (e) => {
        if (e.type === "assistant.delta") text += (e as { delta: string }).delta;
        if (e.type === "tool.started") {
          void until(async () => (await c.payments({ status: "proposed" })).length > 0).then(async () => {
            const p = (await c.payments({ status: "proposed" }))[0]!;
            seen = p;
            expect(p.routes.map((r) => [r.kind, r.available])).toEqual([["network_token", true], ["merchant_api", false]]);
            expect(p.routes[1]).toMatchObject({ label: "Your Duffel balance", detail: "Flights via Duffel", reason: expect.stringMatching(/Connect Duffel/), params: {
              provider: "duffel", reference: expect.stringMatching(/^off_/), passengers: [{ givenName: "Pay", familyName: "Tester", bornOn: "1990-04-02" }],
              offer: { totalMinor: 8900, currency: "CAD", slices: [expect.objectContaining({ origin: "YVR", destination: "SEA" })] },
            } });
            await expect(c.approvePayment(p.id, { route: "merchant_api", paymentMethodId: null, ts: Math.floor(Date.now() / 1000), proof: { kind: "passkey", response: {} } })).rejects.toMatchObject({ status: 400, code: "invalid", message: expect.stringMatching(/Connect Duffel/) });
            await c.request("api", "/v1/connections/duffel/complete", { method: "POST", json: {} });
            const now = await c.payment(p.id);
            expect(now.routes.find((r) => r.kind === "merchant_api")!.available).toBe(true);
            await approvePayment(passkeyDeps(c, userId), now, { route: "merchant_api", paymentMethodId: null });
          });
        }
      });
      expect(seen).not.toBeNull();
      const paid = await c.payment(seen!.id);
      expect(paid).toMatchObject({ status: "succeeded", route: "merchant_api", verifiedBy: "duffel", receiptUrl: null, merchant: { name: "Mock Air" }, amountMinor: 8900 });
      expect(text).toMatch(/I paid \*\*\$89\.00\*\* to Mock Air from your Duffel balance \(order MOCK-/);
      // A proposal may offer only the Duffel route (available now that Duffel is connected).
      const next = server.addPayment(userId, { routes: { merchantApi: { provider: "duffel", reference: "off_0000000000abc", passengers: [{ givenName: "Ada", familyName: "Lovelace", bornOn: "1990-12-10" }] } } });
      expect(next.routes).toEqual([expect.objectContaining({ kind: "merchant_api", available: true })]);
    });
  });

  describe("files (docs/FILES.md)", () => {
    const MiB = 1024 * 1024;
    let c: HermesClient;
    beforeAll(async () => {
      c = mk(21);
      await c.signup("files@example.com", "password123", "F");
      await until(async () => (await c.instance()).status === "running");
    });

    it("single-shot + chunked uploads, meta, list, download with Range, thumbnails, delete", async () => {
      const s = await c.createSession();
      const small = await c.uploadFile({ name: "notes.txt", size: 11, mime: "text/plain", data: new TextEncoder().encode("hello files") }, { sessionId: s.id });
      expect(small).toMatchObject({ name: "notes.txt", size: 11, kind: "text", direction: "in", sessionId: s.id, hasThumb: false });
      expect(small.id).toMatch(/^f_[a-z2-7]{20}$/);
      expect(small.path).toBe(`/opt/data/files/${small.id}/notes.txt`);

      const size = 8 * MiB + 5000;
      const big = new Uint8Array(size);
      for (let i = 0; i < size; i++) big[i] = i % 251;
      const progress: number[] = [];
      const bigInfo = await c.uploadFile({ name: "big.bin", size, data: new Blob([big]) }, { onProgress: (n) => progress.push(n) });
      expect(bigInfo.size).toBe(size);
      // Adaptive chunks (256 KiB first, growing): progress starts at 0, only grows, and ends at the full size.
      expect(progress[0]).toBe(0);
      expect(progress.length).toBeGreaterThan(2);
      expect(progress.every((n, i) => i === 0 || n > progress[i - 1])).toBe(true);
      expect(progress.at(-1)).toBe(size);
      const back = new Uint8Array(await (await c.fetchFile(bigInfo.id)).arrayBuffer());
      expect(back.byteLength).toBe(size);
      expect(back[size - 1]).toBe((size - 1) % 251);

      expect((await c.fileMeta(small.id)).sha256).toMatch(/^[0-9a-f]{64}$/);
      expect((await c.listFiles({ sessionId: s.id })).map((f) => f.id)).toEqual([small.id]);
      expect((await c.listFiles({ direction: "in" })).map((f) => f.id)).toEqual([bigInfo.id, small.id]);

      const ranged = await c.fetchFile(small.id, { headers: { range: "bytes=6-" } });
      expect(ranged.status).toBe(206);
      expect(ranged.headers.get("content-range")).toBe("bytes 6-10/11");
      expect(await ranged.text()).toBe("files");
      const dl = await c.fetchFile(small.id, { download: true });
      expect(dl.headers.get("content-disposition")).toContain('filename="notes.txt"');
      expect(dl.headers.get("x-content-type-options")).toBe("nosniff");
      await expect(c.fetchFile(small.id, { thumb: true })).rejects.toMatchObject({ status: 404, code: "no_thumbnail" });

      await c.deleteFile(small.id);
      await expect(c.fileMeta(small.id)).rejects.toMatchObject({ status: 404 });
      await expect(c.fileMeta("f_nope")).rejects.toMatchObject({ status: 404 });
    });

    it("public links: create, open without auth (no-store), revoke and delete stop them", async () => {
      const f = await c.uploadFile({ name: "share.txt", size: 5, data: new Blob([new TextEncoder().encode("hello")]) });
      const link = await c.createFileLink(f.id);
      expect(link.url).toMatch(/\/s\/[A-Za-z0-9_-]{43}$/);
      expect(await c.listFileLinks(f.id)).toHaveLength(1);
      expect((await c.listFileLinks()).map((l) => l.id)).toContain(link.id);
      const token = link.url.split("/s/")[1]!;
      const meta = await (await fetch(`${urls.apiUrl}/v1/public/file-links/${token}`)).json();
      expect(meta).toMatchObject({ name: "share.txt", size: 5, previewable: false, previewUrl: null });
      const bytes = await fetch(meta.downloadUrl);
      expect(bytes.headers.get("cache-control")).toBe("no-store");
      expect(bytes.headers.get("content-disposition")).toMatch(/^attachment/);
      expect(await bytes.text()).toBe("hello");
      expect((await c.listFileLinks(f.id))[0]!.opens).toBe(1);
      await c.revokeFileLink(link.id);
      expect((await fetch(meta.downloadUrl)).status).toBe(410);
      expect((await fetch(`${urls.apiUrl}/v1/public/file-links/${token}`)).status).toBe(410);
      const second = await c.createFileLink(f.id, { expiresInDays: 1 });
      await c.deleteFile(f.id);
      expect((await fetch(`${urls.apiUrl}/v1/public/file-links/${second.url.split("/s/")[1]}`)).status).toBe(410);
      expect((await fetch(`${urls.apiUrl}/v1/public/file-links/${"Z".repeat(43)}`)).status).toBe(404);
    });

    it("409 carries `received`; complete checks size; abort deletes", async () => {
      const up = await c.request<{ uploadId: string; chunkSize: number }>("edge", "/u/hermes-cloud/files/uploads", { method: "POST", json: { name: "x.bin", size: 10 } });
      expect(up.chunkSize).toBe(8 * MiB);
      const put = (offset: number, n: number) => c.raw("edge", `/u/hermes-cloud/files/uploads/${up.uploadId}?offset=${offset}`, { method: "PUT", body: new Uint8Array(n), headers: { "content-type": "application/octet-stream" } });
      await put(0, 4);
      await expect(put(0, 4)).rejects.toMatchObject({ status: 409, body: { received: 4 } });
      await expect(c.request("edge", `/u/hermes-cloud/files/uploads/${up.uploadId}/complete`, { method: "POST", json: {} })).rejects.toMatchObject({ status: 400, code: "size_mismatch" });
      await c.request("edge", `/u/hermes-cloud/files/uploads/${up.uploadId}`, { method: "DELETE" });
      await expect(put(4, 6)).rejects.toMatchObject({ status: 404 });
    });

    it("resolve registers workspace paths (MEDIA:) and refuses secrets", async () => {
      const a = await c.resolveFile("/opt/data/workspace/out/plot.png");
      expect(a).toMatchObject({ name: "plot.png", kind: "image", direction: "out", hasThumb: true });
      expect((await c.resolveFile("/opt/data/workspace/out/plot.png")).id).toBe(a.id);
      expect((await c.fetchFile(a.id, { thumb: true })).headers.get("content-type")).toBe("image/png");
      await expect(c.resolveFile("/opt/data/.env")).rejects.toMatchObject({ status: 403 });
    });

    it("chat with attachments: parts in history, unknown ids rejected, reply links output files", async () => {
      const s = await c.createSession();
      const png = await c.resolveFile("/tmp/photo.png"); // any stored file works as an attachment
      const doc = await c.uploadFile({ name: "data.csv", size: 7, data: new TextEncoder().encode("a,b\n1,2") }, { sessionId: s.id });
      await expect(c.chat(s.id, "hi", () => undefined, undefined, ["f_aaaaaaaaaaaaaaaaaaaa"])).rejects.toMatchObject({ status: 400, code: "unknown_attachment" });
      let text = "";
      await c.chat(s.id, "", (e) => { if (e.type === "assistant.delta") text += (e as { delta: string }).delta; }, undefined, [png.id, doc.id]);
      expect(text).toContain("**photo.png**");
      expect(text).toContain("**data.csv**");
      const ids = hermesFileIds(text);
      expect(ids).toHaveLength(2);
      expect(text).toMatch(/\[report\.pdf\]\(hermes-file:f_[a-z2-7]{20}\)/);
      expect(text).toMatch(/!\[chart\]\(hermes-file:f_[a-z2-7]{20}\)/);
      const outs = await c.listFiles({ sessionId: s.id, direction: "out" });
      expect(outs.map((f) => f.name).sort()).toEqual(["chart.png", "report.pdf"]);
      expect(new TextDecoder().decode((await (await c.fetchFile(outs.find((f) => f.name === "report.pdf")!.id)).arrayBuffer()).slice(0, 5))).toBe("%PDF-");

      const hist = await c.messages(s.id);
      const user = hist[0]!;
      expect(Array.isArray(user.content)).toBe(true);
      const parts = user.content as Array<{ type: string; text?: string }>;
      expect(parts.map((p) => p.type)).toEqual(["text", "image_url"]);
      const parsed = parseAttachments(parts[0]!.text!);
      expect(parsed.text).toBe("");
      expect(parsed.files.map((f) => f.name)).toEqual(["photo.png", "data.csv"]);
      expect(parts[0]!.text).toContain("a,b\n1,2"); // digest
      expect((await c.sessions()).find((x) => x.id === s.id)!.title).toBe("photo.png, data.csv");

      // Text + attachment, and "make a file" without attachments; array `message` accepted.
      await c.chat(s.id, "what is this?", () => undefined, undefined, [doc.id]);
      const lastUser = (await c.messages(s.id)).filter((m) => m.role === "user").at(-1)!;
      expect((lastUser.content as Array<{ text?: string }>)[0]!.text).toBe("what is this?");
      const res = await c.raw("edge", `/u/api/sessions/${s.id}/chat/stream`, { method: "POST", json: { message: [{ type: "text", text: "please make a file" }] } });
      expect(await res.text()).toContain("hermes-file:");
    });
  });

  it("refresh with device signature, revoke, admin guard", async () => {
    const c = mk(7);
    await c.signup("e@example.com", "password123", "E");
    await c.refresh();
    expect((await c.me()).user.email).toBe("e@example.com");
    await expect(c.admin.users()).rejects.toMatchObject({ status: 403 });
    const admin = mk(8);
    await admin.login("admin@hermes.test", "admin-password");
    expect((await admin.admin.users()).length).toBeGreaterThan(2);
    const other = mk(9);
    await other.login("e@example.com", "password123");
    const devs = await c.devices();
    expect(devs.length).toBe(2);
    await c.revokeDevice(devs.find((d) => !d.current)!.id);
    await expect(other.me()).rejects.toMatchObject({ status: 401 });
  });

  describe("plans + billing (fake processor)", () => {
    const signedUp = async (seed: number, email: string) => {
      const c = mk(seed);
      await c.signup(email, "password123", "B");
      return c;
    };
    const card = async (c: HermesClient, kind: "visa" | "visa_3ds" | "declined" = "visa") => c.syncPaymentMethod((await c.setupPaymentMethod("web", "off_session")).setupIntentId, kind);

    it("config lists plans; Free → card-required trial → upgrade, scheduled downgrade, cancel/resume, gates", async () => {
      const c = await signedUp(41, "plans1@example.com");
      expect((await c.config()).plans?.map((p) => p.id)).toEqual(["free", "plus", "pro"]);
      expect(await c.billing()).toMatchObject({ plan: "free", status: "free", trialEligible: true });
      await expect(c.subscribe({ plan: "plus", interval: "month" })).rejects.toMatchObject({ code: "card_required" });
      await expect(c.updateSettings({ bestOfTwo: true })).rejects.toMatchObject({ status: 403, code: "upgrade_required" });
      await card(c);
      const r = await c.subscribe({ plan: "plus", interval: "month" });
      expect(r.billing).toMatchObject({ plan: "plus", status: "trialing", paymentMethod: { last4: "4242" }, nextCharge: { amountMinor: 1499 } });
      expect((await c.changePlan("pro", "month")).billing).toMatchObject({ plan: "pro", status: "trialing" });
      expect((await c.updateSettings({ bestOfTwo: true })).bestOfTwo).toBe(true);
      expect((await c.changePlan("plus", "year")).billing.scheduledChange).toMatchObject({ plan: "plus", interval: "year" });
      expect(await c.cancelPlan()).toMatchObject({ cancelAtPeriodEnd: true, nextCharge: null });
      expect(await c.resumePlan()).toMatchObject({ cancelAtPeriodEnd: false });
      const u = await c.billingUsage(14);
      expect(u.days).toHaveLength(14);
      expect(JSON.stringify(u)).not.toMatch(/cost|claude/i);
      expect((await c.invoices())[0]).toMatchObject({ amountMinor: 0, status: "paid" });
    });

    it("cancel twice (cancelPlan and change-to-free), then resume, restores the scheduled switch", async () => {
      const c = await signedUp(143, "cancel-twice@example.com");
      await card(c);
      await c.subscribe({ plan: "pro", interval: "month" });
      await c.changePlan("plus", "month");
      expect((await c.billing()).scheduledChange).toMatchObject({ plan: "plus", interval: "month" });
      expect(await c.cancelPlan()).toMatchObject({ cancelAtPeriodEnd: true, scheduledChange: null });
      expect(await c.cancelPlan()).toMatchObject({ cancelAtPeriodEnd: true, scheduledChange: null });
      expect((await c.changePlan("free", "month")).billing).toMatchObject({ cancelAtPeriodEnd: true, scheduledChange: null });
      expect(await c.resumePlan()).toMatchObject({ plan: "pro", cancelAtPeriodEnd: false, scheduledChange: { plan: "plus", interval: "month" } });
    });

    it("one trial per account; no trial asks first; 3-D Secure confirm via fake3ds; declined no-trial → 402", async () => {
      const c = await signedUp(42, "plans2@example.com");
      await card(c, "visa_3ds");
      const r = await c.subscribe({ plan: "pro", interval: "year" });
      expect(r).toMatchObject({ intentType: "setup", clientSecret: expect.stringMatching(/^fake_seti_/) });
      expect((await c.syncBilling({ fake3ds: "complete" })).status).toBe("trialing");
      await c.cancelPlan();
      const userId = server.userIdByEmail("plans2@example.com")!;
      server.billing.advance(userId, 31 * 86_400_000);
      expect(await c.billing()).toMatchObject({ plan: "free", status: "canceled" });
      await expect(c.subscribe({ plan: "plus", interval: "month" })).rejects.toMatchObject({ code: "trial_unavailable" });
      const d = await card(c, "declined");
      await expect(c.subscribe({ plan: "plus", interval: "month", paymentMethodId: d.id, acceptNoTrial: true })).rejects.toMatchObject({ status: 402 });
      const ok = await c.subscribe({ plan: "plus", interval: "month", acceptNoTrial: true });
      expect(ok.billing.status === "active" || ok.intentType === "payment").toBe(true);
    });

    it("renewal with a declining card → past due → lapse → Free; new card while past due → active", async () => {
      const c = await signedUp(43, "plans3@example.com");
      const d = await card(c, "declined");
      await c.subscribe({ plan: "plus", interval: "month", paymentMethodId: d.id });
      const userId = server.userIdByEmail("plans3@example.com")!;
      expect(server.billing.advance(userId, 31 * 86_400_000)).toMatchObject({ status: "past_due" });
      const v = await card(c, "visa");
      expect(await c.setBillingPaymentMethod(v.id)).toMatchObject({ status: "active" });
      await c.setBillingPaymentMethod(d.id);
      server.billing.advance(userId, 32 * 86_400_000);
      expect(server.billing.lapse(userId)).toMatchObject({ plan: "free", status: "canceled" });
    });

    it("in-app purchases: store plan shows in sources, blocks other stores (409 already_subscribed), Stripe actions → store_managed", async () => {
      const c = await signedUp(44, "plans4@example.com");
      expect((await c.billing()).sources).toEqual([]);
      const intent = await c.purchaseIntent("apple", "pro");
      expect(intent).toMatchObject({ ok: true, existing: null, obfuscatedAccountId: expect.stringMatching(/^[0-9a-f]{64}$/) });
      const b = await c.verifyApplePurchase("mock:tavix_pro_monthly");
      expect(b).toMatchObject({ plan: "pro", status: "active", sources: [{ provider: "apple", plan: "pro", status: "active", manage: { kind: "apple_settings", url: "https://apps.apple.com/account/subscriptions" } }] });
      await expect(c.purchaseIntent("google", "plus")).rejects.toMatchObject({ status: 409, code: "already_subscribed" });
      const e = await c.purchaseIntent("stripe", "plus").catch((x) => x);
      expect(alreadySubscribedSource(e)).toMatchObject({ provider: "apple", plan: "pro" });
      expect(e.message).toBe("You already have Pro through the App Store. Manage it there.");
      await card(c);
      await expect(c.subscribe({ plan: "plus", interval: "month" })).rejects.toMatchObject({ code: "already_subscribed" });
      await expect(c.cancelPlan()).rejects.toMatchObject({ code: "store_managed" });
      expect(await c.billingPortal()).toMatchObject({ kind: "apple_settings" });
      expect((await c.updateSettings({ bestOfTwo: true })).bestOfTwo).toBe(true);
      server.billing.setStoreStatus(server.userIdByEmail("plans4@example.com")!, "expired");
      expect(await c.billing()).toMatchObject({ plan: "free", sources: [] });
    });
  });
});

describe("live browser", () => {
  it("a browse turn opens scripted tabs: busy tabs refuse the user, quiet and handed-off ones take input", async () => {
    const c = mk(41);
    await c.signup("browse@example.com", "password123", "Br");
    await new Promise((r) => setTimeout(r, 250));
    expect((await c.browserView()).state).toBe("none");
    const s = await c.createSession();
    await c.chat(s.id, "please browse the web", () => {});
    await until(async () => (await c.browserView()).tabs.some((t) => t.handoff));
    const v = await c.browserView();
    expect(v.state).toBe("ready");
    expect(v.tabs.map((t) => t.id)).toEqual(expect.arrayContaining(["t-flights", "t-hotels", "t-login"]));
    expect(v.tabs.find((t) => t.id === "t-login")!.busy).toBe(false);
    expect(v.tabs.find((t) => t.id === "t-flights")!.busy).toBe(true);
    await expect(c.browserInput({ tab: "t-flights", type: "text", text: "x" })).rejects.toMatchObject({ status: 409, code: "agent_busy" });
    await c.browserInput({ tab: "t-login", type: "click", x: 5, y: 5, w: 640, h: 400 });
    expect((await c.browserView()).tabs.find((t) => t.id === "t-login")!.title).toContain("1 input");
    // The agent goes quiet and closes the hotels tab; the flights tab frees up.
    await until(async () => { const w = await c.browserView(); return !w.tabs.some((t) => t.busy) && !w.tabs.some((t) => t.id === "t-hotels"); });
    await c.browserInput({ tab: "t-flights", type: "text", text: "x" });
    await c.releaseBrowserTab("t-login");
    expect((await c.browserView()).tabs.find((t) => t.id === "t-login")!.handoff).toBeNull();
    await c.closeBrowserTab("t-login");
    expect((await c.browserView()).tabs.some((t) => t.id === "t-login")).toBe(false);
  });

  it("streams views and frames only for the tabs asked for", async () => {
    const c = mk(42);
    await c.signup("browse2@example.com", "password123", "Br");
    await new Promise((r) => setTimeout(r, 250));
    const s = await c.createSession();
    await c.chat(s.id, "browse something", () => {});
    const ac = new AbortController();
    const frames = new Set<string>();
    let views = 0;
    const done = c.browserStream({ tabs: ["t-flights"], signal: ac.signal, onView: () => { views++; }, onFrame: (f) => frames.add(f.tab) });
    await until(() => frames.size > 0 && views > 1);
    ac.abort();
    await done.catch(() => {});
    expect([...frames]).toEqual(["t-flights"]);
  });
});
