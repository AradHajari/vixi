// Lane B todos: default list, views (today / upcoming / done), reorder, recurrence, rollover, agent todos, undo.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { timeSettings, todos as todosT } from "../src/db/schema";
import { configureAutomations } from "../src/services/automations/engine";
import { undoChange } from "../src/services/changes";
import { rolloverOnce } from "../src/services/todos";
import { instanceToken, instHeaders, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); configureAutomations(t.ctx, { inline: true }); });
afterAll(async () => { await t?.close(); });

const post = (url: string, headers: Record<string, string>, payload: unknown) => t.app.inject({ method: "POST", url, headers, payload: payload as object });
const get = async (url: string, headers: Record<string, string>) => (await t.app.inject({ method: "GET", url, headers })).json();
const titles = (r: { todos: Array<{ title: string }> }) => r.todos.map((x) => x.title);

describe("todos", () => {
  it("views: today = planned today / due ≤ today / done today; upcoming; done", async () => {
    const s = await signup(t); // clock 2026-10-15T12:00Z, tz UTC
    const lists = await get("/v1/todo-lists", s.headers);
    expect(lists.lists).toEqual([expect.objectContaining({ name: "My todos", provider: "vixi", isDefault: true })]);
    await post("/v1/todos", s.headers, { title: "Planned today", plannedFor: "2026-10-15" });
    await post("/v1/todos", s.headers, { title: "Overdue", dueDate: "2026-10-14" });
    await post("/v1/todos", s.headers, { title: "Due at 18:00", dueAt: "2026-10-15T18:00:00Z" });
    await post("/v1/todos", s.headers, { title: "Tomorrow", plannedFor: "2026-10-16" });
    await post("/v1/todos", s.headers, { title: "Inbox" });
    const done = (await post("/v1/todos", s.headers, { title: "Done today", plannedFor: "2026-10-15" })).json();
    await t.app.inject({ method: "PATCH", url: `/v1/todos/${done.id}`, headers: s.headers, payload: { done: true } });
    expect(titles(await get("/v1/todos?view=today", s.headers)).sort()).toEqual(["Done today", "Due at 18:00", "Overdue", "Planned today"]);
    expect(titles(await get("/v1/todos?view=upcoming", s.headers))).toEqual(["Tomorrow"]);
    expect(titles(await get("/v1/todos?view=done", s.headers))).toEqual(["Done today"]);
    expect(titles(await get("/v1/todos?view=all", s.headers))).toHaveLength(5);
  });

  it("reorder with fractional keys", async () => {
    const s = await signup(t);
    const ids: string[] = [];
    for (const title of ["A", "B", "C"]) ids.push((await post("/v1/todos", s.headers, { title })).json().id);
    await post("/v1/todos/reorder", s.headers, { id: ids[2], after: null, before: ids[0] }); // C to the top
    expect(titles(await get("/v1/todos?view=all", s.headers))).toEqual(["C", "A", "B"]);
    await post("/v1/todos/reorder", s.headers, { id: ids[2], after: ids[0] }); // C after A
    expect(titles(await get("/v1/todos?view=all", s.headers))).toEqual(["A", "C", "B"]);
  });

  it("completing a recurring todo creates the next one; undo restores", async () => {
    const s = await signup(t);
    const r = (await post("/v1/todos", s.headers, { title: "Weekly review", dueDate: "2026-10-16", recurrence: "FREQ=WEEKLY" })).json();
    await t.app.inject({ method: "PATCH", url: `/v1/todos/${r.id}`, headers: s.headers, payload: { done: true } });
    const open = (await get("/v1/todos?view=all", s.headers)).todos;
    expect(open).toEqual([expect.objectContaining({ title: "Weekly review", dueDate: "2026-10-23", recurrence: "FREQ=WEEKLY" })]);
    const del = (await post("/v1/todos", s.headers, { title: "Oops" })).json();
    await t.app.inject({ method: "DELETE", url: `/v1/todos/${del.id}`, headers: s.headers });
    const changes = await t.ctx.db.query.changes.findMany({ where: (c, { and, eq: e }) => and(e(c.entityId, del.id), e(c.op, "delete")) });
    await undoChange(t.ctx, s.auth.user.id, changes[0]!.id);
    expect(titles(await get("/v1/todos?view=all", s.headers))).toContain("Oops");
  });

  it("rollover moves yesterday's undone planned items to today (auto), not with never", async () => {
    const s = await signup(t);
    const x = (await post("/v1/todos", s.headers, { title: "Yesterday", plannedFor: "2026-10-14" })).json();
    await rolloverOnce(t.ctx);
    const [row] = await t.ctx.db.select().from(todosT).where(eq(todosT.id, x.id));
    expect(row).toMatchObject({ plannedFor: "2026-10-15", carriedOver: true });
    const s2 = await signup(t);
    await t.ctx.db.insert(timeSettings).values({ userId: s2.auth.user.id, data: { todoRollover: "never" } });
    const y = (await post("/v1/todos", s2.headers, { title: "Keep", plannedFor: "2026-10-14" })).json();
    await rolloverOnce(t.ctx);
    const [row2] = await t.ctx.db.select().from(todosT).where(eq(todosT.id, y.id));
    expect(row2!.plannedFor).toBe("2026-10-14");
  });

  it("agent todos over the internal API carry the session and show while Vixi works", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const r = await post("/internal/instance/todos", { ...instHeaders(tok), "x-vixi-session": "sess-9" }, { title: "Book dentist", assignee: "vixi", sessionId: "sess-9" });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ assignee: "vixi", sessionId: "sess-9", runStatus: "running", createdBy: "agent" });
    expect(titles(await get("/v1/todos?view=today", s.headers))).toEqual(["Book dentist"]);
    const c = await post(`/internal/instance/todos/${r.json().id}/complete`, instHeaders(tok), {});
    expect(c.json()).toMatchObject({ doneAt: expect.any(String), runStatus: "done" });
  });
});

