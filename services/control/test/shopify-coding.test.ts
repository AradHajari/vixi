// Coding tasks: delegate / claim / progress / complete / cancel, orphans and revocation.
import { CODING_TASK_LOST_AFTER_MS } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { audit, shopifyAgentConnections, shopifyCodingTasks } from "../src/db/schema";
import { signAccess } from "../src/lib/auth";
import { userChannel } from "../src/lib/events";
import { revokeAgent, revokeStoreAgents, touchAgent } from "../src/services/shopify/agents";
import { callCodingTool, setCodingSleep, sweepLostCodingTasks, QUEUED_STALE_MS } from "../src/services/shopify/coding";
import type { ClientIdentity } from "../src/services/shopify/types";
import { listen, makeApp, signup, type TestApp } from "./helpers";
import { bindingOf, mint, seedStore } from "./shopify-agent-helpers";

let t: TestApp;
let u: Awaited<ReturnType<typeof signup>>;
let userId: string;
let store: Awaited<ReturnType<typeof seedStore>>;
const hermes: ClientIdentity = { kind: "hermes", label: "Hermes" };
const b = () => bindingOf(userId, store.id);

beforeAll(async () => {
  t = await makeApp();
  u = await signup(t);
  userId = u.auth.user.id;
  store = await seedStore(t, userId);
  setCodingSleep(async () => { await new Promise((r) => setTimeout(r, 2)); });
});
afterAll(async () => { setCodingSleep(null); await t?.close(); });
beforeEach(async () => { await revokeStoreAgents(t.ctx, userId, store.id); await t.ctx.db.delete(shopifyCodingTasks); });

type Agent = Awaited<ReturnType<typeof mint>>;
const asAgent = (a: Agent, kind: "claude_code" | "codex"): ClientIdentity => ({ kind, label: a.agent.label, agentConnectionId: a.id });
const data = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent as Record<string, any>;
async function online(kind: "claude_code" | "codex", label: string = kind) {
  const a = await mint(t, userId, store.id, kind, label);
  await t.ctx.db.update(shopifyAgentConnections).set({ lastSeenAt: new Date(t.clock.now()) }).where(eq(shopifyAgentConnections.id, a.id));
  return { a, c: asAgent(a, kind) };
}
const delegate = (args: Record<string, unknown> = {}) =>
  callCodingTool(t.ctx, b(), hermes, "coding_task_delegate", { title: "Build a theme section", brief: "Add a sticky announcement bar section to the theme.", ...args });
const wait = (c: ClientIdentity, wait_s = 1) => callCodingTool(t.ctx, b(), c, "coding_task_wait", { wait_s });
const rows = () => t.ctx.db.select().from(shopifyCodingTasks);

describe("delegation", () => {
  it("refuses with no_agent_connected when no agent exists, is offline, or the kind does not match", async () => {
    // an agent that exists but has not been seen is offline
    const off = await mint(t, userId, store.id, "claude_code", "offline");
    let r = await delegate();
    expect(data(r)).toMatchObject({ delegated: false, reason: "no_agent_connected" });
    expect(await rows()).toHaveLength(0);
    // revoked agents do not count even if recently seen
    await touchAgent(t.ctx, off.id, null);
    await revokeAgent(t.ctx, userId, off.id);
    r = await delegate();
    expect(data(r).reason).toBe("no_agent_connected");
    // a connected claude_code agent does not satisfy a codex preference
    const cc = await online("claude_code");
    r = await delegate({ preferred_kind: "codex" });
    expect(data(r)).toMatchObject({ delegated: false, reason: "no_agent_connected" });
    expect(await rows()).toHaveLength(0);
    // stale lastSeen = offline again
    t.clock.advance(120_000);
    expect(data(await delegate()).delegated).toBe(false);
    await revokeAgent(t.ctx, userId, cc.a.id);
  });

  it("validates with CodingTaskCreate", async () => {
    await online("claude_code");
    const r = await delegate({ title: "x" });
    expect(data(r)).toMatchObject({ delegated: false, reason: "invalid" });
    expect(data(await delegate({ preferred_kind: "gemini" })).reason).toBe("invalid");
    expect(await rows()).toHaveLength(0);
  });

  it("queues for a connected agent, audits, emits an event, and lists agents", async () => {
    const { a } = await online("codex", "work-pc");
    const ev = await listen([userChannel(userId)]);
    try {
      const st = data(await callCodingTool(t.ctx, b(), hermes, "coding_agents_status", {}));
      expect(st.anyConnected).toBe(true);
      expect(st.agents.find((x: { id: string }) => x.id === a.id)).toMatchObject({ kind: "codex", connected: true });
      const r = data(await delegate());
      expect(r.delegated).toBe(true);
      expect(r.task).toMatchObject({ status: "queued", claimedBy: null, shop: "acme.myshopify.com" });
      const au = await t.ctx.db.select().from(audit).where(eq(audit.target, r.task.id));
      expect(au.map((x) => x.action)).toContain("shopify.coding.delegate");
      const hit = await ev.waitFor((m) => m.message.includes("shopify_coding_task") && m.message.includes(r.task.id));
      expect(JSON.parse(hit.message)).toMatchObject({ ch: "events", kind: "shopify_coding_task" });
    } finally { ev.close(); await revokeAgent(t.ctx, userId, a.id); }
  });

  it("hermes tools are not callable by agents and agent tools not by hermes", async () => {
    const { a, c } = await online("claude_code");
    expect((await callCodingTool(t.ctx, b(), c, "coding_task_delegate", { title: "abc", brief: "0123456789" })).isError).toBe(true);
    expect((await callCodingTool(t.ctx, b(), hermes, "coding_task_wait", {})).isError).toBe(true);
    expect((await callCodingTool(t.ctx, b(), hermes, "nope", {})).isError).toBe(true);
    await revokeAgent(t.ctx, userId, a.id);
  });
});

