// In-memory Google Calendar v3 for calendar tests: calendarList, events list (syncToken/410), get/insert/patch/delete
// with etags + If-Match (412), recurring instance ids `<id>_<YYYYMMDDTHHMMSSZ>`, move, freeBusy, watch.
type G = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export class FakeGoogleCalendar {
  ver = 1;
  events = new Map<string, G>(); // key `${cal}|${id}`
  calendars: G[] = [
    { id: "me@example.com", summary: "me@example.com", primary: true, accessRole: "owner", backgroundColor: "#9fe1e7", timeZone: "America/New_York", selected: true },
    { id: "team@group.calendar.google.com", summary: "Team", accessRole: "reader", backgroundColor: "#f83a22", timeZone: "America/New_York", selected: true },
  ];
  calls: Array<{ method: string; path: string; query: URLSearchParams; body: G | null; headers: Record<string, string> }> = [];
  /** Tokens older than this answer 410 Gone. */
  minValidToken = 0;
  busy: Record<string, Array<{ start: string; end: string }>> = {};
  down = false;
  private n = 0;

  put(cal: string, ev: G) {
    const e: G = { kind: "calendar#event", status: "confirmed", ...ev, etag: `"e${++this.ver}"`, v: this.ver, updated: new Date(1_790_000_000_000 + this.ver * 1000).toISOString() };
    this.events.set(`${cal}|${e.id}`, e);
    return e;
  }
  get(cal: string, id: string) { return this.events.get(`${cal}|${id}`); }
  /** Simulates a change made elsewhere (another device). */
  touch(cal: string, id: string, patch: G) { const e = this.get(cal, id)!; return this.put(cal, { ...e, ...patch }); }

  private master(cal: string, instanceId: string) {
    const m = /^(.+)_(\d{8})(T(\d{2})(\d{2})(\d{2})Z)?$/.exec(instanceId);
    if (!m) return null;
    const master = this.get(cal, m[1]!);
    if (!master?.recurrence) return null;
    const d = m[2]!;
    const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    const orig = m[3] ? `${date}T${m[4]}:${m[5]}:${m[6]}Z` : date;
    return { master, orig, allDay: !m[3] };
  }

  private instanceFor(cal: string, id: string): G | null {
    const hit = this.master(cal, id);
    if (!hit) return null;
    const { master, orig, allDay } = hit;
    if (allDay) return { id, recurringEventId: master.id, originalStartTime: { date: orig }, summary: master.summary, start: { date: orig }, end: { date: orig }, status: "confirmed", attendees: master.attendees };
    const dur = Date.parse(master.end.dateTime) - Date.parse(master.start.dateTime);
    return {
      id, recurringEventId: master.id, originalStartTime: { dateTime: orig, timeZone: master.start.timeZone }, summary: master.summary, description: master.description, location: master.location,
      start: { dateTime: orig, timeZone: master.start.timeZone }, end: { dateTime: new Date(Date.parse(orig) + dur).toISOString(), timeZone: master.start.timeZone }, status: "confirmed", attendees: master.attendees,
    };
  }

  private json(status: number, body: unknown) { return new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }
  private clean(e: G) { const { v: _v, ...rest } = e; return rest; }

  handle = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url);
    if (u.host !== "www.googleapis.com") throw new Error(`fake gcal: unexpected host ${url}`);
    if (this.down) throw new TypeError("fetch failed");
    const method = (init.method ?? "GET").toUpperCase();
    const path = u.pathname.replace(/^\/calendar\/v3/, "");
    const body = init.body ? JSON.parse(String(init.body)) as G : null;
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    this.calls.push({ method, path, query: u.searchParams, body, headers });

    if (path === "/users/me/calendarList") return this.json(200, { items: this.calendars });
    if (path === "/freeBusy") {
      const out: G = {};
      for (const it of body!.items as G[]) if (this.busy[it.id]) out[it.id] = { busy: this.busy[it.id] }; else out[it.id] = { errors: [{ reason: "notFound" }], busy: [] };
      return this.json(200, { calendars: Object.fromEntries(Object.entries(out).filter(([, v]) => !v.errors)) });
    }
    if (path === "/channels/stop") return this.json(204, null);
    if (path === "/calendars" && method === "POST") {
      const c = { id: `cal${++this.n}@group.calendar.google.com`, summary: body!.summary, description: body!.description, accessRole: "owner", timeZone: body!.timeZone ?? "UTC", selected: true };
      this.calendars.push(c);
      return this.json(200, c);
    }
    let cm = /^\/calendars\/([^/]+)$/.exec(path);
    if (cm && method === "DELETE") {
      const id = decodeURIComponent(cm[1]!);
      if (!this.calendars.some((c) => c.id === id)) return this.json(404, { error: { code: 404 } });
      this.calendars = this.calendars.filter((c) => c.id !== id);
      for (const k of [...this.events.keys()]) if (k.startsWith(`${id}|`)) this.events.delete(k);
      return this.json(204, null);
    }
    cm = null;
    let m = /^\/calendars\/([^/]+)\/events\/watch$/.exec(path);
    if (m) return this.json(200, { kind: "api#channel", id: body!.id, resourceId: `res-${++this.n}`, expiration: String(Date.parse("2026-11-09T12:00:00Z")) });
    m = /^\/calendars\/([^/]+)\/events$/.exec(path);
    if (m) {
      const cal = decodeURIComponent(m[1]!);
      if (method === "GET") {
        const token = u.searchParams.get("syncToken");
        if (token && Number(token.slice(1)) < this.minValidToken) return this.json(410, { error: { code: 410, message: "Sync token is no longer valid, a full sync is required." } });
        const since = token ? Number(token.slice(1)) : 0;
        const items = [...this.events.entries()].filter(([k, e]) => k.startsWith(`${cal}|`) && e.v > since && (token || e.status !== "cancelled")).map(([, e]) => this.clean(e));
        return this.json(200, { kind: "calendar#events", timeZone: "America/New_York", items, nextSyncToken: `t${this.ver}` });
      }
      if (method === "POST") {
        const id = `g${++this.n}`;
        const ev: G = { id, ...body, htmlLink: `https://calendar.google.com/event?eid=${id}`, iCalUID: `${id}@google.com`, organizer: { email: cal, self: true } };
        if (body!.conferenceData?.createRequest) { ev.hangoutLink = `https://meet.google.com/abc-${id}`; delete ev.conferenceData; }
        return this.json(200, this.clean(this.put(cal, ev)));
      }
    }
    m = /^\/calendars\/([^/]+)\/events\/([^/]+)(\/move)?$/.exec(path);
    if (m) {
      const cal = decodeURIComponent(m[1]!), id = decodeURIComponent(m[2]!);
      let cur = this.get(cal, id);
      if (!cur && method !== "GET") { const inst = this.instanceFor(cal, id); if (inst) cur = inst; }
      else if (!cur) { const inst = this.instanceFor(cal, id); if (inst) return this.json(200, inst); }
      if (!cur) return this.json(404, { error: { code: 404 } });
      const ifMatch = headers["if-match"];
      if (ifMatch && cur.etag && ifMatch !== cur.etag) return this.json(412, { error: { code: 412, message: "Precondition Failed" } });
      if (m[3]) {
        const dest = u.searchParams.get("destination")!;
        this.events.delete(`${cal}|${id}`);
        return this.json(200, this.clean(this.put(dest, cur)));
      }
      if (method === "GET") return this.json(200, this.clean(cur));
      if (method === "PATCH") return this.json(200, this.clean(this.put(cal, { ...cur, ...body })));
      if (method === "DELETE") { this.put(cal, { ...cur, status: "cancelled" }); return this.json(204, null); }
    }
    throw new Error(`fake gcal: unhandled ${method} ${path}`);
  };
}
