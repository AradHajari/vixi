import { describe, expect, it } from "vitest";
import V from "../oauth-access.vectors.json" with { type: "json" };
import { accessForRequest, accessForScope, accessState, isLimited, normScope, requestScopes } from "./access.ts";
import { CONNECTIONS } from "./index.ts";

const def = (id: string) => CONNECTIONS.find((c) => c.id === id)!;

describe("oauth access vectors", () => {
  for (const v of V.norm) it(`norm ${v.in}`, () => expect(normScope(v.in)).toBe(v.out));
  for (const v of V.state) it(`state: ${v.name}`, () => {
    const s = accessState(def(v.conn), v.granted);
    expect(s.filter((a) => a.on).map((a) => a.id)).toEqual(v.on);
    expect(isLimited(s)).toBe(!!v.limited);
  });
  for (const v of V.request) it(`request: ${v.name}`, () => {
    expect(requestScopes(def(v.conn), { add: v.add, granted: v.granted, incremental: v.incremental })).toEqual(v.out);
  });
  for (const v of V.rules) it(`rule: ${v.name}`, () => {
    expect(accessForRequest(def(v.conn), v.method, v.host, v.path, { reactive: !!v.reactive })).toBe(v.out);
  });
  for (const v of V.scope) it(`scope: ${v.conn} ${v.scope}`, () => expect(accessForScope(def(v.conn), v.scope)).toBe(v.out));
});

describe("catalog", () => {
  // Scopes that let Vixi change things; each must sit only in a write capability (never requested at first connect).
  const WRITE_SCOPES = ["gmail.modify", "gmail.compose", "gmail.send", "calendar", "calendar.events", "mail.readwrite", "mail.send", "calendars.readwrite",
    "chat:write", "repo", "api", "files.content.write", "write", "data:read_write", "write:jira-work", "write:confluence-content", "file_comments:write",
    "submit", "privatemessages", "tweet.write", "data.records:write", "crm.objects.contacts.write", "boards:write", "accounting.invoices", "accounting.payments", "accounting.contacts"];
  const ROWS = ["google", "microsoft", "slack", "github", "dropbox", "linear", "todoist", "atlassian", "figma", "reddit", "x", "airtable", "miro", "monday", "xero"];
  // Kept on their full scopes until the provider apps are changed (docs/runbooks/oauth-apps.md "Least-privilege access"):
  // GitLab's registered app has only `api read_user`, so asking for read_api fails consent; HubSpot refuses an auth URL
  // without the app's configured required scopes. Each becomes a ROWS entry with one connections.json edit.
  const FULL_SCOPES_FOR_NOW = ["gitlab", "hubspot"];
  for (const id of FULL_SCOPES_FOR_NOW) it(`${id}: still asks for its registered scopes`, () => {
    expect(def(id).access ?? []).toEqual([]);
    expect(requestScopes(def(id), { incremental: false }).length).toBeGreaterThan(0);
  });
  // Salesforce has no read-only scope (`api` is the only data scope), so there is nothing narrower to ask for.
  const NO_READ_ONLY_SCOPE = ["salesforce"];
  it("every other connection with a write scope has read and write tiers", () => {
    for (const c of CONNECTIONS) {
      if (c.auth !== "oauth" || FULL_SCOPES_FOR_NOW.includes(c.id) || NO_READ_ONLY_SCOPE.includes(c.id) || c.access?.length) continue;
      expect((c.scopes ?? []).map(normScope).filter((s) => WRITE_SCOPES.includes(s)), c.id).toEqual([]);
    }
  });
  for (const id of ROWS) it(`${id}: first connect asks for no write scope`, () => {
    const first = requestScopes(def(id), { incremental: false }).map(normScope);
    expect(first.filter((s) => WRITE_SCOPES.includes(s))).toEqual([]);
    const writes = def(id).access!.filter((a) => a.write);
    expect(writes.length).toBeGreaterThan(0);
  });
  it("every rule regex compiles and capability ids are unique snake_case", () => {
    for (const c of CONNECTIONS) {
      const ids = (c.access ?? []).map((a) => a.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const a of c.access ?? []) {
        expect(a.id).toMatch(/^[a-z][a-z0-9_]*$/);
        for (const r of a.rules ?? []) expect(() => new RegExp(r.p)).not.toThrow();
      }
    }
  });
  it("telegram is a guided bot connection", () => expect(def("telegram").auth).toBe("telegram_bot"));
});
