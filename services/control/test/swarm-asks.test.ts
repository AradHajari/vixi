// SWARM.md §14.2: instance events swarm_ask / swarm_ask_done → account events swarm.ask / swarm.ask.done on the person's
// channel; one helper_input push per ask (never while the chat is on screen, never on top of "needs your input").
import type { SwarmAskAccountEvent } from "@hermes/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXPO_PUSH_URL } from "../src/services/push";
import { helperPushRecheck, notifyHelperAsk, openHelperAsk, settleHelperAsk } from "../src/services/sessions";
import { edgeHeaders, instanceToken, instHeaders, json, listen, makeApp, signup, type TestApp } from "./helpers";

const expo: any[] = [];
let t: TestApp;
beforeAll(async () => {
  t = await makeApp({
    fetch: async (url, init) => {
      if (url !== EXPO_PUSH_URL) throw new Error(`unexpected ${url}`);
      const msgs = JSON.parse(String(init.body)) as any[];
      expo.push(...msgs);
      return json(200, { data: msgs.map(() => ({ status: "ok" })) });
    },
  });
});
afterAll(async () => { await t?.close(); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error("until: timeout"); await sleep(20); } };
let n = 0;
/** A signed-up person with an Expo token on their phone, plus helpers to post instance events. */
async function person() {
  const s = await signup(t);
  const tok = `ExponentPushToken[swarmasks${String(++n).padStart(6, "0")}xx]`;
  const r = await t.app.inject({ method: "POST", url: `/v1/devices/${s.auth.device.id}/push-token`, headers: s.headers, payload: { token: tok, provider: "expo" } });
  expect(r.statusCode, r.body).toBe(204);
  const h = instHeaders(instanceToken(t, s.auth.user.id));
  const post = (kind: string, body: unknown) => t.app.inject({ method: "POST", url: "/internal/instance/events", headers: h, payload: { kind, body } });
  const pushes = () => expo.filter((m) => m.to === tok);
  return { s, tok, h, post, pushes };
}
const ask = (requestId: string, extra: Record<string, unknown> = {}) => ({
  sessionId: "api_root",
  ask: { session_id: "api_root", request_id: requestId, kind: "approval", swarm_run_id: "sw_1", member_id: "m_2", goal: "Check the build logs", what: "Run a shell command",
    command: "tail -n 50 build.log", path: [{ member_id: "m_1", goal: "Fix CI" }, { member_id: "m_2", goal: "Check the build logs" }], at: 1, ...extra },
});

