// Lane A2: CalDAV recurring edits ("this" → RECURRENCE-ID override, delete "this" → EXDATE, "following" → UNTIL split
// + new object) and RSVP (PARTSTAT on the user's ATTENDEE line). tsdav is mocked with an in-memory DAV collection.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addCaldavAccount, syncNow } from "../src/services/calendar";
import { applyToBlock, parseLine, splitIcs } from "../src/services/calendar/providers/caldav";
import { makeApp, MutableClock, signup, type TestApp } from "./helpers";

const dav = vi.hoisted(() => {
  const CAL = "https://caldav.icloud.com/123/calendars/home/";
  const objects = new Map<string, { etag: string; data: string }>();
  let ver = 0;
  const put = (url: string, data: string) => { const etag = `"v${++ver}"`; objects.set(url, { etag, data }); return etag; };
  const res = (status: number, etag?: string) => new Response(null, { status, headers: etag ? { etag } : {} });
  return {
    CAL, objects, put,
    mod: {
      createAccount: async () => ({}),
      fetchCalendars: async () => [{ url: CAL, displayName: "Home", ctag: `c${ver}`, components: ["VEVENT"] }],
      fetchCalendarObjects: async (o: { objectUrls?: string[] }) => [...objects.entries()]
        .filter(([u]) => !o.objectUrls || o.objectUrls.includes(u)).map(([url, v]) => ({ url, etag: v.etag, data: v.data })),
      createCalendarObject: async (o: { calendar: { url: string }; filename: string; iCalString: string }) => res(201, put(o.calendar.url + o.filename, o.iCalString)),
      updateCalendarObject: async (o: { calendarObject: { url: string; etag?: string; data: string } }) => {
        const cur = objects.get(o.calendarObject.url);
        if (!cur) return res(404);
        if (o.calendarObject.etag && o.calendarObject.etag !== cur.etag) return res(412);
        return res(204, put(o.calendarObject.url, o.calendarObject.data));
      },
      deleteCalendarObject: async (o: { calendarObject: { url: string } }) => { objects.delete(o.calendarObject.url); ver++; return res(204); },
    },
  };
});
vi.mock("tsdav", () => dav.mod);