describe("claiming", () => {
  it("is atomic: N parallel claimers, one winner", async () => {
    const agents = await Promise.all(Array.from({ length: 8 }, (_, i) => online("claude_code", `claimer${i}`)));
    try {
      expect(data(await delegate()).delegated).toBe(true);
      const res = await Promise.all(agents.map((x) => wait(x.c)));
      const winners = res.filter((r) => data(r).task);
      expect(winners).toHaveLength(1);
      const [row] = await rows();
      expect(row!.status).toBe("claimed");
      expect(agents.map((x) => x.a.id)).toContain(row!.claimedBy);
      expect(data(winners[0]!).task).toMatchObject({ title: "Build a theme section", resumed: false });
    } finally { await revokeStoreAgents(t.ctx, userId, store.id); }
  });

  it("many tasks, many claimers: every task claimed exactly once", async () => {
    const agents = await Promise.all(Array.from({ length: 5 }, (_, i) => online("codex", `m${i}`)));
    try {
      for (let i = 0; i < 5; i++) expect(data(await delegate({ title: `Task number ${i}` })).delegated).toBe(true);
      const res = await Promise.all(agents.map((x) => wait(x.c)));
      const ids = res.map((r) => data(r).task?.id);
      expect(ids.every(Boolean)).toBe(true);
      expect(new Set(ids).size).toBe(5);
    } finally { await revokeStoreAgents(t.ctx, userId, store.id); }
  });

  it("claims oldest first and routes by preferred_kind", async () => {
    const cc = await online("claude_code", "cc");
    const cx = await online("codex", "cx");
    try {
      const forCodex = data(await delegate({ title: "Codex only job", preferred_kind: "codex" })).task.id;
      t.clock.advance(1000);
      const any = data(await delegate({ title: "Anything job" })).task.id;
      expect(data(await wait(cc.c)).task.id).toBe(any); // skips the codex-only task
      expect(data(await wait(cc.c)).task.id).toBe(any); // resumes its own claimed task
      expect(data(await wait(cx.c)).task.id).toBe(forCodex);
    } finally { await revokeStoreAgents(t.ctx, userId, store.id); }
  });

  it("returns {task:null} when idle and the poll counts as a heartbeat", async () => {
    const { a, c } = await online("claude_code");
    t.clock.advance(60_000);
    const r = await wait(c, 3);
    expect(data(r)).toEqual({ task: null });
    const agents = data(await callCodingTool(t.ctx, b(), hermes, "coding_agents_status", {})).agents;
    expect(agents.find((x: { id: string }) => x.id === a.id).lastSeenAt).toBe(new Date(t.clock.now()).toISOString());
    await revokeAgent(t.ctx, userId, a.id);
  });

  it("a task for another store is never claimed", async () => {
    const other = await seedStore(t, userId, "other.myshopify.com");
    const { c } = await online("claude_code");
    await t.ctx.db.insert(shopifyCodingTasks).values({ userId, storeId: other.id, title: "elsewhere", brief: "not for this store at all" });
    expect(data(await wait(c)).task).toBeNull();
    await revokeStoreAgents(t.ctx, userId, store.id);
  });
});