describe("swarm_ask / swarm_ask_done", () => {
  it("publishes swarm.ask to the person's channel only, pushes helper_input once with the helper deep link", async () => {
    const p = await person();
    const other = await signup(t);
    const own = await listen([`hermes:user:${p.s.auth.user.id}`]);
    const stranger = await listen([`hermes:user:${other.auth.user.id}`]);
    const r = await p.post("swarm_ask", ask("req_1"));
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().sockets).toBeGreaterThanOrEqual(0);
    const m = await own.waitFor((x) => x.message.includes('"swarm.ask"'));
    expect(JSON.parse(m.message)).toEqual({ ch: "events", kind: "swarm.ask", body: ask("req_1") });
    await until(() => p.pushes().length === 1);
    expect(p.pushes()[0]).toMatchObject({
      title: "Vixi AI: a helper needs you", body: "A helper needs your OK to continue.", priority: "high", channelId: "approvals",
      data: { url: "/app?s=api_root&helper=sw_1:m_2", kind: "helper_input", sessionId: "api_root", requestId: "req_1", swarmRunId: "sw_1", memberId: "m_2", askKind: "approval", goal: "Check the build logs", what: "Run a shell command" },
    });
    // The instance repeats the ask (reconnect, replay): screens get it again (idempotent), the phone does not.
    expect((await p.post("swarm_ask", ask("req_1"))).statusCode).toBe(200);
    await sleep(150);
    expect(p.pushes()).toHaveLength(1);
    expect(own.messages.filter((x) => x.message.includes('"swarm.ask"'))).toHaveLength(2);
    expect(stranger.messages).toHaveLength(0);

    // A burst: another helper of the same chat asks within the minute: on screens at once, one buzz is enough.
    await p.post("swarm_ask", ask("req_2", { member_id: "m_3" }));
    await own.waitFor((x) => x.message.includes('"req_2"'));
    await sleep(150);
    expect(p.pushes()).toHaveLength(1);

    // A question (another chat) says so (generic words on the lock screen; never the helper's task).
    await p.post("swarm_ask", { ...ask("q:41", { kind: "question", options: ["Yes", "No"] }), sessionId: "api_two" });
    await until(() => p.pushes().length === 2);
    expect(p.pushes()[1].body).toBe("A helper has a question for you.");
    expect(p.pushes()[1].data.url).toBe("/app?s=api_two&helper=sw_1:m_2");
    own.close(); stranger.close();
  });

  it("an ask with the card's structured headline (what {id, target}) is relayed as is; the push says its English line", async () => {
    const p = await person();
    const own = await listen([`hermes:user:${p.s.auth.user.id}`]);
    const body = ask("req_w", { what: { id: "deleteAt", target: "~/qa-victim-1" }, command: "rm -rf ~/qa-victim-1" });
    expect((await p.post("swarm_ask", body)).statusCode).toBe(200);
    const m = await own.waitFor((x) => x.message.includes('"req_w"'));
    expect(JSON.parse(m.message).body).toEqual(body);
    await until(() => p.pushes().length === 1);
    expect(p.pushes()[0].data).toMatchObject({ requestId: "req_w", what: "Delete ~/qa-victim-1" });
    own.close();
  });

  it("swarm_ask_done resolves on every screen; a late copy of the ask is neither published nor pushed", async () => {
    const p = await person();
    const own = await listen([`hermes:user:${p.s.auth.user.id}`]);
    const done = { sessionId: "api_root", requestId: "req_9", outcome: "allowed", choice: "once", via: "user" };
    const r = await p.post("swarm_ask_done", done);
    expect(r.statusCode, r.body).toBe(200);
    const m = await own.waitFor((x) => x.message.includes('"swarm.ask.done"'));
    expect(JSON.parse(m.message)).toEqual({ ch: "events", kind: "swarm.ask.done", body: done });
    // The ask's own post arrives after its answer (the two calls crossed).
    const late = await p.post("swarm_ask", ask("req_9"));
    expect(late.json()).toEqual({ sockets: 0, settled: true });
    await sleep(150);
    expect(own.messages.filter((x) => x.message.includes('"swarm.ask"'))).toHaveLength(0);
    expect(p.pushes()).toHaveLength(0);
    own.close();
  });

  it("no push while a screen shows that chat (and the push is still owed once it is not)", async () => {
    const p = await person();
    const seen = (viewing: string | null) => t.app.inject({ method: "POST", url: "/internal/edge/seen", headers: edgeHeaders, payload: { userId: p.s.auth.user.id, deviceId: p.s.auth.device.id, foreground: true, viewing } });
    expect((await seen("api_root")).statusCode).toBe(204);
    await p.post("swarm_ask", ask("req_v"));
    await sleep(200);
    expect(p.pushes()).toHaveLength(0);
    await seen(null);
    await p.post("swarm_ask", ask("req_v"));
    await until(() => p.pushes().length === 1);
  });

  it("one notice per wait: an open helper ask replaces session_input; a session_input just sent covers the helper ask", async () => {
    const p = await person();
    const own = await listen([`hermes:user:${p.s.auth.user.id}`]);
    let seq = 0;
    const report = (id: string, runState: string) => t.app.inject({ method: "POST", url: "/internal/instance/sessions", headers: p.h, payload: { sessions: [{ id, title: "Plan", runState, runId: "run_1", lastSeq: ++seq, lastActive: t.clock.now() + seq }] } });
    // Helper ask first, then the root chat reports waiting_for_approval (§14.1): only helper_input goes out.
    await report("api_root", "running");
    await p.post("swarm_ask", ask("req_a"));
    await until(() => p.pushes().length === 1);
    expect((await report("api_root", "waiting_for_approval")).statusCode).toBe(200);
    // Attention still reaches every screen: session.activity says waiting_for_approval.
    const act = await own.waitFor((x) => x.message.includes('"waiting_for_approval"'));
    expect(JSON.parse(act.message).body).toMatchObject({ sessionId: "api_root", runState: "waiting_for_approval" });
    await sleep(200);
    expect(p.pushes().map((m) => m.data.kind)).toEqual(["helper_input"]);

    // Answered: the next root approval in that chat notifies as before.
    await p.post("swarm_ask_done", { sessionId: "api_root", requestId: "req_a", outcome: "allowed", choice: "once", via: "user" });
    await report("api_root", "running");
    await report("api_root", "waiting_for_approval");
    await until(() => p.pushes().length === 2);
    expect(p.pushes()[1].data).toMatchObject({ kind: "session_input", sessionId: "api_root" });

    // Reverse order in another chat: "needs your input" first, then the helper ask: no second push.
    await report("api_other", "running");
    await report("api_other", "waiting_for_approval");
    await until(() => p.pushes().length === 3);
    expect(p.pushes()[2].data).toMatchObject({ kind: "session_input", sessionId: "api_other" });
    await p.post("swarm_ask", { ...ask("req_b"), sessionId: "api_other" });
    await sleep(200);
    expect(p.pushes()).toHaveLength(3);
    own.close();
  });

  it("a lost swarm_ask_done never silences the chat: a report that is not waiting forgets the ask; old asks age out", async () => {
    const p = await person();
    let seq = 0;
    const report = (id: string, runState: string, runId = "run_1") => t.app.inject({ method: "POST", url: "/internal/instance/sessions", headers: p.h, payload: { sessions: [{ id, title: "Plan", runState, runId, lastSeq: ++seq, lastActive: t.clock.now() + seq }] } });
    const kinds = () => p.pushes().map((m) => `${m.data.kind}:${m.data.sessionId}`);
    // The review's repro: helper ask → its done is lost → the root goes idle → 2 h later run_2 needs the person.
    await report("api_root", "running");
    await p.post("swarm_ask", ask("req_lost"));
    await until(() => p.pushes().length === 1);
    // A report that left just before the ask landed (same instant: within the grace) does not forget it.
    await report("api_root", "running");
    await report("api_root", "waiting_for_approval");
    await sleep(150);
    expect(kinds()).toEqual(["helper_input:api_root"]);
    t.clock.advance(60_000);
    await report("api_root", "idle"); // §14.1: not waiting, so no helper ask is open any more
    t.clock.advance(2 * 3600_000);
    await report("api_root", "running", "run_2");
    await report("api_root", "waiting_for_approval", "run_2");
    await until(() => p.pushes().length === 2);
    expect(kinds()).toEqual(["helper_input:api_root", "session_input:api_root"]);

    // A new run (no idle report in between) forgets the old run's asks too.
    await report("api_new", "running");
    await p.post("swarm_ask", { ...ask("req_n1"), sessionId: "api_new" });
    await until(() => p.pushes().length === 3);
    t.clock.advance(60_000);
    await report("api_new", "waiting_for_approval", "run_9");
    await until(() => p.pushes().length === 4);
    expect(kinds().at(-1)).toBe("session_input:api_new");

    // No report at all after the ask: it stops counting 30 min after its last post.
    await report("api_age", "running");
    await p.post("swarm_ask", { ...ask("req_age"), sessionId: "api_age" });
    await until(() => p.pushes().length === 5);
    t.clock.advance(31 * 60_000);
    await report("api_age", "waiting_for_approval");
    await until(() => p.pushes().length === 6);
    expect(kinds().at(-1)).toBe("session_input:api_age");
  });

  it("an ask skipped while its chat was on screen is pushed later: on the instance's re-post, or by the recheck", async () => {
    const p = await person();
    const seen = (viewing: string | null) => t.app.inject({ method: "POST", url: "/internal/edge/seen", headers: edgeHeaders, payload: { userId: p.s.auth.user.id, deviceId: p.s.auth.device.id, foreground: true, viewing } });
    const was = helperPushRecheck.ms;
    helperPushRecheck.ms = 300;
    try {
      // The person walks away without the screen saying so (its viewing claim simply runs out): the recheck pushes once.
      await seen("api_root");
      await p.post("swarm_ask", ask("req_r1"));
      await sleep(100);
      expect(p.pushes()).toHaveLength(0);
      await seen(null);
      await until(() => p.pushes().length === 1);
      expect(p.pushes()[0].data).toMatchObject({ kind: "helper_input", requestId: "req_r1" });
      // Still on screen at the recheck: nothing; the instance's re-post (no screen holds the card) pushes once it is not.
      await seen("api_two");
      await p.post("swarm_ask", { ...ask("req_r2"), sessionId: "api_two" });
      await sleep(500);
      expect(p.pushes()).toHaveLength(1);
      await seen(null);
      await p.post("swarm_ask", { ...ask("req_r2"), sessionId: "api_two" });
      await until(() => p.pushes().length === 2);
      await p.post("swarm_ask", { ...ask("req_r2"), sessionId: "api_two" }); // any number of re-posts: one push
      // Answered before the recheck: never pushed.
      await seen("api_three");
      await p.post("swarm_ask", { ...ask("req_r3"), sessionId: "api_three" });
      await p.post("swarm_ask_done", { sessionId: "api_three", requestId: "req_r3", outcome: "denied", via: "user" });
      await seen(null);
      await sleep(600);
      expect(p.pushes().map((m) => m.data.requestId)).toEqual(["req_r1", "req_r2"]);
    } finally { helperPushRecheck.ms = was; }
  });

  it("an ask settled while its push was on its way sends nothing and does not hide the next ask", async () => {
    const p = await person();
    const uid = p.s.auth.user.id;
    const a = ask("req_x") as SwarmAskAccountEvent;
    expect(await openHelperAsk(t.ctx, uid, a)).toBe(true);
    await settleHelperAsk(t.ctx, uid, { sessionId: "api_root", requestId: "req_x", outcome: "allowed", via: "user" });
    // notifyHelperAsk running after the done landed (the route fires it without waiting): the last check stops it.
    expect(await notifyHelperAsk(t.ctx, uid, a)).toEqual({ sent: 0, skipped: "settled" });
    await p.post("swarm_ask", ask("req_y", { member_id: "m_3" }));
    await until(() => p.pushes().length === 1);
    expect(p.pushes()[0].data.requestId).toBe("req_y");
  });

  it("refuses malformed or oversized asks and bad outcomes", async () => {
    const p = await person();
    expect((await p.post("swarm_ask", { sessionId: "api_root", ask: { request_id: "r", kind: "approval", swarm_run_id: "sw" } })).statusCode).toBe(400);
    expect((await p.post("swarm_ask", ask("r", { description: "x".repeat(9000) }))).statusCode).toBe(400);
    expect((await p.post("swarm_ask_done", { sessionId: "api_root", requestId: "r", outcome: "maybe" })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/events", headers: p.s.headers, payload: { kind: "swarm_ask", body: ask("r") } })).statusCode).toBe(401);
  });
});