const ME = "me@icloud.com";
const STANDUP = `${dav.CAL}standup.ics`;
const WEEKLY = `${dav.CAL}weekly.ics`;
const ics = (...l: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Apple Inc.//iCal//EN", ...l, "END:VCALENDAR"].join("\r\n") + "\r\n";

const clock = new MutableClock(Date.parse("2026-11-02T12:00:00Z"));
let t: TestApp;
beforeAll(async () => { t = await makeApp({ clock }); });
afterAll(async () => { await t?.close(); });

describe("CalDAV iCal editing", () => {
  it("parses quoted params and edits only the fields a write sets", () => {
    expect(parseLine(`ATTENDEE;CN="Doe, J";PARTSTAT=ACCEPTED:mailto:j@x.com`)).toEqual({ name: "ATTENDEE", params: { CN: "Doe, J", PARTSTAT: "ACCEPTED" }, value: "mailto:j@x.com" });
    const doc = splitIcs(ics("BEGIN:VEVENT", "UID:a", "DTSTART;TZID=Europe/Paris:20261110T090000", "DTEND;TZID=Europe/Paris:20261110T100000", "SUMMARY:Old", "X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC", "BEGIN:VALARM", "TRIGGER:-PT5M", "END:VALARM", "END:VEVENT"));
    const out = applyToBlock(doc.events[0]!, { title: "New", startAt: new Date("2026-11-10T09:00:00Z") }, new Date("2026-11-02T12:00:00Z"), "UTC");
    expect(out).toContain("SUMMARY:New");
    expect(out).toContain("DTSTART;TZID=Europe/Paris:20261110T100000"); // keeps the TZID form, 09:00Z = 10:00 Paris
    expect(out).toContain("DTEND;TZID=Europe/Paris:20261110T110000"); // duration kept
    expect(out).toContain("X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC");
    expect(out).toContain("TRIGGER:-PT5M");
    expect(out).toContain("SEQUENCE:1");
  });
});

describe("CalDAV recurring edits + RSVP", () => {
  let userId: string;
  let h: Record<string, string>;
  const range = "from=2026-11-01T00:00:00Z&to=2026-11-20T00:00:00Z";
  const list = async () => (await t.app.inject({ method: "GET", url: `/v1/calendar/events?${range}`, headers: h })).json().events as Array<{ id: string; title: string; start: string; myResponse: string | null; recurringEventId: string | null }>;

  beforeAll(async () => {
    dav.put(STANDUP, ics("BEGIN:VEVENT", "UID:standup-1", "DTSTAMP:20261101T000000Z", "DTSTART;TZID=America/New_York:20261102T090000", "DTEND;TZID=America/New_York:20261102T091500",
      "RRULE:FREQ=DAILY;COUNT=5", "SUMMARY:Standup", "X-VIXI-KEEP:yes", "END:VEVENT"));
    dav.put(WEEKLY, ics("BEGIN:VEVENT", "UID:weekly-1", "DTSTAMP:20261101T000000Z", "DTSTART;TZID=America/New_York:20261102T130000", "DTEND;TZID=America/New_York:20261102T133000",
      "RRULE:FREQ=WEEKLY;BYDAY=MO", "SUMMARY:Team sync", "ORGANIZER;CN=Boss:mailto:boss@example.com",
      "ATTENDEE;CN=Boss;PARTSTAT=ACCEPTED:mailto:boss@example.com", `ATTENDEE;CN="Me, Myself";PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${ME}`, "END:VEVENT"));
    const u = await signup(t);
    userId = u.auth.user.id;
    h = u.headers;
    await addCaldavAccount(t.ctx, userId, { username: ME, password: "app-pass" });
    const s = await syncNow(t.ctx, userId, { force: true });
    expect(s.results.every((r) => !r.error)).toBe(true);
  });

  it("syncs the series, marks my response", async () => {
    const evs = await list();
    expect(evs.filter((e) => e.title === "Standup")).toHaveLength(5);
    const team = evs.filter((e) => e.title === "Team sync");
    expect(team).toHaveLength(3);
    expect(team[0]!.myResponse).toBe("needsAction");
  });

  it("this: writes a RECURRENCE-ID override in the master's TZID form; delete this adds an EXDATE", async () => {
    let evs = (await list()).filter((e) => e.title === "Standup");
    const wed = evs[2]!;
    expect(wed.start).toBe("2026-11-04T14:00:00.000Z");
    const r = await t.app.inject({ method: "PATCH", url: `/v1/calendar/events/${wed.id}`, headers: h, payload: { title: "Standup (demo)", scope: "this" } });
    expect(r.statusCode).toBe(200);
    let data = dav.objects.get(STANDUP)!.data;
    expect(data).toContain("RECURRENCE-ID;TZID=America/New_York:20261104T090000");
    expect(data).toContain("SUMMARY:Standup (demo)");
    expect(data).toContain("X-VIXI-KEEP:yes");

    const thu = evs[3]!;
    const d = await t.app.inject({ method: "DELETE", url: `/v1/calendar/events/${thu.id}?scope=this`, headers: h });
    expect(d.statusCode).toBe(200);
    data = dav.objects.get(STANDUP)!.data;
    expect(data).toContain("EXDATE;TZID=America/New_York:20261105T090000");

    // A full resync from the server agrees with the mirror.
    await syncNow(t.ctx, userId, { force: true });
    evs = (await list()).filter((e) => e.title.startsWith("Standup"));
    expect(evs.map((e) => `${e.title}@${e.start.slice(5, 10)}`)).toEqual(["Standup@11-02", "Standup@11-03", "Standup (demo)@11-04", "Standup@11-06"]);
  });

  it("following: trims the master with UNTIL (dropping later overrides) and creates a new series object", async () => {
    const evs = (await list()).filter((e) => e.title === "Standup");
    const tue = evs.find((e) => e.start.startsWith("2026-11-03"))!;
    const before = dav.objects.size;
    const r = await t.app.inject({ method: "PATCH", url: `/v1/calendar/events/${tue.id}`, headers: h, payload: { title: "Standup v2", scope: "following" } });
    expect(r.statusCode).toBe(200);
    const data = dav.objects.get(STANDUP)!.data;
    expect(data).toMatch(/RRULE:FREQ=DAILY;UNTIL=20261103T135959Z/);
    expect(data).not.toContain("RECURRENCE-ID"); // the Nov 4 override is past the new end
    expect(dav.objects.size).toBe(before + 1);
    await syncNow(t.ctx, userId, { force: true });
    const all = (await list()).filter((e) => e.title.startsWith("Standup"));
    expect(all.map((e) => `${e.title}@${e.start.slice(5, 10)}`)).toEqual(["Standup@11-02", "Standup v2@11-03", "Standup v2@11-04", "Standup v2@11-06"]); // the Nov 5 EXDATE carries over
  });

  it("RSVP one occurrence (override with PARTSTAT) and the whole series", async () => {
    let team = (await list()).filter((e) => e.title === "Team sync");
    const r = await t.app.inject({ method: "POST", url: `/v1/calendar/events/${team[1]!.id}/rsvp`, headers: h, payload: { response: "tentative" } });
    expect(r.statusCode).toBe(200);
    expect(r.json().myResponse).toBe("tentative");
    let data = dav.objects.get(WEEKLY)!.data.replace(/\r\n /g, "");
    expect(data).toContain("RECURRENCE-ID;TZID=America/New_York:20261109T130000");
    expect(data).toContain(`ATTENDEE;CN="Me, Myself";PARTSTAT=TENTATIVE:mailto:${ME}`);

    const m = await t.app.inject({ method: "POST", url: `/v1/calendar/events/${team[0]!.recurringEventId}/rsvp`, headers: h, payload: { response: "accepted" } });
    expect(m.statusCode).toBe(200);
    data = dav.objects.get(WEEKLY)!.data.replace(/\r\n /g, "");
    expect(data.match(/PARTSTAT=ACCEPTED:mailto:me@icloud.com/g)).toHaveLength(1); // master only; the override keeps tentative
    expect(data).toContain("ATTENDEE;CN=Boss;PARTSTAT=ACCEPTED:mailto:boss@example.com");
    await syncNow(t.ctx, userId, { force: true });
    team = (await list()).filter((e) => e.title === "Team sync");
    expect(team.map((e) => e.myResponse)).toEqual(["accepted", "tentative", "accepted"]);
  });
});