describe("progress, completion, ownership", () => {
  it("only the claiming agent can update; complete notifies the user", async () => {
    const mine = await online("claude_code", "mine");
    const thief = await online("claude_code", "thief");
    try {
      await delegate();
      const task = data(await wait(mine.c)).task;
      const p = await callCodingTool(t.ctx, b(), mine.c, "coding_task_progress", { task_id: task.id, text: "Created the section file" });
      expect(data(p)).toMatchObject({ ok: true, cancelled: false });
      for (const tool of [["coding_task_progress", { text: "hi" }], ["coding_task_complete", { summary: "done" }], ["coding_task_fail", { error: "no" }]] as const) {
        const r = await callCodingTool(t.ctx, b(), thief.c, tool[0], { task_id: task.id, ...tool[1] });
        expect(r.isError, tool[0]).toBe(true);
        expect(data(r).error.code).toBe("not_your_task");
      }
      const done = await callCodingTool(t.ctx, b(), mine.c, "coding_task_complete", { task_id: task.id, summary: "Added sections/announcement.liquid", details: "Verified with theme check." });
      expect(data(done)).toMatchObject({ ok: true, status: "done" });
      const st = data(await callCodingTool(t.ctx, b(), hermes, "coding_task_status", { task_id: task.id })).task;
      expect(st).toMatchObject({ status: "done", claimedBy: { id: mine.a.id, kind: "claude_code" } });
      expect(st.result).toContain("announcement.liquid");
      expect(st.result).toContain("theme check");
      expect(st.progress.map((x: { text: string }) => x.text)).toEqual(["Created the section file"]);
      expect(st.finishedAt).toBeTruthy();
      // closed tasks reject further updates
      expect(data(await callCodingTool(t.ctx, b(), mine.c, "coding_task_progress", { task_id: task.id, text: "late" })).error.code).toBe("task_closed");
      const au = (await t.ctx.db.select().from(audit).where(eq(audit.target, task.id))).map((x) => x.action);
      expect(au).toEqual(expect.arrayContaining(["shopify.coding.delegate", "shopify.coding.claim", "shopify.coding.complete"]));
      expect(t.email.notices.some((n) => n.kind === "shopify_coding_task" && n.subject.includes("finished"))).toBe(true);
    } finally { await revokeStoreAgents(t.ctx, userId, store.id); }
  });

  it("fail records the error and notifies", async () => {
    const { c } = await online("codex");
    try {
      await delegate();
      const task = data(await wait(c)).task;
      expect(data(await callCodingTool(t.ctx, b(), c, "coding_task_fail", { task_id: task.id, error: "theme check failed" }))).toMatchObject({ status: "failed" });
      const row = (await rows())[0]!;
      expect(row).toMatchObject({ status: "failed", error: "theme check failed" });
      expect(t.email.notices.some((n) => n.subject.includes("failed") && n.text.includes("theme check failed"))).toBe(true);
      const au = (await t.ctx.db.select().from(audit).where(eq(audit.target, task.id))).map((x) => x.action);
      expect(au).toContain("shopify.coding.fail");
    } finally { await revokeStoreAgents(t.ctx, userId, store.id); }
  });

  it("caps progress entries and rejects empty text", async () => {
    const { c } = await online("claude_code");
    try {
      await delegate();
      const task = data(await wait(c)).task;
      expect(data(await callCodingTool(t.ctx, b(), c, "coding_task_progress", { task_id: task.id, text: "  " })).error.code).toBe("invalid");
      // fill to the cap directly (205 round trips are slow on a loaded box), then push past it through the tool
      const seed = Array.from({ length: 198 }, (_, i) => ({ at: new Date(t.clock.now()).toISOString(), text: `step ${i}` }));
      await t.ctx.db.update(shopifyCodingTasks).set({ progress: seed }).where(eq(shopifyCodingTasks.id, task.id));
      for (let i = 198; i < 204; i++) await callCodingTool(t.ctx, b(), c, "coding_task_progress", { task_id: task.id, text: `step ${i}` });
      const p = (await rows())[0]!.progress as Array<{ text: string }>;
      expect(p).toHaveLength(200);
      expect(p[199]!.text).toBe("step 203");
      expect(p[0]!.text).toBe("step 4");
    } finally { await revokeStoreAgents(t.ctx, userId, store.id); }
  });

  it("coding_task_status long-polls until the status changes", async () => {
    const { c } = await online("claude_code");
    try {
      const id = data(await delegate()).task.id;
      let calls = 0;
      setCodingSleep(async () => {
        calls++;
        if (calls === 2) { await wait(c); } // claim happens while Hermes waits
        await new Promise((r) => setTimeout(r, 2));
      });
      const r = data(await callCodingTool(t.ctx, b(), hermes, "coding_task_status", { task_id: id, wait_s: 30 }));
      expect(r.task.status).toBe("claimed");
      expect(calls).toBe(2);
      // no change within the budget: returns after wait_s polls
      calls = 0;
      const r2 = data(await callCodingTool(t.ctx, b(), hermes, "coding_task_status", { task_id: id, wait_s: 3 }));
      expect(r2.task.status).toBe("claimed");
      expect(calls).toBe(3);
    } finally { setCodingSleep(async () => { await new Promise((r) => setTimeout(r, 2)); }); await revokeStoreAgents(t.ctx, userId, store.id); }
  });
});

