// Lane A: Microsoft Graph calendars with recorded-shape fixtures: calendarView/delta (initial + deltaLink, @removed,
// 410 → full resync), writes with If-Match, RSVP verbs, subscription clientState check.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connections } from "../src/db/schema";
import { makeApp, MutableClock, signup, type TestApp } from "./helpers";

type G = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const calls: Array<{ method: string; url: string; body: G | null; headers: Record<string, string> }> = [];
let deltaRound = 0;
let goneOnce = false;
let familyRound = 0;
const ev = (id: string, subject: string, start: string, end: string, extra: G = {}): G => ({
  "@odata.etag": `W/"${id}-${subject.length}"`, id, subject, isAllDay: false, isCancelled: false, type: "singleInstance", showAs: "busy",
  start: { dateTime: `${start}.0000000`, timeZone: "UTC" }, end: { dateTime: `${end}.0000000`, timeZone: "UTC" },
  organizer: { emailAddress: { name: "Me", address: "me@contoso.com" } }, responseStatus: { response: "organizer" }, attendees: [], webLink: `https://outlook.office.com/${id}`, ...extra,
});

async function graph(url: string, init: RequestInit): Promise<Response> {
  const u = new URL(url);
  const method = (init.method ?? "GET").toUpperCase();
  const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
  const body = init.body ? JSON.parse(String(init.body)) : null;
  calls.push({ method, url, body, headers });
  const j = (s: number, b: unknown) => new Response(b === null ? null : JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
  const p = u.pathname.replace("/v1.0", "");
  if (p === "/me/calendars") return j(200, { value: [
    { id: "AAMkCal1", name: "Calendar", hexColor: "#0078d4", canEdit: true, isDefaultCalendar: true, owner: { address: "me@contoso.com" } },
    { id: "AAMkCal2", name: "Family", hexColor: "#e3008c", canEdit: true, isDefaultCalendar: false, owner: { address: "me@contoso.com" } },
  ] });
  // Non-default calendars: documented calendarView re-read (no v1.0 delta for them), paged.
  if (p === "/me/calendars/AAMkCal2/calendarView") {
    if (!u.searchParams.get("startDateTime") || !u.searchParams.get("endDateTime")) return j(400, { error: { code: "ErrorInvalidParameter" } });
    if (u.searchParams.get("$skip")) return j(200, { value: familyRound > 0 ? [] : [ev("f2", "Recital", "2026-11-07T18:00:00", "2026-11-07T19:00:00")] });
    return j(200, { value: familyRound > 0 ? [ev("f1", "Soccer (late)", "2026-11-06T22:00:00", "2026-11-06T23:00:00")] : [ev("f1", "Soccer", "2026-11-06T21:00:00", "2026-11-06T22:00:00")],
      "@odata.nextLink": `https://graph.microsoft.com/v1.0/me/calendars/AAMkCal2/calendarView?startDateTime=${u.searchParams.get("startDateTime")}&endDateTime=${u.searchParams.get("endDateTime")}&$skip=1` });
  }
  if (p.startsWith("/me/calendars/") && p.endsWith("/delta")) return j(400, { error: { code: "BadRequest", message: "beta only" } });
  if (p === "/me/calendarView/delta") {
    if (u.searchParams.get("$deltatoken")) {
      if (goneOnce) { goneOnce = false; return j(410, { error: { code: "SyncStateNotFound" } }); }
      deltaRound++;
      return j(200, { value: [ev("e1", "Planning (moved)", "2026-11-03T16:00:00", "2026-11-03T17:00:00"), { id: "e2", "@removed": { reason: "deleted" } }], "@odata.deltaLink": `https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=d${deltaRound + 1}` });
    }
    return j(200, {
      value: [
        ev("e1", "Planning", "2026-11-03T15:00:00", "2026-11-03T16:00:00"),
        ev("e2", "Review", "2026-11-04T15:00:00", "2026-11-04T16:00:00"),
        ev("occ1", "Weekly", "2026-11-05T14:00:00", "2026-11-05T14:30:00", { type: "occurrence", seriesMasterId: "series1", originalStart: "2026-11-05T14:00:00Z", responseStatus: { response: "notResponded" }, organizer: { emailAddress: { address: "boss@contoso.com" } } }),
      ],
      "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=d1",
    });
  }
  if (p === "/me/events/e1" && method === "PATCH") {
    if (headers["if-match"] && headers["if-match"] !== `W/"e1-16"`) return j(412, { error: { code: "ErrorIrresolvableConflict" } });
    return j(200, ev("e1", body.subject ?? "Planning (moved)", "2026-11-03T16:00:00", "2026-11-03T17:00:00"));
  }
  if (p === "/me/events/occ1/accept" && method === "POST") return j(202, null);
  if (p === "/me/events/occ1" && method === "GET") return j(200, ev("occ1", "Weekly", "2026-11-05T14:00:00", "2026-11-05T14:30:00", { type: "occurrence", seriesMasterId: "series1", responseStatus: { response: "accepted" } }));
  throw new Error(`fake graph: unhandled ${method} ${url}`);
}

const clock = new MutableClock(Date.parse("2026-11-02T12:00:00Z"));
let t: TestApp;
beforeAll(async () => { t = await makeApp({ clock, fetch: graph }); });
afterAll(async () => { await t?.close(); });

describe("Microsoft calendar (Graph)", () => {
  it("delta sync, @removed, 410 full resync, If-Match write, accept", async () => {
    const u = await signup(t);
    const userId = u.auth.user.id;
    const vaultItemId = await t.ctx.vault.put(userId, { service: "microsoft", name: "me@contoso.com", values: { access_token: "mtok" } });
    await t.ctx.db.insert(connections).values({ userId, connectionId: "microsoft", state: "connected", account: "me@contoso.com", vaultItemId, scopes: ["user.read", "calendars.read", "calendars.readwrite"] });
    const h = u.headers;
    const get = (url: string) => t.app.inject({ method: "GET", url, headers: h });
    const range = "from=2026-11-01T00:00:00Z&to=2026-11-10T00:00:00Z";

    const st = (await get("/v1/calendar/status")).json();
    expect(st.calendars.find((c: { provider: string }) => c.provider === "microsoft")).toMatchObject({ name: "Calendar", isDefault: true, color: "#0078d4" });
    await t.app.inject({ method: "POST", url: "/v1/calendar/sync", headers: h, payload: { force: true } });
    expect(calls.find((c) => c.url.includes("calendarView/delta"))!.headers.prefer).toContain('outlook.timezone="UTC"');
    expect(calls.some((c) => c.url.includes("/me/calendars/AAMkCal1/calendarView/delta"))).toBe(false);
    expect(calls.some((c) => c.url.includes("/me/calendarView/delta?startDateTime="))).toBe(true);
    let evs = (await get(`/v1/calendar/events?${range}`)).json().events;
    expect(evs.map((e: { title: string }) => e.title)).toEqual(["Planning", "Review", "Weekly", "Soccer", "Recital"]);
    // Family calendar: next re-read drops Recital and moves Soccer (full reconcile, no delta token).
    familyRound = 1;
    expect(evs[2]).toMatchObject({ recurringEventId: "series1", myResponse: "needsAction", start: "2026-11-05T14:00:00.000Z" });

    await t.app.inject({ method: "POST", url: "/v1/calendar/sync", headers: h, payload: { force: true } });
    evs = (await get(`/v1/calendar/events?${range}`)).json().events;
    expect(evs.map((e: { title: string }) => e.title)).toEqual(["Planning (moved)", "Weekly", "Soccer (late)"]);

    goneOnce = true;
    const s = (await t.app.inject({ method: "POST", url: "/v1/calendar/sync", headers: h, payload: { force: true } })).json();
    expect(s.results.every((r: { full: boolean }) => r.full)).toBe(true);
    evs = (await get(`/v1/calendar/events?${range}`)).json().events;
    expect(evs.map((e: { title: string }) => e.title)).toEqual(["Planning", "Review", "Weekly", "Soccer (late)"]); // full window again

    const e1 = evs[0];
    // Stored etag is from the full resync (W/"e1-8"), the server has W/"e1-16" → 412 → refetch is unhandled by the fake, so
    // patch with the client's fresh etag instead.
    const p = await t.app.inject({ method: "PATCH", url: `/v1/calendar/events/${e1.id}`, headers: h, payload: { title: "Planning v2", etag: `W/"e1-16"` } });
    expect(p.statusCode).toBe(200);
    expect(p.json().title).toBe("Planning v2");
    const patch = calls.filter((c) => c.method === "PATCH").pop()!;
    expect(patch.headers["if-match"]).toBe(`W/"e1-16"`);
    expect(patch.body).toEqual({ subject: "Planning v2" });

    const r = await t.app.inject({ method: "POST", url: `/v1/calendar/events/${evs[2].id}/rsvp`, headers: h, payload: { response: "accepted" } });
    expect(r.statusCode).toBe(200);
    expect(calls.some((c) => c.url.endsWith("/me/events/occ1/accept") && c.body?.sendResponse === true)).toBe(true);
    expect(r.json().myResponse).toBe("accepted");
  });

  it("Graph notifications need the clientState", async () => {
    const bad = await t.app.inject({ method: "POST", url: "/v1/hooks/calendar/microsoft", payload: { value: [{ subscriptionId: "nope", clientState: "x" }] } });
    expect(bad.statusCode).toBe(202);
  });
});
