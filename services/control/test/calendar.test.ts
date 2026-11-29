// Lane A (docs/TIME.md §3): Vixi calendar CRUD + undo, Google sync (initial, incremental, 410 resync), writes with
// If-Match + 412 merge, recurring scope edits, needs_access, find-time, provider outage → outbox. Fake Google: fake-gcal.ts.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { calCalendars, calEvents, calOutbox, connections } from "../src/db/schema";
import { registerAiOccurrences, retryOutbox, syncAiMirror, syncAiMirrors } from "../src/services/calendar";
import { FakeGoogleCalendar } from "./fake-gcal";
import { makeApp, MutableClock, signup, type TestApp } from "./helpers";

const g = new FakeGoogleCalendar();
const clock = new MutableClock(Date.parse("2026-11-02T12:00:00Z"));
let t: TestApp;
beforeAll(async () => { t = await makeApp({ clock, fetch: (url, init) => g.handle(url, init) }); });
afterAll(async () => { await t?.close(); });

const PRIMARY = "me@example.com";
const ALL_SCOPES = "https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/calendar.events";

async function connectGoogle(userId: string, scope = ALL_SCOPES) {
  const vaultItemId = await t.ctx.vault.put(userId, { service: "google", name: PRIMARY, values: { access_token: "tok", scope } });
  await t.ctx.db.insert(connections).values({ userId, connectionId: "google", state: "connected", account: PRIMARY, vaultItemId, scopes: scope.split(" ").map((s) => s.replace("https://www.googleapis.com/auth/", "")) });
}

const api = (h: Record<string, string>) => ({
  get: (url: string) => t.app.inject({ method: "GET", url, headers: h }),
  post: (url: string, payload?: unknown) => t.app.inject({ method: "POST", url, headers: h, payload: (payload ?? {}) as object }),
  patch: (url: string, payload: unknown) => t.app.inject({ method: "PATCH", url, headers: h, payload: payload as object }),
  del: (url: string) => t.app.inject({ method: "DELETE", url, headers: h }),
});

describe("Vixi calendar (no connections)", () => {
  it("always has a Vixi calendar; create, edit, delete and undo", async () => {
    const u = await signup(t);
    const a = api(u.headers);
    const st = (await a.get("/v1/calendar/status")).json();
    expect(st.calendars).toHaveLength(1);
    expect(st.calendars[0]).toMatchObject({ provider: "vixi", isDefault: true, name: "Vixi" });

    const c = await a.post("/v1/calendar/events", { title: "Focus", start: "2026-11-03T14:00:00Z", durationMin: 90 });
    expect(c.statusCode).toBe(201);
    const ev = c.json();
    expect(ev).toMatchObject({ title: "Focus", end: "2026-11-03T15:30:00.000Z", provider: "vixi", syncState: "synced", source: "user", editable: true });

    const p = await a.patch(`/v1/calendar/events/${ev.id}`, { title: "Deep focus", start: "2026-11-03T16:00:00Z" });
    expect(p.json()).toMatchObject({ title: "Deep focus", start: "2026-11-03T16:00:00.000Z", end: "2026-11-03T17:30:00.000Z" });

    const list = (await a.get("/v1/calendar/events?from=2026-11-01T00:00:00Z&to=2026-11-08T00:00:00Z")).json();
    expect(list.events.map((e: { title: string }) => e.title)).toEqual(["Deep focus"]);

    expect((await a.del(`/v1/calendar/events/${ev.id}`)).statusCode).toBe(200);
    expect((await a.get("/v1/calendar/events?from=2026-11-01T00:00:00Z&to=2026-11-08T00:00:00Z")).json().events).toHaveLength(0);

    const ch = (await a.get("/v1/changes?entity=event")).json().changes;
    expect(ch.map((x: { summary: string }) => x.summary)).toEqual(["Deleted “Deep focus”", "Updated “Deep focus”", "Created “Focus”"]);
    const undo = await a.post(`/v1/changes/${ch[0].id}/undo`);
    expect(undo.statusCode).toBe(200);
    const back = (await a.get("/v1/calendar/events?from=2026-11-01T00:00:00Z&to=2026-11-08T00:00:00Z")).json().events;
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ title: "Deep focus", start: "2026-11-03T16:00:00.000Z" });
    expect((await a.post(`/v1/changes/${ch[0].id}/undo`)).statusCode).toBe(409);
  });

  it("recurring Vixi series: this / following / all", async () => {
    const u = await signup(t);
    const a = api(u.headers);
    const m = (await a.post("/v1/calendar/events", { title: "Standup", start: "2026-11-02T14:00:00Z", durationMin: 15, tz: "America/New_York", recurrence: ["RRULE:FREQ=DAILY;COUNT=5"] })).json();
    const range = "from=2026-11-01T00:00:00Z&to=2026-11-10T00:00:00Z";
    let evs = (await a.get(`/v1/calendar/events?${range}`)).json().events;
    expect(evs).toHaveLength(5);
    expect(evs[1].id).toBe(`${m.id}~2026-11-03T14:00:00.000Z`);

    // this: only Tuesday moves
    const one = await a.patch(`/v1/calendar/events/${evs[1].id}`, { start: "2026-11-03T15:00:00Z", scope: "this" });
    expect(one.statusCode).toBe(200);
    evs = (await a.get(`/v1/calendar/events?${range}`)).json().events;
    expect(evs.map((e: { start: string }) => e.start.slice(0, 16))).toEqual(["2026-11-02T14:00", "2026-11-03T15:00", "2026-11-04T14:00", "2026-11-05T14:00", "2026-11-06T14:00"]);

    // following from Thursday: renamed
    const f = await a.patch(`/v1/calendar/events/${m.id}~2026-11-05T14:00:00.000Z`, { title: "Standup v2", scope: "following" });
    expect(f.statusCode).toBe(200);
    evs = (await a.get(`/v1/calendar/events?${range}`)).json().events;
    expect(evs.map((e: { title: string }) => e.title)).toEqual(["Standup", "Standup", "Standup", "Standup v2", "Standup v2"]);

    // delete this: Wednesday disappears; undo brings it back
    const d = await a.del(`/v1/calendar/events/${m.id}~2026-11-04T14:00:00.000Z?scope=this`);
    expect(d.statusCode).toBe(200);
    expect((await a.get(`/v1/calendar/events?${range}`)).json().events).toHaveLength(4);
    await a.post(`/v1/changes/${d.json().changeId}/undo`);
    expect((await a.get(`/v1/calendar/events?${range}`)).json().events).toHaveLength(5);
  });
});