describe("orphans", () => {
  it("claimed task whose agent was not seen for CODING_TASK_LOST_AFTER_MS fails agent_lost (status read applies the sweep)", async () => {
    const { c } = await online("claude_code");
    try {
      await delegate();
      const task = data(await wait(c)).task;
      t.clock.advance(CODING_TASK_LOST_AFTER_MS - 1000);
      expect(data(await callCodingTool(t.ctx, b(), hermes, "coding_task_status", { task_id: task.id })).task.status).toBe("claimed");
      // a progress note is a heartbeat
      await callCodingTool(t.ctx, b(), c, "coding_task_progress", { task_id: task.id, text: "still here" });
      t.clock.advance(CODING_TASK_LOST_AFTER_MS - 1000);
      expect(data(await callCodingTool(t.ctx, b(), hermes, "coding_task_status", { task_id: task.id })).task.status).toBe("claimed");
      t.clock.advance(2000);
      const r = data(await callCodingTool(t.ctx, b(), hermes, "coding_task_status", { task_id: task.id })).task;
      expect(r).toMatchObject({ status: "failed", error: "agent_lost" });
      expect(t.email.notices.some((n) => n.subject.includes("failed"))).toBe(true);
      // the agent's late update is refused
      expect(data(await callCodingTool(t.ctx, b(), c, "coding_task_complete", { task_id: task.id, summary: "late" })).error.code).toBe("task_closed");
    } finally { await revokeStoreAgents(t.ctx, userId, store.id); }
  });

  it("the reaper sweep fails lost tasks without anyone reading them, and cancels stale unservable queued tasks", async () => {
    const { c } = await online("codex");
    try {
      await delegate();
      const claimed = data(await wait(c)).task.id;
      const cc = await online("claude_code", "soon-offline");
      expect(data(await delegate({ title: "Queued for claude", preferred_kind: "claude_code" })).delegated).toBe(true);
      void cc;
      t.clock.advance(QUEUED_STALE_MS + 1000);
      const r = await sweepLostCodingTasks(t.ctx);
      expect(r).toEqual({ lost: 1, cancelled: 1 });
      const all = await rows();
      expect(all.find((x) => x.id === claimed)).toMatchObject({ status: "failed", error: "agent_lost" });
      expect(all.find((x) => x.id !== claimed)).toMatchObject({ status: "cancelled", error: "no_agent_available" });
      expect(await sweepLostCodingTasks(t.ctx)).toEqual({ lost: 0, cancelled: 0 });
    } finally { await revokeStoreAgents(t.ctx, userId, store.id); }
  });

  it("revoking the agent mid-claim fails the task agent_revoked and the old token cannot update it", async () => {
    const { a, c } = await online("claude_code");
    await delegate();
    const task = data(await wait(c)).task;
    await revokeAgent(t.ctx, userId, a.id);
    const row = (await rows())[0]!;
    expect(row).toMatchObject({ status: "failed", error: "agent_revoked" });
    expect(data(await callCodingTool(t.ctx, b(), c, "coding_task_complete", { task_id: task.id, summary: "x" })).error.code).toBe("unauthorized");
    // revocation by the user is not a surprise: no failure notice
    expect(t.email.notices.some((n) => n.subject.includes("failed") && n.text.includes("agent_revoked"))).toBe(false);
  });

  it("revoking leaves no orphan queued task: cancelled when nobody else can take it, kept when someone can", async () => {
    const cc = await online("claude_code", "cc");
    const cx = await online("codex", "cx");
    try {
      const codexOnly = data(await delegate({ title: "Codex only task", preferred_kind: "codex" })).task.id;
      const anyKind = data(await delegate({ title: "Any agent task" })).task.id;
      await revokeAgent(t.ctx, userId, cx.a.id);
      const all = await rows();
      expect(all.find((x) => x.id === codexOnly)).toMatchObject({ status: "cancelled", error: "no_agent_available" });
      expect(all.find((x) => x.id === anyKind)!.status).toBe("queued"); // claude_code can still take it
      await revokeAgent(t.ctx, userId, cc.a.id);
      expect((await rows()).find((x) => x.id === anyKind)).toMatchObject({ status: "cancelled" });
    } finally { await revokeStoreAgents(t.ctx, userId, store.id); }
  });

  it("disconnecting the store (revokeStoreAgents) fails claimed and cancels queued tasks", async () => {
    const a1 = await online("claude_code", "d1");
    await online("codex", "d2");
    const one = data(await delegate({ title: "First job for d1" })).task.id;
    expect(data(await wait(a1.c)).task.id).toBe(one);
    await delegate({ title: "Second job queued" });
    expect(await revokeStoreAgents(t.ctx, userId, store.id)).toBeGreaterThanOrEqual(2);
    const all = await rows();
    expect(all.find((x) => x.id === one)).toMatchObject({ status: "failed", error: "agent_revoked" });
    expect(all.filter((x) => x.id !== one).every((x) => x.status === "cancelled")).toBe(true);
    expect(all.some((x) => x.status === "queued" || x.status === "claimed")).toBe(false);
  });
});

