// Lane B × lane A: calendar_change fires from a real Vixi-calendar write; calendar_relative plans its next fire from events
// and shows on the AI layer of /v1/calendar/events?include=ai; todo time-blocking creates a linked event.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { automationRuns, automations, todos } from "../src/db/schema";
import { configureAutomations } from "../src/services/automations/engine";
import { makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); configureAutomations(t.ctx, { inline: true }); });
afterAll(async () => { await t?.close(); });
const post = (url: string, headers: Record<string, string>, payload: unknown) => t.app.inject({ method: "POST", url, headers, payload: payload as object });

describe("calendar triggers", () => {
  it("calendar_change + calendar_relative + AI layer + time-blocking", async () => {
    const s = await signup(t); // 2026-10-15T12:00Z
    const change = (await post("/v1/automations", s.headers, { name: "New meeting", kind: "reminder", trigger: { type: "calendar_change", on: ["created"], filter: { titleContains: "acme" } }, action: { text: "prep" } })).json();
    const rel = (await post("/v1/automations", s.headers, { name: "Brief me", kind: "reminder", trigger: { type: "calendar_relative", offsetMin: -15, filter: { titleContains: "acme" } }, action: { text: "brief" }, showOnCalendar: true })).json();
    expect(rel.nextRunAt).toBeNull();
    const ev = await post("/v1/calendar/events", s.headers, { title: "ACME sync", start: "2026-10-16T15:00:00Z", end: "2026-10-16T15:30:00Z" });
    expect(ev.statusCode).toBe(201);
    await post("/v1/calendar/events", s.headers, { title: "Lunch", start: "2026-10-16T17:00:00Z", end: "2026-10-16T18:00:00Z" });
    const runs = await t.ctx.db.select().from(automationRuns).where(eq(automationRuns.automationId, change.id));
    expect(runs).toHaveLength(1);
    expect(runs[0]!.reason).toMatchObject({ source: "calendar", kind: "created" });
    const [r] = await t.ctx.db.select().from(automations).where(eq(automations.id, rel.id));
    expect(r!.nextRunAt?.toISOString()).toBe("2026-10-16T14:45:00.000Z");
    const cal = (await t.app.inject({ method: "GET", url: "/v1/calendar/events?from=2026-10-16T00:00:00Z&to=2026-10-17T00:00:00Z&include=ai", headers: s.headers })).json();
    expect(cal.occurrences).toEqual([expect.objectContaining({ automationId: rel.id, at: "2026-10-16T14:45:00.000Z" })]);
    const td = (await post("/v1/todos", s.headers, { title: "Write report" })).json();
    const blk = await post(`/v1/todos/${td.id}/schedule`, s.headers, { start: "2026-10-16T19:00:00Z", durationMin: 60 });
    expect(blk.statusCode).toBe(201);
    expect(blk.json().event).toMatchObject({ title: "Write report", todoId: td.id, end: expect.stringContaining("2026-10-16T20:00:00") });
    const [row] = await t.ctx.db.select().from(todos).where(eq(todos.id, td.id));
    expect(row!.scheduledEventId).toBe(blk.json().event.id);
    const plan = (await post("/v1/todos/plan-day", s.headers, { date: "2026-10-16" })).json();
    expect(plan.date).toBe("2026-10-16");
  });
});