describe("todos robustness (QA-070..074)", () => {
  const patch = (id: string, h: Record<string, string>, payload: unknown) => t.app.inject({ method: "PATCH", url: `/v1/todos/${id}`, headers: h, payload: payload as object });
  const make = async (h: Record<string, string>, body: object) => (await post("/v1/todos", h, body)).json();

  it("impossible dates are 400, non-uuid ids are 404", async () => {
    const s = await signup(t);
    expect((await post("/v1/todos", s.headers, { title: "x", dueDate: "2026-02-30" })).statusCode).toBe(400);
    expect((await post("/v1/todos", s.headers, { title: "x", plannedFor: "2026-13-01" })).statusCode).toBe(400);
    expect((await post("/v1/todos/plan-day", s.headers, { date: "2026-02-30" })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "GET", url: "/v1/todos/not-a-uuid", headers: s.headers })).statusCode).toBe(404);
    expect((await post("/v1/todos", s.headers, { title: "x", listId: "nope" })).statusCode).toBe(404);
    expect((await post("/v1/todos", s.headers, { title: "x", parentId: "nope" })).statusCode).toBe(404);
    expect((await patch("not-a-uuid", s.headers, { title: "y" })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/v1/todos?view=list&listId=nope", headers: s.headers })).statusCode).toBe(404);
  });

  it("refuses self-parent and parent cycles", async () => {
    const s = await signup(t);
    const x = await make(s.headers, { title: "X" });
    const y = await make(s.headers, { title: "Y", parentId: x.id });
    const z = await make(s.headers, { title: "Z", parentId: y.id });
    expect((await patch(x.id, s.headers, { parentId: x.id })).statusCode).toBe(400);
    expect((await patch(x.id, s.headers, { parentId: y.id })).statusCode).toBe(400);
    expect((await patch(x.id, s.headers, { parentId: z.id })).statusCode).toBe(400);
    expect((await patch(z.id, s.headers, { parentId: x.id })).statusCode).toBe(200);
    expect((await patch(z.id, s.headers, { parentId: "nope" })).statusCode).toBe(404);
    expect((await get("/v1/todos?view=all", s.headers)).todos).toHaveLength(3);
  });

  it("delete cascades through every level and undo restores exactly that branch", async () => {
    const s = await signup(t);
    const p = await make(s.headers, { title: "P" });
    const c = await make(s.headers, { title: "C", parentId: p.id });
    const gc = await make(s.headers, { title: "GC", parentId: c.id });
    const del = (await t.app.inject({ method: "DELETE", url: `/v1/todos/${p.id}`, headers: s.headers })).json();
    expect((await t.app.inject({ method: "GET", url: `/v1/todos/${gc.id}`, headers: s.headers })).statusCode).toBe(404);
    expect(await get("/v1/todos?view=all", s.headers)).toEqual({ todos: [] });
    await undoChange(t.ctx, s.auth.user.id, del.changeId);
    expect(titles(await get("/v1/todos?view=all", s.headers)).sort()).toEqual(["C", "GC", "P"]);
  });

  it("completing a recurring todo is idempotent: concurrent taps and toggles make one next instance", async () => {
    const s = await signup(t);
    const r = await make(s.headers, { title: "Daily", dueDate: "2026-10-15", recurrence: "RRULE:FREQ=DAILY" });
    await Promise.all([1, 2, 3, 4].map(() => patch(r.id, s.headers, { done: true })));
    const open = () => get("/v1/todos?view=all", s.headers).then((x) => x.todos.filter((q: { title: string }) => q.title === "Daily"));
    expect(await open()).toHaveLength(1);
    await patch(r.id, s.headers, { done: false });
    await patch(r.id, s.headers, { done: true });
    const after = await open();
    expect(after).toHaveLength(1);
    expect(after[0].dueDate).toBe("2026-10-16");
  });
});