describe("cancel", () => {
  it("cancels a queued task at once (hermes tool and user route), 404 for other users", async () => {
    const { a } = await online("claude_code");
    try {
      const id = data(await delegate()).task.id;
      const r = data(await callCodingTool(t.ctx, b(), hermes, "coding_task_cancel", { task_id: id }));
      expect(r.task).toMatchObject({ status: "cancelled", error: "cancelled_by_user" });
      const id2 = data(await delegate({ title: "Another queued one" })).task.id;
      const stranger = await signup(t);
      expect((await t.app.inject({ method: "POST", url: `/v1/shopify/coding-tasks/${id2}/cancel`, headers: stranger.headers })).statusCode).toBe(404);
      // earlier tests moved the clock past the 15 min access token life
      const fresh = { authorization: `Bearer ${await signAccess(t.env, userId, u.auth.device.id, t.clock.now())}` };
      const res = await t.app.inject({ method: "POST", url: `/v1/shopify/coding-tasks/${id2}/cancel`, headers: fresh });
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe("cancelled");
      const list = await t.app.inject({ method: "GET", url: `/v1/shopify/coding-tasks?storeId=${store.id}`, headers: fresh });
      expect(list.json()).toHaveLength(2);
      expect((await t.app.inject({ method: "GET", url: `/v1/shopify/coding-tasks`, headers: stranger.headers })).json()).toEqual([]);
      void a;
    } finally { await revokeStoreAgents(t.ctx, userId, store.id); }
  });

  it("a claimed task is flagged; the agent sees cancelled:true on its next progress call and the task ends cancelled", async () => {
    const { c } = await online("claude_code");
    try {
      await delegate();
      const task = data(await wait(c)).task;
      const r = data(await callCodingTool(t.ctx, b(), hermes, "coding_task_cancel", { task_id: task.id }));
      expect(r.task.status).toBe("claimed");
      expect(r.task.progress.at(-1).text).toMatch(/cancel/i);
      const p = data(await callCodingTool(t.ctx, b(), c, "coding_task_progress", { task_id: task.id, text: "working" }));
      expect(p).toMatchObject({ ok: true, cancelled: true });
      expect((await rows())[0]).toMatchObject({ status: "cancelled", error: "cancelled_by_user" });
    } finally { await revokeStoreAgents(t.ctx, userId, store.id); }
  });

  it("a claimed task flagged for cancel is surfaced by coding_task_wait", async () => {
    const { c } = await online("codex");
    try {
      await delegate();
      const task = data(await wait(c)).task;
      await callCodingTool(t.ctx, b(), hermes, "coding_task_cancel", { task_id: task.id });
      const w = data(await wait(c));
      expect(w).toMatchObject({ task: null, cancelled: true, cancelled_task_ids: [task.id] });
      expect((await rows())[0]!.status).toBe("cancelled");
    } finally { await revokeStoreAgents(t.ctx, userId, store.id); }
  });
});
