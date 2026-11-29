// Settings → Calendar and todos → Morning brief owns one agent automation (services/calendar/morning-brief.ts, F7).
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { automations } from "../src/db/schema";
import { backfillMorningBriefs, MORNING_BRIEF_KEY } from "../src/services/calendar/morning-brief";
import { patchTimeSettings } from "../src/services/calendar/settings";
import { makeApp, MutableClock, signup, type TestApp } from "./helpers";

const clock = new MutableClock(Date.parse("2026-11-19T12:00:00Z"));
let t: TestApp;
beforeAll(async () => { t = await makeApp({ clock }); });
afterAll(async () => { await t?.close(); });

const api = (h: Record<string, string>) => ({
  get: (url: string) => t.app.inject({ method: "GET", url, headers: h }),
  patch: (url: string, payload: unknown) => t.app.inject({ method: "PATCH", url, headers: h, payload: payload as object }),
  del: (url: string) => t.app.inject({ method: "DELETE", url, headers: h }),
});
const briefRow = async (userId: string) =>
  (await t.ctx.db.select().from(automations).where(and(eq(automations.userId, userId), eq(automations.legacyJobId, MORNING_BRIEF_KEY))))[0];

describe("Morning brief setting", () => {
  it("on creates the automation at that time, a new time edits it, off pauses it, on resumes it", async () => {
    const u = await signup(t);
    const a = api(u.headers);
    expect(await briefRow(u.auth.user.id)).toBeUndefined();

    const on = await a.patch("/v1/calendar/settings", { morningBriefAt: "07:30" });
    expect(on.statusCode).toBe(200);
    expect(on.json().morningBriefAt).toBe("07:30");
    let r = await briefRow(u.auth.user.id);
    expect(r).toMatchObject({ name: "Morning brief", kind: "agent", state: "active" });
    expect(r!.trigger).toMatchObject({ type: "cron", cron: "30 7 * * *" });
    expect(r!.action.prompt).toContain("todo_view");
    expect(r!.action.prompt).toContain("weather");
    expect(r!.nextRunAt).not.toBeNull();

    await a.patch("/v1/calendar/settings", { morningBriefAt: "08:05" });
    r = await briefRow(u.auth.user.id);
    expect(r!.trigger).toMatchObject({ cron: "5 8 * * *" });

    await a.patch("/v1/calendar/settings", { morningBriefAt: null });
    r = await briefRow(u.auth.user.id);
    expect(r!.state).toBe("paused");
    expect(r!.deletedAt).toBeNull();

    await a.patch("/v1/calendar/settings", { morningBriefAt: "06:45" });
    r = await briefRow(u.auth.user.id);
    expect(r).toMatchObject({ state: "active" });
    expect(r!.trigger).toMatchObject({ cron: "45 6 * * *" });
    const list = (await a.get("/v1/automations")).json();
    expect((list.automations ?? list).filter((x: { name: string }) => x.name === "Morning brief")).toHaveLength(1);
  });

  it("deleted on the Automations page, then turned on again: it comes back (no duplicate key error)", async () => {
    const u = await signup(t);
    const a = api(u.headers);
    await a.patch("/v1/calendar/settings", { morningBriefAt: "07:00" });
    const r = await briefRow(u.auth.user.id);
    expect((await a.del(`/v1/automations/${r!.id}`)).statusCode).toBeLessThan(300);
    await a.patch("/v1/calendar/settings", { morningBriefAt: null });
    const again = await a.patch("/v1/calendar/settings", { morningBriefAt: "07:15" });
    expect(again.statusCode).toBe(200);
    const back = await briefRow(u.auth.user.id);
    expect(back).toMatchObject({ id: r!.id, state: "active", deletedAt: null });
    expect(back!.trigger).toMatchObject({ cron: "15 7 * * *" });
  });

  it("other settings leave the automation alone", async () => {
    const u = await signup(t);
    const a = api(u.headers);
    await a.patch("/v1/calendar/settings", { showDeclined: true });
    expect(await briefRow(u.auth.user.id)).toBeUndefined();
  });

  it("a time saved before the setting owned an automation gets one (on read, and by the start-up backfill)", async () => {
    const u = await signup(t); const v = await signup(t);
    // the old behaviour: only the setting was written
    await patchTimeSettings(t.ctx, u.auth.user.id, { morningBriefAt: "07:10" });
    await patchTimeSettings(t.ctx, v.auth.user.id, { morningBriefAt: "06:20" });
    expect(await briefRow(u.auth.user.id)).toBeUndefined();
    const s = await api(u.headers).get("/v1/calendar/settings");
    expect(s.json().morningBriefAt).toBe("07:10");
    expect((await briefRow(u.auth.user.id))!.trigger).toMatchObject({ cron: "10 7 * * *" });
    const r = await backfillMorningBriefs(t.ctx);
    expect(r.created).toBeGreaterThanOrEqual(1);
    expect(await briefRow(v.auth.user.id)).toMatchObject({ state: "active" });
  });

  it("deleted or paused on the Automations page: Settings reads off; turning it on again brings it back", async () => {
    const u = await signup(t); const a = api(u.headers);
    await a.patch("/v1/calendar/settings", { morningBriefAt: "07:00" });
    const r = (await briefRow(u.auth.user.id))!;
    await t.app.inject({ method: "POST", url: `/v1/automations/${r.id}/pause`, headers: u.headers });
    expect((await a.get("/v1/calendar/settings")).json().morningBriefAt).toBeNull();
    await a.patch("/v1/calendar/settings", { morningBriefAt: "07:00" });
    expect(await briefRow(u.auth.user.id)).toMatchObject({ state: "active" });
    await a.del(`/v1/automations/${r.id}`);
    expect((await a.get("/v1/calendar/settings")).json().morningBriefAt).toBeNull();
  });

  it("follows the user's time zone", async () => {
    const u = await signup(t); const a = api(u.headers);
    await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: u.headers, payload: { timeZone: "America/Toronto" } });
    await a.patch("/v1/calendar/settings", { morningBriefAt: "07:30" });
    expect((await briefRow(u.auth.user.id))!.tz).toBe("America/Toronto");
    const moved = await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: u.headers, payload: { timeZone: "Europe/Madrid" } });
    expect(moved.statusCode).toBe(200);
    const r = (await briefRow(u.auth.user.id))!;
    expect(r.tz).toBe("Europe/Madrid");
    expect(r.trigger).toMatchObject({ cron: "30 7 * * *", tz: "Europe/Madrid" });
  });

  it("adopts a Morning brief made from the Automations template instead of adding a second", async () => {
    const u = await signup(t); const a = api(u.headers);
    const mine = await t.app.inject({ method: "POST", url: "/v1/automations", headers: u.headers, payload: {
      name: "Morning brief", icon: "sun", kind: "agent", trigger: { type: "cron", cron: "0 8 * * 1-5", tz: "UTC" },
      action: { prompt: "Summarise my day.", deliver: "app", silentOk: true } } });
    expect(mine.statusCode).toBeLessThan(300);
    await a.patch("/v1/calendar/settings", { morningBriefAt: "06:40" });
    const r = (await briefRow(u.auth.user.id))!;
    expect(r.id).toBe(mine.json().id);
    expect(r.action.prompt).toBe("Summarise my day.");
    expect(r.trigger).toMatchObject({ cron: "40 6 * * *" });
    const list = (await a.get("/v1/automations")).json();
    expect((list.automations ?? list).filter((x: { name: string }) => x.name === "Morning brief")).toHaveLength(1);
  });
});