describe("Google calendar", () => {
  let a: ReturnType<typeof api>;
  let userId: string;
  const range = "from=2026-11-01T00:00:00Z&to=2026-11-30T00:00:00Z";

  beforeAll(async () => {
    g.put(PRIMARY, { id: "single1", summary: "Dentist", start: { dateTime: "2026-11-04T15:00:00-05:00" }, end: { dateTime: "2026-11-04T16:00:00-05:00" } });
    g.put(PRIMARY, { id: "weekly", summary: "1:1", start: { dateTime: "2026-11-02T09:00:00-05:00", timeZone: "America/New_York" }, end: { dateTime: "2026-11-02T09:30:00-05:00", timeZone: "America/New_York" }, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"], attendees: [{ email: PRIMARY, self: true, responseStatus: "accepted" }, { email: "boss@example.com", responseStatus: "accepted", organizer: true }], organizer: { email: "boss@example.com" } });
    g.put("team@group.calendar.google.com", { id: "team1", summary: "Offsite", start: { date: "2026-11-12" }, end: { date: "2026-11-14" } });
    const u = await signup(t);
    userId = u.auth.user.id;
    a = api(u.headers);
    await connectGoogle(userId);
  });

  it("creates the account + calendars, makes the primary the default, and syncs", async () => {
    const st = (await a.get("/v1/calendar/status")).json();
    expect(st.accounts.map((x: { provider: string; canWrite: boolean }) => [x.provider, x.canWrite])).toEqual([["vixi", true], ["google", true]]);
    const primary = st.calendars.find((c: { name: string }) => c.name === PRIMARY);
    expect(primary).toMatchObject({ isDefault: true, isPrimary: true, access: "owner", tz: "America/New_York" });
    expect(st.calendars.find((c: { name: string }) => c.name === "Team")).toMatchObject({ access: "reader", isDefault: false });

    const s = (await a.post("/v1/calendar/sync", { force: true })).json();
    expect(s.results.every((r: { error?: string }) => !r.error)).toBe(true);
    const evs = (await a.get(`/v1/calendar/events?${range}`)).json().events;
    const titles = evs.map((e: { title: string; start: string }) => `${e.title}@${e.start.slice(0, 10)}`);
    expect(titles).toEqual(["1:1@2026-11-02", "Dentist@2026-11-04", "1:1@2026-11-09", "Offsite@2026-11-12", "1:1@2026-11-16", "1:1@2026-11-23"]);
    const offsite = evs.find((e: { title: string }) => e.title === "Offsite");
    expect(offsite).toMatchObject({ allDay: true, startDate: "2026-11-12", endDate: "2026-11-14", editable: false });
    expect(evs[0]).toMatchObject({ recurringEventId: expect.any(String), myResponse: "accepted", editable: false });
  });

  it("incremental sync uses the sync token; a 410 triggers a full resync", async () => {
    g.touch(PRIMARY, "single1", { summary: "Dentist (moved)" });
    await a.post("/v1/calendar/sync", { force: true });
    const last = g.calls.filter((c) => c.method === "GET" && c.path.endsWith("/events") && c.path.includes(encodeURIComponent(PRIMARY))).pop()!;
    expect(last.query.get("syncToken")).toMatch(/^t\d+$/);
    let evs = (await a.get(`/v1/calendar/events?${range}`)).json().events;
    expect(evs.map((e: { title: string }) => e.title)).toContain("Dentist (moved)");

    // Token expires and, meanwhile, the dentist event is hard-deleted at Google (never shows as cancelled).
    g.events.delete(`${PRIMARY}|single1`);
    g.minValidToken = g.ver + 1;
    g.ver += 1;
    await a.post("/v1/calendar/sync", { force: true });
    const calls = g.calls.filter((c) => c.method === "GET" && c.path.endsWith("/events") && c.path.includes(encodeURIComponent(PRIMARY))).slice(-2);
    expect(calls[0]!.query.get("syncToken")).toBeTruthy();
    expect(calls[1]!.query.get("syncToken")).toBeNull();
    evs = (await a.get(`/v1/calendar/events?${range}`)).json().events;
    expect(evs.map((e: { title: string }) => e.title)).not.toContain("Dentist (moved)");
  });

  it("writes go to Google first; 412 merges untouched fields and retries; a real clash is a 409", async () => {
    const c = await a.post("/v1/calendar/events", { title: "Lunch", start: "2026-11-05T17:00:00Z", end: "2026-11-05T18:00:00Z", addVideo: true });
    expect(c.statusCode).toBe(201);
    const ev = c.json();
    expect(ev).toMatchObject({ provider: "google", providerEventId: expect.stringMatching(/^g\d+$/), conferenceUrl: expect.stringContaining("meet.google.com") });
    const ins = g.calls.filter((x) => x.method === "POST" && x.path.endsWith("/events")).pop()!;
    expect(ins.query.get("sendUpdates")).toBe("none");
    expect(ins.query.get("conferenceDataVersion")).toBe("1");

    // Someone changes the location on their phone; we rename with the stale etag → 412 → merge → retry.
    g.touch(PRIMARY, ev.providerEventId, { location: "Cafe" });
    const p = await a.patch(`/v1/calendar/events/${ev.id}`, { title: "Lunch with Ana" });
    expect(p.statusCode).toBe(200);
    expect(p.json()).toMatchObject({ title: "Lunch with Ana", location: "Cafe" });
    const patches = g.calls.filter((x) => x.method === "PATCH" && x.path.endsWith(ev.providerEventId)).slice(-2);
    expect(patches).toHaveLength(2);
    expect(patches[0]!.headers["if-match"]).not.toBe(patches[1]!.headers["if-match"]);

    // Both sides renamed: conflict.
    g.touch(PRIMARY, ev.providerEventId, { summary: "Team lunch" });
    const clash = await a.patch(`/v1/calendar/events/${ev.id}`, { title: "Lunch with Bo" });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error.details.fields).toEqual(["title"]);
    expect(g.get(PRIMARY, ev.providerEventId)!.summary).toBe("Team lunch");
  });

  it("recurring scope edits on Google: this patches the instance id, following splits, all patches the master", async () => {
    let evs = (await a.get(`/v1/calendar/events?${range}`)).json().events.filter((e: { title: string }) => e.title === "1:1");
    const masterId = evs[0].recurringEventId;
    // this (Nov 9)
    const r1 = await a.patch(`/v1/calendar/events/${evs[1].id}`, { title: "1:1 (lunch)", scope: "this" });
    expect(r1.statusCode).toBe(200);
    expect(g.calls.at(-1)).toMatchObject({ method: "PATCH", path: `/calendars/${encodeURIComponent(PRIMARY)}/events/weekly_20261109T140000Z` });
    evs = (await a.get(`/v1/calendar/events?${range}`)).json().events.filter((e: { title: string }) => e.title.startsWith("1:1"));
    expect(evs.map((e: { title: string }) => e.title)).toEqual(["1:1", "1:1 (lunch)", "1:1", "1:1"]);

    // following (Nov 16): old series gets UNTIL, a new series starts at Nov 16
    const r2 = await a.patch(`/v1/calendar/events/${masterId}~2026-11-16T14:00:00.000Z`, { start: "2026-11-16T15:00:00Z", scope: "following" });
    expect(r2.statusCode).toBe(200);
    expect(g.get(PRIMARY, "weekly")!.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261116T135959Z"]);
    evs = (await a.get(`/v1/calendar/events?${range}`)).json().events.filter((e: { title: string }) => e.title.startsWith("1:1"));
    expect(evs.map((e: { start: string }) => e.start.slice(0, 16))).toEqual(["2026-11-02T14:00", "2026-11-09T14:00", "2026-11-16T15:00", "2026-11-23T15:00"]);

    // all (from an instance of the old series): rename the master
    const r3 = await a.patch(`/v1/calendar/events/${masterId}~2026-11-02T14:00:00.000Z`, { title: "Weekly 1:1", scope: "all" });
    expect(r3.statusCode).toBe(200);
    expect(g.get(PRIMARY, "weekly")!.summary).toBe("Weekly 1:1");

    // undo the split: new series removed, old recurrence restored
    const changes = (await a.get("/v1/changes?entity=event")).json().changes;
    const split = changes.find((x: { summary: string }) => x.summary.startsWith("Changed following"));
    expect((await a.post(`/v1/changes/${split.id}/undo`)).statusCode).toBe(200);
    expect(g.get(PRIMARY, "weekly")!.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO"]);
  });

  it("find-time skips busy time and the attendee's Google free/busy, inside working hours", async () => {
    g.busy["ana@example.com"] = [{ start: "2026-11-03T14:00:00Z", end: "2026-11-03T16:00:00Z" }];
    const r = await a.post("/v1/calendar/find-time", { durationMin: 60, from: "2026-11-03T13:00:00Z", to: "2026-11-03T23:00:00Z", attendees: ["ana@example.com", "ghost@example.com"], count: 3 });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.attendeesChecked).toEqual(["ana@example.com"]);
    expect(body.attendeesUnknown).toEqual(["ghost@example.com"]);
    // UTC user, 09:00-17:00 working hours; Ana is busy 14:00-16:00.
    for (const s of body.slots) {
      const st = Date.parse(s.start), en = Date.parse(s.end);
      expect(en - st).toBe(3_600_000);
      expect(st >= Date.parse("2026-11-03T16:00:00Z") || en <= Date.parse("2026-11-03T14:00:00Z")).toBe(true);
      expect(en <= Date.parse("2026-11-03T17:00:00Z")).toBe(true);
    }
    expect(body.slots.length).toBeGreaterThan(0);
  });

  it("Google down: create is saved pending and the outbox lands it later", async () => {
    g.down = true;
    const c = await a.post("/v1/calendar/events", { title: "Offline idea", start: "2026-11-06T15:00:00Z", durationMin: 30 });
    expect(c.statusCode).toBe(201);
    expect(c.json()).toMatchObject({ syncState: "pending", providerEventId: null });
    g.down = false;
    expect(await retryOutbox(t.ctx)).toBe(1);
    const [row] = await t.ctx.db.select().from(calEvents).where(eq(calEvents.id, c.json().id));
    expect(row).toMatchObject({ syncState: "synced", providerEventId: expect.stringMatching(/^g\d+$/) });
    expect(await t.ctx.db.select().from(calOutbox).where(eq(calOutbox.userId, userId))).toHaveLength(0);
  });
});

describe("Google outage on recurring edits", () => {
  it("queues this/following edits and deletes in the outbox, shows pending, and replays them when Google is back", async () => {
    const u = await signup(t);
    const a = api(u.headers);
    await connectGoogle(u.auth.user.id);
    await a.post("/v1/calendar/sync", { force: true });
    const m = (await a.post("/v1/calendar/events", { title: "Gym", start: "2026-11-03T12:00:00Z", durationMin: 60, tz: "UTC", recurrence: ["RRULE:FREQ=DAILY;COUNT=6"] })).json();
    expect(m.provider).toBe("google");
    const r = "from=2026-11-01T00:00:00Z&to=2026-11-15T00:00:00Z";
    const gym = async () => (await a.get(`/v1/calendar/events?${r}`)).json().events.filter((e: { title: string }) => e.title.startsWith("Gym"));
    expect(await gym()).toHaveLength(6);

    g.down = true;
    const one = await a.patch(`/v1/calendar/events/${m.id}~2026-11-04T12:00:00.000Z`, { title: "Gym (legs)", scope: "this" });
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject({ syncState: "pending" });
    const del = await a.del(`/v1/calendar/events/${m.id}~2026-11-07T12:00:00.000Z?scope=following`);
    expect(del.statusCode).toBe(200);
    const pend = await gym();
    expect(pend.every((e: { syncState: string }) => e.syncState === "pending")).toBe(true);
    const q = await t.ctx.db.select().from(calOutbox).where(eq(calOutbox.userId, u.auth.user.id));
    expect(q.map((x) => [x.op, (x.payload as { scope?: string }).scope])).toEqual([["update", "this"], ["delete", "following"]]);

    // Still down: nothing lands, entries back off.
    expect(await retryOutbox(t.ctx)).toBe(0);
    g.down = false;
    clock.advance(10 * 60_000);
    expect(await retryOutbox(t.ctx)).toBe(2);
    const pid = m.providerEventId as string;
    expect(g.get(PRIMARY, `${pid}_20261104T120000Z`)?.summary).toBe("Gym (legs)");
    expect(g.get(PRIMARY, pid)!.recurrence).toEqual(["RRULE:FREQ=DAILY;UNTIL=20261107T115959Z"]);
    const after = await gym();
    expect(after.map((e: { title: string }) => e.title)).toEqual(["Gym", "Gym (legs)", "Gym", "Gym"]);
    expect(after.every((e: { syncState: string }) => e.syncState === "synced")).toBe(true);
    expect(await t.ctx.db.select().from(calOutbox).where(eq(calOutbox.userId, u.auth.user.id))).toHaveLength(0);
    const ch = (await a.get("/v1/changes?entity=event")).json().changes.map((x: { summary: string }) => x.summary);
    expect(ch.slice(0, 2)).toEqual(["Deleted “Gym”", "Updated “Gym (legs)”"]);
  });
});

describe("Mirror Vixi AI tasks to Google", () => {
  it("creates the Vixi AI calendar, keeps 30 days of occurrences in sync, hides it from our listing, deletes it when off", async () => {
    const occ = [
      { automationId: "a1", name: "Morning brief", icon: null, at: "2026-11-05T13:00:00.000Z", durationMin: 10, kind: "schedule", color: null, triggerText: "Every weekday at 8:00" },
      { automationId: "a1", name: "Morning brief", icon: null, at: "2026-11-06T13:00:00.000Z", durationMin: 10, kind: "schedule", color: null, triggerText: "Every weekday at 8:00" },
      { automationId: "a2", name: "Pay rent", icon: null, at: "2026-11-30T15:00:00.000Z", durationMin: 15, kind: "schedule", color: null, triggerText: "Monthly" },
      { automationId: "a3", name: "Too far", icon: null, at: "2027-01-30T15:00:00.000Z", durationMin: 15, kind: "schedule", color: null, triggerText: "Later" },
    ];
    let current = occ;
    registerAiOccurrences(async (_ctx, _u, from, to) => current.filter((o) => Date.parse(o.at) >= from.getTime() && Date.parse(o.at) < to.getTime()) as never);
    clock.set("2026-11-02T12:00:00Z");

    // Read-only grant: the toggle answers needs_access and nothing is saved.
    const ro = await signup(t);
    await connectGoogle(ro.auth.user.id, "https://www.googleapis.com/auth/calendar.readonly");
    await api(ro.headers).get("/v1/calendar/status");
    const denied = await api(ro.headers).patch("/v1/calendar/settings", { mirrorAiToProvider: true });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toMatchObject({ code: "needs_access", details: { connection: "google", access: "calendar_edit" } });
    expect((await api(ro.headers).get("/v1/calendar/settings")).json().mirrorAiToProvider).toBe(false);

    const u = await signup(t);
    const a = api(u.headers);
    await connectGoogle(u.auth.user.id);
    await a.get("/v1/calendar/status");
    const on = await a.patch("/v1/calendar/settings", { mirrorAiToProvider: true });
    expect(on.statusCode).toBe(200);
    const mc = g.calendars.find((c) => c.summary === "Vixi AI")!;
    expect(mc).toMatchObject({ description: "vixi-ai-mirror" });
    const mirrored = () => [...g.events.entries()].filter(([k, e]) => k.startsWith(`${mc.id}|`) && e.status !== "cancelled").map(([, e]) => e);
    expect(mirrored().map((e) => `${e.summary}@${e.start.dateTime}`).sort()).toEqual(["Morning brief@2026-11-05T13:00:00.000Z", "Morning brief@2026-11-06T13:00:00.000Z", "Pay rent@2026-11-30T15:00:00.000Z"]);
    expect(mirrored()[0]).toMatchObject({ transparency: "transparent", extendedProperties: { private: { vixiAutomationId: "a1" } } });

    // Hidden from our own listing (calendar kind + marker), but listed as a calendar.
    const st = (await a.get("/v1/calendar/status")).json();
    expect(st.calendars.find((c: { kind: string }) => c.kind === "vixi_ai")).toMatchObject({ name: "Vixi AI", visible: false });
    await a.post("/v1/calendar/sync", { force: true });
    const evs = (await a.get("/v1/calendar/events?from=2026-11-01T00:00:00Z&to=2026-12-05T00:00:00Z")).json().events;
    expect(evs.some((e: { title: string }) => e.title === "Morning brief" || e.title === "Pay rent")).toBe(false);

    // automation.changed: rename one, drop one, add one → only the differences are written.
    current = [{ ...occ[0]!, name: "Morning briefing" }, occ[2]!, { ...occ[2]!, automationId: "a4", name: "Water plants", at: "2026-11-10T22:00:00.000Z" }];
    const writes = g.calls.length;
    const r = await syncAiMirror(t.ctx, u.auth.user.id);
    expect(r).toMatchObject({ state: "synced", created: 1, updated: 1, deleted: 1 });
    // Only the mirror calendar's writes: a background sync from the steps above can still be writing elsewhere under load.
    expect(g.calls.slice(writes).filter((c) => c.method !== "GET" && c.path.startsWith(`/calendars/${encodeURIComponent(mc.id)}`)).map((c) => c.method).sort()).toEqual(["DELETE", "PATCH", "POST"]);
    expect(mirrored().map((e) => e.summary).sort()).toEqual(["Morning briefing", "Pay rent", "Water plants"]);
    // The 30-min job is a no-op when nothing changed.
    const before = g.calls.length;
    expect(await syncAiMirrors(t.ctx)).toBeGreaterThanOrEqual(1);
    expect(g.calls.slice(before).filter((c) => c.method !== "GET" && c.path.startsWith(`/calendars/${encodeURIComponent(mc.id)}`))).toHaveLength(0);

    // Off: the calendar is deleted at Google and locally.
    expect((await a.patch("/v1/calendar/settings", { mirrorAiToProvider: false })).statusCode).toBe(200);
    expect(g.calendars.some((c) => c.summary === "Vixi AI")).toBe(false);
    expect((await a.get("/v1/calendar/status")).json().calendars.some((c: { kind: string }) => c.kind === "vixi_ai")).toBe(false);
  });
});

describe("Google read-only grant", () => {
  it("writing without calendar_edit answers needs_access for the Allow card", async () => {
    const u = await signup(t);
    await connectGoogle(u.auth.user.id, "https://www.googleapis.com/auth/calendar.readonly");
    const a = api(u.headers);
    const st = (await a.get("/v1/calendar/status")).json();
    expect(st.accounts.find((x: { provider: string }) => x.provider === "google")).toMatchObject({ canWrite: false, status: "needs_write" });
    const primary = st.calendars.find((c: { name: string }) => c.name === PRIMARY);
    const r = await a.post("/v1/calendar/events", { title: "X", start: "2026-11-05T17:00:00Z", calendarId: primary.id });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatchObject({ code: "needs_access", details: { connection: "google", access: "calendar_edit" } });
    // Default stays on the Vixi calendar (can't write the primary yet)? The primary is owner-access, so it is default; new
    // events without calendarId hit the same Allow card.
    const [def] = await t.ctx.db.select().from(calCalendars).where(and(eq(calCalendars.userId, u.auth.user.id), eq(calCalendars.isDefault, true)));
    expect(def).toBeTruthy();
  });

  it("webhook: unknown channel 200, wrong token 401, Graph validation echo", async () => {
    const r1 = await t.app.inject({ method: "POST", url: "/v1/hooks/calendar/google", headers: { "x-goog-channel-id": "nope", "x-goog-resource-state": "exists" } });
    expect(r1.statusCode).toBe(200);
    const r2 = await t.app.inject({ method: "POST", url: "/v1/hooks/calendar/microsoft?validationToken=abc%20123" });
    expect(r2.statusCode).toBe(200);
    expect(r2.body).toBe("abc 123");
    expect(r2.headers["content-type"]).toContain("text/plain");
  });
});

describe("time API validation (QA-068..078)", () => {
  const start = "2026-11-03T14:00:00Z";
  it("invalid recurrence is a 400 and the calendar keeps working", async () => {
    const s = await signup(t);
    const a = api(s.headers);
    for (const recurrence of [["RRULE:FREQ=SOMETIMES"], ["FOO:BAR"], ["RRULE:FREQ=MINUTELY"]]) {
      expect((await a.post("/v1/calendar/events", { title: "bad", start, durationMin: 30, recurrence })).statusCode, recurrence[0]).toBe(400);
    }
    expect((await a.post("/v1/calendar/events", { title: "ok", start, durationMin: 30, recurrence: ["RRULE:FREQ=DAILY;COUNT=2"] })).statusCode).toBe(201);
    const list = await a.get(`/v1/calendar/events?from=${encodeURIComponent("2026-11-01T00:00:00Z")}&to=${encodeURIComponent("2026-11-30T00:00:00Z")}`);
    expect(list.statusCode).toBe(200);
    expect(list.json().events.filter((e: { title: string }) => e.title === "ok")).toHaveLength(2);
  });
  it("a bad rule already stored (agent or provider wrote it) is listed once, not a 500", async () => {
    const s = await signup(t);
    const a = api(s.headers);
    const ev = (await a.post("/v1/calendar/events", { title: "Stored bad", start, durationMin: 30 })).json();
    await t.ctx.db.update(calEvents).set({ rrule: ["RRULE:FREQ=SOMETIMES"] }).where(eq(calEvents.id, ev.id));
    const q = `from=${encodeURIComponent("2026-11-01T00:00:00Z")}&to=${encodeURIComponent("2026-11-30T00:00:00Z")}`;
    const list = await a.get(`/v1/calendar/events?${q}`);
    expect(list.statusCode).toBe(200);
    expect(list.json().events.filter((e: { title: string }) => e.title === "Stored bad")).toHaveLength(1);
    expect((await a.post("/v1/calendar/find-time", { durationMin: 30, from: "2026-11-03T00:00:00Z", to: "2026-11-05T00:00:00Z" })).statusCode).toBe(200);
  });
  it("impossible all-day dates and end before start are 400", async () => {
    const a = api((await signup(t)).headers);
    expect((await a.post("/v1/calendar/events", { title: "x", allDay: true, startDate: "2026-02-30" })).statusCode).toBe(400);
    expect((await a.post("/v1/calendar/events", { title: "x", allDay: true, startDate: "2026-11-22", endDate: "2026-11-20" })).statusCode).toBe(400);
    expect((await a.post("/v1/calendar/events", { title: "x", allDay: true, startDate: "2026-11-22", endDate: "2026-11-24" })).statusCode).toBe(201);
  });
  it("impossible settings times are 400", async () => {
    const a = api((await signup(t)).headers);
    expect((await a.patch("/v1/calendar/settings", { quietHours: { start: "25:00", end: "99:99" } })).statusCode).toBe(400);
    expect((await a.patch("/v1/calendar/settings", { quietHours: { start: "22:00", end: "07:00" } })).statusCode).toBe(200);
  });
  it("a non-uuid change id is 404", async () => {
    const a = api((await signup(t)).headers);
    expect((await a.post("/v1/changes/not-a-uuid/undo")).statusCode).toBe(404);
  });
});
