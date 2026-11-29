// E1.2 Confluence + Jira connectors against recorded Atlassian Cloud API fixtures (no database).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MemoryBlobStore } from "../src/services/knowledge/blobs";
import { confluenceConnector } from "../src/services/knowledge/connectors/confluence";
import { adfToText, jiraConnector, jiraIssueGone } from "../src/services/knowledge/connectors/jira";
import type { ConnectorEnv } from "../src/services/knowledge/connectors/types";

const fixture = (name: string) => JSON.parse(readFileSync(path.join(__dirname, "fixtures/knowledge", name), "utf8"));
const j = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const CLOUD = "c1d2e3f4-0000-4000-8000-000000000001";

function env(fetchImpl: typeof fetch, config: Record<string, unknown>): ConnectorEnv & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    fetch: (async (u: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(u)}`);
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer tok");
      return fetchImpl(u, init);
    }) as typeof fetch,
    token: async () => "tok", config, source: { id: "s", orgId: "o", spaceId: "sp" }, orgDomains: ["acme.test"], blobs: new MemoryBlobStore(),
    spaceAudience: async () => ({ publicInOrg: false, users: [], groups: [] }), now: () => Date.parse("2026-10-17T00:00:00Z"),
  };
}

function confluenceFetch() {
  const fx = fixture("confluence.json");
  return (async (input: RequestInfo | URL) => {
    const u = new URL(String(input));
    if (u.pathname === "/oauth/token/accessible-resources") return j(fx["accessible-resources"]);
    const p = u.pathname.replace(`/ex/confluence/${CLOUD}/wiki`, "");
    if (p === "/api/v2/spaces") { expect(u.searchParams.get("keys")).toBe("ENG,HR"); return j(fx.spaces); }
    let m = /^\/api\/v2\/spaces\/(\d+)\/pages$/.exec(p);
    if (m) {
      expect(u.searchParams.get("body-format")).toBe("storage");
      expect(u.searchParams.getAll("status")).toEqual(["current", "archived", "trashed"]);
      return j(fx.pages[m[1]!][u.searchParams.get("cursor") === "p2" ? 1 : 0]);
    }
    if ((m = /^\/api\/v2\/spaces\/(\d+)\/permissions$/.exec(p))) return j(fx.permissions[m[1]!]);
    if ((m = /^\/api\/v2\/pages\/(\d+)\/ancestors$/.exec(p))) return j(fx.ancestors[m[1]!] ?? { results: [] });
    if ((m = /^\/rest\/api\/content\/(\d+)\/restriction\/byOperation\/read$/.exec(p))) return j(fx.restrictions[m[1]!] ?? { operation: "read", restrictions: { user: { results: [] }, group: { results: [] } } });
    if (p === "/rest/api/group/by-id") return j(fx.groups[u.searchParams.get("id")!]);
    if (p === "/rest/api/user/bulk") return j({ results: fx.users.filter((x: { accountId: string }) => u.searchParams.getAll("accountId").includes(x.accountId)) });
    return j({ message: "not found" }, 404);
  }) as typeof fetch;
}

describe("confluence connector", () => {
  const config = { spaceKeys: ["ENG", "HR", "bad key!"], memberEmails: { "acc-ben": "ben@acme.test" } };

  it("resolves the site, pages through spaces, maps trashed pages to deletes, converts storage HTML", async () => {
    const e = env(confluenceFetch(), config);
    const c = confluenceConnector(e);
    const page = await c.listChanges(null);
    const byId = Object.fromEntries(page.items.map((i) => [i.externalId, i]));
    expect(Object.keys(byId).sort()).toEqual(["page:1001", "page:1002", "page:1003", "page:2001", "page:2002"]);
    expect(byId["page:1001"]).toMatchObject({ title: "Runbook", deleted: false, ownerEmail: "ana@acme.test", url: "https://acme.atlassian.net/wiki/spaces/ENG/pages/1001/Runbook" });
    expect(byId["page:1002"]!.deleted).toBe(true);
    expect(byId["page:1003"]!.ownerEmail).toBe("ben@acme.test");
    expect(page.cursor).toEqual({ spaces: { ENG: { since: "2026-10-12T09:00:00.000Z" }, HR: { since: "2026-10-09T09:00:00.000Z" } } });
    expect(e.calls.filter((x) => x.includes("accessible-resources"))).toHaveLength(1);
    const { text } = await c.fetch(byId["page:1001"]!);
    expect(text).toContain("# Runbook");
    expect(text).toContain("## Paging");
    expect(text).toContain("Page the primary first, then the secondary after 10 minutes.");
    expect(text).toContain("- Sev 1");
    expect(await c.recheck(byId["page:1001"]!, "ana@acme.test", [])).toBeNull();
    expect(await c.watch!({ url: "https://x", secret: "s" })).toBeNull();
  });

  it("is incremental: stops at pages older than the cursor", async () => {
    const e = env(confluenceFetch(), config);
    const c = confluenceConnector(e);
    const next = await c.listChanges({ spaces: { ENG: { since: "2026-10-11T00:00:00.000Z" }, HR: { since: "2026-10-09T09:00:00.000Z" } } });
    expect(next.items.map((i) => i.externalId).sort()).toEqual(["page:1001", "page:1002"]);
    // ENG's first page is all newer, so the second page is read until the first older page.
    expect(e.calls.filter((x) => x.includes("cursor=p2"))).toHaveLength(1);
    expect(next.cursor).toEqual({ spaces: { ENG: { since: "2026-10-12T09:00:00.000Z" }, HR: { since: "2026-10-09T09:00:00.000Z" } } });
  });

  it("ACL: space permissions when unrestricted; restrictions (own and inherited) win and are never org-visible", async () => {
    const c = confluenceConnector(env(confluenceFetch(), config));
    const items = Object.fromEntries((await c.listChanges(null)).items.map((i) => [i.externalId, i]));
    // ENG grants confluence-users (all licensed users) → org-visible.
    expect(await c.acl(items["page:1001"]!)).toEqual({ publicInOrg: true, users: ["ana@acme.test"], groups: [] });
    // Same open space, but the page is restricted to Ben + Leads.
    expect(await c.acl(items["page:1003"]!)).toEqual({ publicInOrg: false, users: ["ben@acme.test"], groups: ["leads"] });
    // HR: the HR group + Ben (create-page permission for everyone doesn't grant read).
    expect(await c.acl(items["page:2001"]!)).toEqual({ publicInOrg: false, users: ["ben@acme.test"], groups: ["hr-team"] });
    // Own restriction {Ben, Ana} under an ancestor restricted to Ben: only Ben.
    expect(await c.acl(items["page:2002"]!)).toEqual({ publicInOrg: false, users: ["ben@acme.test"], groups: [] });
  });
});

function jiraFetch(seen: Array<{ url: string; body: Record<string, unknown> | null }>) {
  const fx = fixture("jira.json");
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    seen.push({ url: String(input), body });
    const p = u.pathname.replace(`/ex/jira/${CLOUD}/rest/api/3`, "");
    if (p === "/search/jql") { expect(init?.method).toBe("POST"); return j(fx.search[body.nextPageToken === "t2" ? 1 : 0]); }
    let m = /^\/project\/([A-Z]+)\/role$/.exec(p);
    if (m) return j(fx.roles[m[1]!]);
    if ((m = /^\/project\/([A-Z]+)\/role\/(\d+)$/.exec(p))) return j(fx.role[m[2]!]);
    if (p === "/user") return j(fx.users[u.searchParams.get("accountId")!]);
    if (p === "/webhook") return j(fx.webhook);
    if ((m = /^\/issue\/([A-Z]+-\d+)$/.exec(p))) return m[1] === "ENG-1" ? j({ key: "ENG-1", fields: {} }) : j({ errorMessages: ["Issue does not exist"] }, 404);
    return j({ errorMessages: ["not found"] }, 404);
  }) as typeof fetch;
}

describe("jira connector", () => {
  const config = { projectKeys: ["ENG", "nope"], cloudId: CLOUD };

  it("ADF → text: headings, mentions, breaks, nested lists, code", () => {
    const fx = fixture("jira.json");
    expect(adfToText(fx.search[0].issues[0].fields.description)).toBe(
      "## Why\n\nFreeze starts Friday, ask @Ben Ode\nfor exceptions.\n\n- Hotfixes allowed\n  - with a second reviewer\n- No migrations\n\n```\nmake freeze\n```");
    expect(adfToText(null)).toBe("");
  });

  it("searches with JQL across pages, builds text with comments, keeps an incremental cursor", async () => {
    const seen: Array<{ url: string; body: Record<string, unknown> | null }> = [];
    const e = env(jiraFetch(seen), config);
    const c = jiraConnector(e);
    const page = await c.listChanges(null);
    expect(page.items.map((i) => i.externalId)).toEqual(["issue:ENG-1", "issue:ENG-2"]);
    expect(page.items[0]).toMatchObject({ title: "ENG-1: Deploy freeze", ownerEmail: "ana@acme.test", url: seen[0]!.url.replace(/search\/jql$/, "issue/10001").replace(`ex/jira/${CLOUD}`, "ex/jira/j1") });
    expect(seen[0]!.body).toMatchObject({ jql: 'project in ("ENG") ORDER BY updated ASC', maxResults: 100 });
    expect(seen[1]!.body).toMatchObject({ nextPageToken: "t2" });
    expect(e.calls.some((x) => x.includes("accessible-resources"))).toBe(false);
    expect(page.cursor).toEqual({ since: "2026-10-13T09:00:00.000Z" });
    const { text } = await c.fetch(page.items[0]!);
    expect(text).toContain("# ENG-1: Deploy freeze");
    expect(text).toContain("Status: In Progress");
    expect(text).toContain("- Hotfixes allowed");
    expect(text).toContain("Ben Ode (2026-10-12): Ack, freeze noted.");
    seen.length = 0;
    await c.listChanges(page.cursor);
    expect(seen[0]!.body!.jql).toBe('project in ("ENG") AND updated >= "2026/10/13 08:59" ORDER BY updated ASC');
    const noComments = jiraConnector(env(jiraFetch([]), { ...config, comments: false }));
    expect((await noComments.fetch(page.items[0]!)).text).not.toContain("Ack, freeze noted");
  });

  it("ACL: project role members; org-wide group makes it org-visible; issue security narrows (fail closed)", async () => {
    const c = jiraConnector(env(jiraFetch([]), config));
    const [open, secured] = (await c.listChanges(null)).items;
    expect(await c.acl(open!)).toEqual({ publicInOrg: true, users: ["adm@acme.test"], groups: ["eng-team"] });
    // Reporter + assignee (hidden email, dropped) + Administrators; never org-visible.
    expect(await c.acl(secured!)).toEqual({ publicInOrg: false, users: ["adm@acme.test", "ana@acme.test"], groups: [] });
    expect(await c.recheck(open!, "ana@acme.test", [])).toBeNull();
  });

  it("registers a dynamic webhook for the projects, and detects deleted issues", async () => {
    const seen: Array<{ url: string; body: Record<string, unknown> | null }> = [];
    const e = env(jiraFetch(seen), config);
    const w = await jiraConnector(e).watch!({ url: "https://api.test/v1/hooks/knowledge/jira/s", secret: "x" });
    expect(w).toEqual({ webhookIds: [77], expiresAt: "2026-11-16T00:00:00.000Z" });
    expect(seen[0]).toEqual({ url: `https://api.atlassian.com/ex/jira/${CLOUD}/rest/api/3/webhook`, body: {
      url: "https://api.test/v1/hooks/knowledge/jira/s",
      webhooks: [{ events: ["jira:issue_created", "jira:issue_updated", "jira:issue_deleted", "comment_created", "comment_updated"], jqlFilter: 'project in ("ENG")' }],
    } });
    expect(await jiraIssueGone(e, "ENG-1")).toBe(false);
    expect(await jiraIssueGone(e, "ENG-9")).toBe(true);
  });
});
