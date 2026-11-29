// The swarm mock (swarm.ts) against SWARM.md §6, §7 and §14: every trigger phrase driven through the mock server like a
// client does (chat stream + account socket + the edge's /u/hermes-cloud/swarm routes), asserting the wire shapes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HermesClient, deviceKeyFromSeed, memoryStore } from "@hermes/client";
import { parseAccountEvent } from "@hermes/protocol";
import { WebSocket } from "ws";
import { applySwarmEvent, emptySwarm, type SwarmState } from "../../client/src/swarm.ts";
import { createMockServer } from "./server";

process.env.MOCK_SWARM_STEP_MS = "15";
const server = createMockServer({ apiPort: 0, edgePort: 0, provisionMs: 30, wakeMs: 30, chunkMs: 1 });
let urls: { apiUrl: string; edgeUrl: string };
beforeAll(async () => { urls = await server.start(); });
afterAll(async () => { await server.stop(); });

type Ev = { type: string; data: Record<string, any> };
type Frame = { ch: string; kind: string; body?: any };
const until = async (ok: () => boolean | Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let seed = 90;
const closers: Array<() => void> = [];
afterAll(() => { for (const c of closers) c(); });

/** A signed-in person with a running instance, a chat, and the account socket open (frames collected). */
async function person() {
  const n = seed++;
  const key = deviceKeyFromSeed(new Uint8Array(32).fill(n));
  const c = new HermesClient({ ...urls, store: memoryStore(), deviceKey: async () => key, device: { name: "vitest", platform: "web" }, WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket });
  await c.signup(`swarm${n}@example.com`, "password123", "S");
  await until(async () => (await c.instance()).status === "running");
  const frames: Frame[] = [];
  const conn = c.connect({ onFrame: (f) => frames.push(f) });
  closers.push(() => conn.close());
  await until(() => frames.length > 0);
  const sid = (await c.createSession()).id;
  const sw = <T = any>(path: string, init?: { method?: string; json?: unknown }) => c.request<T>("edge", `/u/hermes-cloud/swarm${path}`, init ?? {});
  /** Starts a chat turn; its events (raw payloads) collect as they stream. */
  const turn = (message: string) => {
    const events: Ev[] = [];
    const done = c.chat(sid, message, (e) => events.push({ type: e.type, data: (e.raw ?? {}) as Record<string, any> }));
    const of = (type: string) => events.filter((e) => e.type === type).map((e) => e.data);
    const runId = async () => { await until(() => of("swarm.run").length > 0); return String(of("swarm.run")[0]!.swarm_run_id); };
    const chatRun = () => String(of("run.started")[0]?.run_id);
    return { events, done, of, runId, chatRun };
  };
  const account = (kind: string) => frames.filter((f) => f.kind === kind).map((f) => f.body);
  const swarmEvents = (type: string) => account("swarm.event").filter((b) => b.event?.type === type).map((b) => b.event);
  return { c, sid, sw, turn, frames, account, swarmEvents };
}

const MEMBER_KEYS = ["swarm_run_id", "run_id", "member_id", "subagent_id", "parent_id", "depth", "child_session_id", "node", "goal"];
const memberEvents = (events: Ev[]) => events.filter((e) => e.type.startsWith("subagent."));
/** Every member event carries the §6/§14 keys; tools pair start/done by tool_call_id. */
function expectWireKeys(events: Ev[], swarmRunId: string, chatRunId: string) {
  const mev = memberEvents(events);
  expect(mev.length).toBeGreaterThan(0);
  for (const e of mev) {
    for (const k of MEMBER_KEYS) expect(e.data, `${e.type} lacks ${k}`).toHaveProperty(k);
    expect(e.data.swarm_run_id).toBe(swarmRunId);
    expect(e.data.run_id).toBe(chatRunId);
    expect(e.data.member_id).toBe(e.data.subagent_id);
  }
  const tools = mev.filter((e) => e.type === "subagent.tool");
  const dones = mev.filter((e) => e.type === "subagent.tool_done");
  for (const t of tools) expect(t.data.tool_call_id).toMatch(/^call_/);
  for (const t of dones) {
    expect(t.data).toMatchObject({ tool_call_id: expect.stringMatching(/^call_/), tool_name: expect.any(String), is_error: expect.any(Boolean), duration_ms: expect.any(Number), preview: expect.any(String) });
    expect(tools.some((x) => x.data.tool_call_id === t.data.tool_call_id && x.data.member_id === t.data.member_id)).toBe(true);
  }
  for (const r of events.filter((e) => e.type === "swarm.run" && e.data.member)) {
    expect(r.data.member).toMatchObject({ id: expect.any(String), kind: "child", status: expect.any(String), goal: expect.any(String), depth: expect.any(Number), cost_usd: expect.any(Number) });
    for (const k of ["node", "parent_id", "step", "tier", "waiting_on"]) expect(r.data.member).toHaveProperty(k);
  }
  // subagent.text never rides the chat stream.
  expect(events.some((e) => e.type === "subagent.text")).toBe(false);
}
const fold = (events: Ev[], s: SwarmState = emptySwarm()) => events.reduce((st, e) => applySwarmEvent(st, e.type, e.data), s);

describe("swarm mock (SWARM.md §6/§7/§14)", () => {
  it("deep helpers: a 5-level tree with queued/running/done, keys on every event, mirrored to the account channel, folds in the client reducer", async () => {
    const p = await person();
    const t = p.turn("try deep helpers");
    const runId = await t.runId();
    await t.done;
    const chatRun = t.chatRun();
    expectWireKeys(t.events, runId, chatRun);
    const starts = t.of("subagent.start");
    expect(Math.max(...starts.map((e) => e.depth))).toBeGreaterThanOrEqual(4);
    const byId = new Map(starts.map((e) => [e.member_id, e]));
    expect(byId.get("ana")).toMatchObject({ depth: 5, parent_id: "bags" });
    expect(byId.get("trip")).toMatchObject({ depth: 1, parent_id: null });
    const statuses = new Set(t.of("swarm.run").map((e) => e.member?.status).filter(Boolean));
    for (const st of ["queued", "running", "waiting", "done"]) expect(statuses).toContain(st);
    expect(t.of("swarm.run").find((e) => e.member?.status === "queued")!.member.waiting_on).toMatchObject({ kind: "slot" });
    expect(t.of("swarm.run").find((e) => e.member?.status === "waiting")!.member.waiting_on).toMatchObject({ kind: "children" });
    expect(t.of("tool.started")[0]).toMatchObject({ tool_name: "delegate_task", tool_call_id: expect.any(String) });
    expect(t.of("tool.completed")[0]).toMatchObject({ tool_name: "delegate_task" });

    const snap = await p.sw(`/runs/${runId}`);
    expect(snap.run).toMatchObject({ id: runId, status: "done", root_session_id: p.sid });
    expect(snap.members.length).toBe(8);
    expect(snap.members.every((m: any) => m.status === "done")).toBe(true);
    expect(snap.approvals).toEqual([]);

    // The same events reach the person's socket as swarm.event (a second screen stays live without the chat open).
    await until(() => p.swarmEvents("subagent.complete").length === snap.members.length);
    expect(p.swarmEvents("subagent.start").length).toBe(starts.length);
    expect(p.account("swarm.event").every((b) => b.sessionId === p.sid && parseAccountEvent("swarm.event", b))).toBe(true);

    // The client reducer accepts what the mock emits (depth is 0-based there).
    const run = fold(t.events).runs[runId]!;
    expect(Object.keys(run.members).sort()).toEqual(snap.members.map((m: any) => m.id).sort());
    expect(run.members.ana).toMatchObject({ depth: 4, parentId: "bags", status: "done" });
    expect(run.members.bags!.parentId).toBe("airlines");
    expect(run.status).toBe("done");
    expect(Object.values(run.members).every((m) => m.status === "done" && m.steps.length > 0)).toBe(true);
  });

  it("many helpers: 36 helpers (some at depth 2), all done", async () => {
    const p = await person();
    const t = p.turn("start many helpers please");
    const runId = await t.runId();
    await t.done;
    expectWireKeys(t.events, runId, t.chatRun());
    const starts = t.of("subagent.start");
    expect(new Set(starts.map((e) => e.member_id)).size).toBeGreaterThanOrEqual(30);
    expect(starts.filter((e) => e.depth === 2).length).toBe(6);
    const snap = await p.sw(`/runs/${runId}`);
    expect(snap.members.length).toBe(36);
    expect(snap.members.every((m: any) => m.status === "done")).toBe(true);
    expect(Object.keys(fold(t.events).runs[runId]!.members).length).toBe(36);
  });

  it("long helper names: an 80+ character goal, Japanese and Arabic goals", async () => {
    const p = await person();
    const t = p.turn("show long helper names");
    const runId = await t.runId();
    await t.done;
    expectWireKeys(t.events, runId, t.chatRun());
    const goals = t.of("subagent.start").map((e) => String(e.goal));
    expect(goals.some((g) => g.length >= 80)).toBe(true);
    expect(goals.some((g) => /[぀-ヿ一-鿿]/.test(g))).toBe(true);
    expect(goals.some((g) => /[؀-ۿ]/.test(g))).toBe(true);
  });

  it("helper fails: one helper ends failed (status error), another has a failing tool call and recovers", async () => {
    const p = await person();
    const t = p.turn("helper fails demo");
    const runId = await t.runId();
    await t.done;
    expectWireKeys(t.events, runId, t.chatRun());
    expect(t.of("subagent.complete").find((e) => e.member_id === "android")).toMatchObject({ status: "error" });
    expect(t.of("subagent.tool_done").some((e) => e.member_id === "ios" && e.is_error === true)).toBe(true);
    expect(t.of("subagent.complete").find((e) => e.member_id === "ios")).toMatchObject({ status: "completed" });
    const snap = await p.sw(`/runs/${runId}`);
    expect(snap.members.find((m: any) => m.id === "android").status).toBe("failed");
    expect(snap.members.find((m: any) => m.id === "ios").status).toBe("done");
    expect(fold(t.events).runs[runId]!.members.android!.status).toBe("failed");
  });

  it("helper approval at depth 2: approval.request swarm{path,depth,parent_id}, snapshot + asks, steer only that helper, POST approvals → responded + ask.done, 404 after", async () => {
    const p = await person();
    const t = p.turn("run the helper approval demo");
    const runId = await t.runId();
    await until(() => t.of("approval.request").length > 0);
    const chatRun = t.chatRun();
    const req = t.of("approval.request")[0]!;
    expect(req).toMatchObject({
      run_id: chatRun, request_id: expect.stringMatching(/^[0-9a-f]{32}$/), command: "rm -rf ./dist", sensitive: true, what: { id: "deleteAt", target: "./dist" },
      choices: ["once", "session", "deny"], allow_permanent: false, execution_generation: 1, timer_ends_at: null,
      description: "Helper “Clear the old build output” on Alex's Mac: recursive delete",
      swarm: {
        run_id: runId, member_id: "clean", goal: "Clear the old build output", node: "Alex's Mac", child_session_id: "ses_child_clean", depth: 2, parent_id: "repo",
        path: [{ member_id: "repo", goal: "Get the repo ready for the release", node: "Alex's Mac" }, { member_id: "clean", goal: "Clear the old build output", node: "Alex's Mac" }],
      },
    });
    const rid = String(req.request_id);
    await until(() => t.of("swarm.run").some((e) => e.member?.id === "clean" && e.member.status === "waiting"));
    expect(t.of("swarm.run").find((e) => e.member?.id === "clean" && e.member.status === "waiting")!.member.waiting_on).toMatchObject({ kind: "approval", detail: "rm -rf ./dist" });

    // Every screen of the person hears it (§14.2).
    await until(() => p.account("swarm.ask").length > 0);
    const ask = p.account("swarm.ask")[0];
    expect(parseAccountEvent("swarm.ask", ask)).not.toBeNull();
    expect(ask).toMatchObject({ sessionId: p.sid, ask: { session_id: p.sid, request_id: rid, kind: "approval", swarm_run_id: runId, member_id: "clean", command: "rm -rf ./dist", chat_run_id: chatRun, sensitive: true } });
    expect(ask.ask.path.map((x: any) => x.member_id)).toEqual(["repo", "clean"]);
    expect(p.swarmEvents("approval.request").length).toBe(1);

    const snap = await p.sw(`/runs/${runId}`);
    expect(snap.approvals).toHaveLength(1);
    expect(snap.approvals[0]).toMatchObject({ request_id: rid, member_id: "clean", swarm_run_id: runId, depth: 2, parent_id: "repo", chat_run_id: chatRun, generation: 1, timer_ends_at: null, sensitive: true, child_session_id: "ses_child_clean", pattern_key: "recursive delete" });
    expect(snap.approvals[0].path.map((x: any) => x.member_id)).toEqual(["repo", "clean"]);
    expect(snap.members.find((m: any) => m.id === "clean")).toMatchObject({ status: "waiting", waiting_on: { kind: "approval" } });
    expect((await p.sw("/asks")).asks.map((a: any) => a.request_id)).toEqual([rid]);
    // While a helper's ask is open the chat reports waiting_for_approval (§14.1).
    expect((await p.c.request<any>("edge", `/u/hermes-cloud/sessions/${p.sid}/state`)).runState).toBe("waiting_for_approval");

    // Steer the asking helper: delivered now, acted on at its next step, no other helper sees it.
    const note = "keep the dist/.gitkeep file";
    const steer = await p.sw(`/runs/${runId}/members/clean/steer`, { method: "POST", json: { text: note } });
    expect(steer).toMatchObject({ ok: true, live: true, delivered: true, message: { from: "user", to: "clean", kind: "steer", body: note } });
    await expect(p.sw(`/runs/${runId}/members/nobody/steer`, { method: "POST", json: { text: "x" } })).rejects.toMatchObject({ status: 404 });

    const ok = await p.sw(`/runs/${runId}/approvals`, { method: "POST", json: { request_id: rid, choice: "approve" } });
    expect(ok).toEqual({ ok: true, resolved: 1 });
    await until(() => t.of("approval.responded").length > 0);
    expect(t.of("approval.responded")[0]).toMatchObject({ run_id: chatRun, request_id: rid, choice: "once", via: "swarm", swarm: { run_id: runId, member_id: "clean" } });
    await until(() => p.account("swarm.ask.done").length > 0);
    const doneEv = p.account("swarm.ask.done")[0];
    expect(parseAccountEvent("swarm.ask.done", doneEv)).not.toBeNull();
    expect(doneEv).toEqual({ sessionId: p.sid, requestId: rid, outcome: "allowed", choice: "once", via: "swarm" });
    expect((await p.sw(`/runs/${runId}`)).approvals).toEqual([]);
    expect((await p.sw("/asks")).asks).toEqual([]);
    // The chat's journal keeps the card and how it ended (a reload, another screen, the asker's parent's chat).
    const cards = (await p.c.request<any>("edge", `/u/hermes-cloud/sessions/${p.sid}/approvals`)).cards;
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ card: { request_id: rid, swarm: { run_id: runId, member_id: "clean" } }, answer: { request_id: rid, choice: "once" }, expired: false });
    expect(typeof cards[0].at).toBe("number");
    await expect(p.sw(`/runs/${runId}/approvals`, { method: "POST", json: { request_id: rid, choice: "once" } })).rejects.toMatchObject({ status: 404, code: "not_pending" });
    await expect(p.sw(`/runs/${runId}/approvals`, { method: "POST", json: { request_id: rid, choice: "maybe" } })).rejects.toMatchObject({ status: 400 });

    await t.done;
    expectWireKeys(t.events, runId, chatRun);
    const rm = t.of("subagent.tool").find((e) => e.member_id === "clean" && e.args?.command === "rm -rf ./dist")!;
    expect(t.of("subagent.tool_done").find((e) => e.tool_call_id === rm.tool_call_id)).toMatchObject({ is_error: false, preview: "Removed ./dist (212 files, 48 MB)" });
    const after = t.of("subagent.tool").filter((e) => e.member_id === "clean").slice(-1)[0]!;
    expect(after.preview).toContain(note);
    expect(after.args.note).toBe(note);
    expect(t.of("subagent.tool").filter((e) => e.member_id !== "clean").some((e) => JSON.stringify(e).includes(note))).toBe(false);
    expect(t.of("subagent.complete").find((e) => e.member_id === "clean")!.summary).toContain(note);
    expect(t.of("subagent.complete").filter((e) => e.member_id !== "clean").some((e) => String(e.summary).includes(note))).toBe(false);
    expect((await p.c.request<any>("edge", `/u/hermes-cloud/sessions/${p.sid}/state`)).runState).toBe("idle");
    // A finished helper refuses a steer (409 finished), never handing it to its parent.
    await expect(p.sw(`/runs/${runId}/members/notes/steer`, { method: "POST", json: { text: "one more thing" } })).rejects.toMatchObject({ status: 409, code: "finished" });
    const text = t.of("assistant.delta").map((e) => e.delta).join("");
    expect(text).toContain("after you allowed it");
  });

  it("helper approval denied through the chat route (POST /v1/runs/<chat run>/approval): responded via chat, ask.done denied, the helper reports it did not run it", async () => {
    const p = await person();
    const t = p.turn("helper approval please");
    const runId = await t.runId();
    await until(() => t.of("approval.request").length > 0);
    const rid = String(t.of("approval.request")[0]!.request_id);
    const r = await p.c.request<any>("edge", `/u/v1/runs/${t.chatRun()}/approval`, { method: "POST", json: { request_id: rid, choice: "deny" } });
    expect(r).toMatchObject({ run_id: t.chatRun(), choice: "deny", request_id: rid, resolved: 1 });
    await until(() => t.of("approval.responded").length > 0);
    expect(t.of("approval.responded")[0]).toMatchObject({ request_id: rid, choice: "deny", via: "chat", swarm: { run_id: runId, member_id: "clean" } });
    await until(() => p.account("swarm.ask.done").length > 0);
    expect(p.account("swarm.ask.done")[0]).toMatchObject({ requestId: rid, outcome: "denied", choice: "deny" });
    await expect(p.sw(`/runs/${runId}/approvals`, { method: "POST", json: { request_id: rid, choice: "deny" } })).rejects.toMatchObject({ status: 404, code: "not_pending" });
    await t.done;
    const rm = t.of("subagent.tool").find((e) => e.member_id === "clean" && e.args?.command === "rm -rf ./dist")!;
    expect(t.of("subagent.tool_done").find((e) => e.tool_call_id === rm.tool_call_id)).toMatchObject({ is_error: true, preview: expect.stringContaining("BLOCKED") });
    expect(t.of("subagent.complete").find((e) => e.member_id === "clean")).toMatchObject({ status: "completed", summary: expect.stringContaining("did not delete") });
    expect((await p.sw(`/runs/${runId}`)).run.status).toBe("done");
    expect(t.of("assistant.delta").map((e) => e.delta).join("")).toContain("You said no");
  });

  it("helper question: question mail + swarm.ask (q:<id>), POST answer → ask.done answered, 409 on a second answer", async () => {
    const p = await person();
    const t = p.turn("helper question demo");
    const runId = await t.runId();
    await until(() => t.of("swarm.message").some((e) => e.message.kind === "question"));
    const q = t.of("swarm.message").find((e) => e.message.kind === "question")!.message;
    expect(q).toMatchObject({ swarm_run_id: runId, from: "photos", to: "user", kind: "question", meta: { options: ["Only people", "Landscapes too"] } });
    await until(() => p.account("swarm.ask").length > 0);
    const ask = p.account("swarm.ask")[0];
    expect(parseAccountEvent("swarm.ask", ask)).not.toBeNull();
    expect(ask.ask).toMatchObject({ request_id: `q:${q.id}`, kind: "question", message_id: q.id, options: ["Only people", "Landscapes too"], member_id: "photos", path: [{ member_id: "photos" }] });
    expect((await p.sw("/asks")).asks.map((a: any) => a.request_id)).toEqual([`q:${q.id}`]);
    expect((await p.sw(`/runs/${runId}`)).members.find((m: any) => m.id === "photos")).toMatchObject({ status: "waiting", waiting_on: { kind: "answer" } });
    const a = await p.sw(`/runs/${runId}/answer`, { method: "POST", json: { message_id: q.id, text: "Only people" } });
    expect(a).toMatchObject({ ok: true, message: { kind: "answer", reply_to: q.id, to: "photos" } });
    await until(() => p.account("swarm.ask.done").length > 0);
    expect(p.account("swarm.ask.done")[0]).toMatchObject({ sessionId: p.sid, requestId: `q:${q.id}`, outcome: "answered" });
    await expect(p.sw(`/runs/${runId}/answer`, { method: "POST", json: { message_id: q.id, text: "Landscapes too" } })).rejects.toMatchObject({ status: 409, code: "answered" });
    await t.done;
    expectWireKeys(t.events, runId, t.chatRun());
    expect(t.of("assistant.delta").map((e) => e.delta).join("")).toContain("Only people");
  });

  it("stopping the whole run withdraws an open ask (swarm.ask.done expired) and ends the run stopped", async () => {
    const p = await person();
    const t = p.turn("helper question demo");
    const runId = await t.runId();
    await until(() => p.account("swarm.ask").length > 0);
    const r = await p.sw(`/runs/${runId}/stop`, { method: "POST", json: {} });
    expect(r.ok).toBe(true);
    await t.done;
    await until(() => p.account("swarm.ask.done").length > 0);
    expect(p.account("swarm.ask.done")[0]).toMatchObject({ outcome: "expired" });
    expect((await p.sw(`/runs/${runId}`)).run.status).toBe("stopped");
    expect(t.of("tool.failed")[0]).toMatchObject({ tool_name: "delegate_task" });
  });

  it("stop one helper: its whole subtree stops (subagent.complete interrupted), the others finish", async () => {
    const p = await person();
    const t = p.turn("deep helpers again");
    const runId = await t.runId();
    await until(() => t.of("subagent.start").some((e) => e.member_id === "bags"));
    const r = await p.sw(`/runs/${runId}/members/airlines/stop`, { method: "POST", json: {} });
    // Deepest first; "ana" (depth 5) is in it when it had started, and is never started after.
    expect(r.ok).toBe(true);
    expect(r.members.slice(-2)).toEqual(["bags", "airlines"]);
    await until(() => r.members.every((id: string) => t.of("subagent.complete").some((e) => e.member_id === id)));
    for (const id of r.members) expect(t.of("subagent.complete").find((e) => e.member_id === id)).toMatchObject({ status: "interrupted" });
    await expect(p.sw(`/runs/${runId}/members/bags/steer`, { method: "POST", json: { text: "go on" } })).rejects.toMatchObject({ status: 409, code: "finished" });
    await t.done;
    const snap = await p.sw(`/runs/${runId}`);
    const st = Object.fromEntries(snap.members.map((m: any) => [m.id, m.status]));
    expect(st).toMatchObject({ airlines: "stopped", bags: "stopped", trip: "done", flights: "done", visa: "done", rail: "done", hotel: "done" });
    expect(st.ana === undefined || st.ana === "stopped").toBe(true);
    expect(snap.run.status).toBe("done");
    const folded = fold(t.events).runs[runId]!.members;
    expect(folded.bags!.status).toBe("stopped");
  });

  it("helpers stop: a stopped helper, then a restart: the run ends interrupted; POST resume starts a turn that finishes it", async () => {
    const p = await person();
    const t = p.turn("helpers stop demo");
    const runId = await t.runId();
    await t.done;
    expectWireKeys(t.events, runId, t.chatRun());
    let snap = await p.sw(`/runs/${runId}`);
    const st = Object.fromEntries(snap.members.map((m: any) => [m.id, m.status]));
    expect(st).toMatchObject({ logs: "stopped", "logs.zip": "stopped", sort: "interrupted", dupes: "interrupted", "dupes.big": "interrupted" });
    expect(snap.run.status).toBe("interrupted");
    expect(t.of("subagent.complete").every((e) => e.status === "interrupted")).toBe(true);
    expect(t.of("tool.failed")[0]).toMatchObject({ tool_name: "delegate_task", error: "interrupted" });
    expect(t.of("assistant.delta").map((e) => e.delta).join("")).toContain("Resume");

    const res = await p.c.raw("edge", `/u/hermes-cloud/swarm/runs/${runId}/resume`, { method: "POST", json: {} });
    expect(res.status).toBe(202);
    const body = await res.json() as any;
    expect(body).toMatchObject({ ok: true, started: true, chat_run_id: expect.stringMatching(/^run_/) });
    await until(async () => (snap = await p.sw(`/runs/${runId}`)).run.status === "done");
    const resumed = snap.members.filter((m: any) => m.resume_of);
    expect(resumed.map((m: any) => m.resume_of).sort()).toEqual(["dupes", "dupes.big", "sort"]);
    expect(resumed.every((m: any) => m.status === "done")).toBe(true);
    expect(resumed.find((m: any) => m.resume_of === "dupes.big").parent_id).toBe("dupes~2");
    expect(await p.sw(`/runs/${runId}/resume`, { method: "POST", json: {} })).toMatchObject({ ok: true, started: false });
  });

  it("transcript: task row first, tool calls + results, cursor/after returns only newer rows, live_text while it works", async () => {
    const p = await person();
    const t = p.turn("helper approval transcript");
    const runId = await t.runId();
    await until(() => t.of("approval.request").length > 0);
    const first = await p.sw(`/members/clean/transcript?run=${runId}`);
    expect(first).toMatchObject({ session_id: "ses_child_clean", source: "gateway", status: "waiting", live_text: null, truncated: false, cursor: expect.stringMatching(/^\d+$/) });
    expect(first.messages[0]).toMatchObject({ role: "user", content: "Clear the old build output" });
    expect(first.messages.some((m: any) => m.role === "assistant" && m.tool_calls?.[0]?.function?.name === "terminal")).toBe(true);
    expect(first.messages.some((m: any) => m.role === "tool" && m.content === "48M dist, 212 files")).toBe(true);
    expect(first.messages.length).toBe(Number(first.cursor));
    await p.sw(`/runs/${runId}/members/clean/steer`, { method: "POST", json: { text: "be quick" } });
    const next = await p.sw(`/members/clean/transcript?run=${runId}&after=${first.cursor}`);
    expect(next.messages).toEqual([expect.objectContaining({ role: "user", content: "be quick" })]);
    expect(Number(next.cursor)).toBe(Number(first.cursor) + 1);
    // The repo helper's sibling "notes" works meanwhile: it is typing.
    const notes = await p.sw(`/members/notes/transcript?run=${runId}`);
    if (notes.status === "running") expect(typeof notes.live_text).toBe("string");
    await expect(p.sw(`/members/ghost/transcript?run=${runId}`)).rejects.toMatchObject({ status: 404 });
    await p.sw(`/runs/${runId}/approvals`, { method: "POST", json: { request_id: t.of("approval.request")[0]!.request_id, choice: "session" } });
    await t.done;
    const all = await p.sw(`/members/clean/transcript?run=${runId}`);
    expect(all.status).toBe("done");
    expect(all.messages.slice(-1)[0]).toMatchObject({ role: "assistant", content: expect.stringContaining("Cleared ./dist") });
  });

  it("watch: subagent.text batches only on the account channel (swarm.event), never on the chat stream; DELETE stops them", async () => {
    const p = await person();
    const t = p.turn("use helpers to test my app");
    const runId = await t.runId();
    // The Mac helper keeps working while the Windows helper waits for an answer.
    await until(() => t.of("swarm.message").some((e) => e.message.kind === "question"));
    expect(await p.sw(`/runs/${runId}/members/mac/watch`, { method: "POST", json: {} })).toEqual({ ok: true, ttl_s: 20 });
    await until(() => p.swarmEvents("subagent.text").length > 0, 3000);
    const txt = p.swarmEvents("subagent.text");
    expect(txt.every((e) => e.member_id === "mac" && e.swarm_run_id === runId && typeof e.delta === "string" && e.delta.length > 0)).toBe(true);
    const live = await p.sw(`/members/mac/transcript?run=${runId}`);
    expect(typeof live.live_text).toBe("string");
    expect(await p.sw(`/runs/${runId}/members/mac/watch`, { method: "DELETE" })).toEqual({ ok: true });
    // A steer re-types the live text; unwatched, nothing streams.
    await p.sw(`/runs/${runId}/members/mac/steer`, { method: "POST", json: { text: "check dark mode too" } });
    const n = p.swarmEvents("subagent.text").length;
    await sleep(300);
    expect(p.swarmEvents("subagent.text").length).toBe(n);
    const q = t.of("swarm.message").find((e) => e.message.kind === "question")!.message;
    await p.sw(`/runs/${runId}/answer`, { method: "POST", json: { message_id: q.id, text: "Use the test account" } });
    await t.done;
    expect(t.events.some((e) => e.type === "subagent.text")).toBe(false);
    expectWireKeys(t.events, runId, t.chatRun());
    expect(t.of("subagent.complete").find((e) => e.member_id === "mac")!.summary).toContain("check dark mode too");
  });
});
