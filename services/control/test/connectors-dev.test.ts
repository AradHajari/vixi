// E1.2 connectors against recorded API fixtures: GitHub (REST), Linear (GraphQL) and the public web (robots.txt,
// sitemaps, conditional GETs). No database needed.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MemoryBlobStore } from "../src/services/knowledge/blobs";
import { githubConnector, globToRegex } from "../src/services/knowledge/connectors/github";
import { linearConnector } from "../src/services/knowledge/connectors/linear";
import type { ConnectorEnv, SourceItem } from "../src/services/knowledge/connectors/types";
import { parseRobots, robotsAllows, botUa, webConnector } from "../src/services/knowledge/connectors/web";

const fixture = (name: string) => JSON.parse(readFileSync(path.join(__dirname, "fixtures/knowledge", name), "utf8"));
const j = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const notFound = () => j({ message: "Not Found" }, 404);

type Call = { method: string; url: string; headers: Record<string, string>; body?: string };
function env(fetchImpl: typeof fetch, config: Record<string, unknown>, extra: Partial<ConnectorEnv> = {}): ConnectorEnv & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: (async (u: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url: String(u), headers: (init?.headers as Record<string, string>) ?? {}, body: init?.body as string | undefined });
      return fetchImpl(u, init);
    }) as typeof fetch,
    token: async () => "tok", config, source: { id: "s", orgId: "o", spaceId: "sp" }, orgDomains: ["acme.test"], blobs: new MemoryBlobStore(),
    spaceAudience: async () => ({ publicInOrg: true, users: [], groups: [] }), now: () => Date.parse("2026-10-17T00:00:00Z"), ...extra,
  };
}
const byId = (items: SourceItem[]) => Object.fromEntries(items.map((i) => [i.externalId, i]));

// ---- GitHub
function githubFetch(state: { tree: number; hooks?: Array<{ id: number; config: { url: string } }> }) {
  const fx = fixture("github.json");
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const method = init?.method ?? "GET";
    expect((init?.headers as Record<string, string>).authorization).toBe("Bearer tok");
    const p = decodeURIComponent(u.pathname);
    if (u.hostname === "raw.githubusercontent.com") {
      const m = /^\/wiki\/(.+)\.md$/.exec(p);
      return m && fx.wiki[m[1]!] ? new Response(fx.wiki[m[1]!]) : new Response("404", { status: 404 });
    }
    let m: RegExpExecArray | null;
    if ((m = /^\/orgs\/([^/]+)\/repos$/.exec(p))) return j((fx.orgRepos[m[1]!] as string[]).map((r) => fx.repos[r]));
    if ((m = /^\/orgs\/([^/]+)\/members$/.exec(p))) return fx.members[m[1]!] ? j(fx.members[m[1]!]) : notFound();
    if ((m = /^\/users\/([^/]+)$/.exec(p))) return fx.users[m[1]!.toLowerCase()] ? j(fx.users[m[1]!.toLowerCase()]) : notFound();
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/git\/trees\/([^/]+)$/.exec(p))) {
      expect(u.searchParams.get("recursive")).toBe("1");
      const t = fx.trees[`${m[1]}@${m[1] === "acme/handbook" ? state.tree : 1}`];
      return t ? j(t) : notFound();
    }
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(p))) {
      expect((init?.headers as Record<string, string>).accept).toBe("application/vnd.github.raw");
      const body = fx.raw[`${m[1]}/${m[2]}@${u.searchParams.get("ref")}`];
      return body !== undefined ? new Response(body) : notFound();
    }
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/issues$/.exec(p))) {
      const since = u.searchParams.get("since");
      return j(((fx.issues[m[1]!] ?? []) as Array<{ updated_at: string }>).filter((i) => !since || i.updated_at > since));
    }
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/.exec(p))) return j(fx.comments[`${m[1]}/${m[2]}`] ?? []);
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(p))) return j((fx.issues[m[1]!] as Array<{ number: number }>).find((i) => String(i.number) === m![2]));
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/collaborators$/.exec(p))) { expect(u.searchParams.get("affiliation")).toBe("all"); return j(fx.collaborators[m[1]!] ?? []); }
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/teams$/.exec(p))) return j(fx.teams[m[1]!] ?? []);
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/hooks$/.exec(p))) {
      if (method === "GET") return j(state.hooks ?? []);
      if (m[1] === "acme/infra" && state.hooks) return j({ message: "Validation Failed", errors: [{ message: "Hook already exists on this repository" }] }, 422);
      return j({ id: 101, ...JSON.parse(String(init!.body)) }, 201);
    }
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/hooks\/(\d+)$/.exec(p))) return j({ id: Number(m[2]) });
    if ((m = /^\/repos\/([^/]+\/[^/]+)$/.exec(p))) return fx.repos[m[1]!] ? j(fx.repos[m[1]!]) : notFound();
    return notFound();
  }) as typeof fetch;
}

describe("github connector", () => {
  it("globs: ** spans folders, * stays in one segment", () => {
    expect(globToRegex("docs/**/*.md").test("docs/a/b/c.md")).toBe(true);
    expect(globToRegex("docs/**/*.md").test("docs/c.md")).toBe(true);
    expect(globToRegex("docs/**/*.md").test("src/docs/c.md")).toBe(false);
    expect(globToRegex("README*").test("readme.rst")).toBe(true);
    expect(globToRegex("*.md").test("a/b.md")).toBe(false);
  });

  it("lists README + docs markdown, wiki pages, issues and PRs; incremental by tree sha and since; deletes removed files", async () => {
    const state = { tree: 1 };
    const c = githubConnector(env(githubFetch(state), { repos: ["acme/handbook", "acme/infra", "acme/missing"], wiki: true, issues: true, pulls: true }));
    const page = await c.listChanges(null);
    const items = byId(page.items);
    expect(Object.keys(items).sort()).toEqual([
      "repo:acme/handbook:file:README.md", "repo:acme/handbook:file:docs/guide/setup.md",
      "repo:acme/handbook:wiki:Home", "repo:acme/handbook:wiki:Onboarding",
      "repo:acme/infra:file:README.md", "repo:acme/infra:file:docs/runbook.md",
      "repo:acme/infra:issue:7", "repo:acme/infra:pull:8",
    ]);
    expect(items["repo:acme/infra:issue:7"]).toMatchObject({ title: "acme/infra#7: Pager is noisy", url: "https://github.com/acme/infra/issues/7" });
    expect(page.cursor).toMatchObject({ repos: { "acme/handbook": { sha: "t1" }, "acme/infra": { sha: "i1", since: "2026-10-11T10:00:00Z", issues: [7], pulls: [8] } } });
    expect((await c.fetch(items["repo:acme/infra:file:docs/runbook.md"]!)).text).toBe("# Runbook\n\nRotate keys monthly.");
    const issue = (await c.fetch({ externalId: "repo:acme/infra:issue:7", title: "x" })).text;
    expect(issue).toContain("# Pager is noisy");
    expect(issue).toContain("Too many alerts.");
    expect(issue).toContain("@ben: Muted the disk alert.");
    expect((await c.fetch(items["repo:acme/handbook:wiki:Onboarding"]!)).text).toContain("Day one: laptop.");

    // Next sync: README unchanged (same blob), setup.md gone, faq.md new; no new issues; wiki unchanged.
    state.tree = 2;
    const c2 = githubConnector(env(githubFetch(state), { repos: ["acme/handbook", "acme/infra"], wiki: true, issues: true, pulls: true }));
    const next = await c2.listChanges(page.cursor);
    expect(next.items.map((i) => [i.externalId, !!i.deleted]).sort()).toEqual([
      ["repo:acme/handbook:file:docs/faq.md", false], ["repo:acme/handbook:file:docs/guide/setup.md", true],
    ]);
    // A repo leaving the scope drops everything listed from it.
    const c3 = githubConnector(env(githubFetch(state), { repos: ["acme/handbook"], wiki: true }));
    const gone = (await c3.listChanges(next.cursor)).items.filter((i) => i.deleted).map((i) => i.externalId).sort();
    expect(gone).toEqual(["repo:acme/infra:file:README.md", "repo:acme/infra:file:docs/runbook.md", "repo:acme/infra:issue:7", "repo:acme/infra:pull:8"]);
  });

  it("ACL: public repos are org-visible; private repos map org-member collaborators and teams, never outside collaborators", async () => {
    const e = env(githubFetch({ tree: 1 }), { org: "acme", memberEmails: { Ben: "ben@acme.test" } });
    const c = githubConnector(e);
    expect(await c.acl({ externalId: "repo:acme/handbook:file:README.md", title: "x" })).toEqual({ publicInOrg: true, users: [], groups: [] });
    expect(await c.acl({ externalId: "repo:acme/infra:issue:7", title: "x" })).toEqual({
      publicInOrg: false, users: ["ana@acme.test", "ben@acme.test"], groups: ["github:acme/platform", "platform"],
    });
    expect(e.calls.some((x) => x.url.endsWith("/users/outsider"))).toBe(false);
    expect(await c.recheck({ externalId: "repo:acme/handbook:file:README.md", title: "x" }, "a@acme.test", [])).toBe(true);
    expect(await c.recheck({ externalId: "repo:acme/infra:file:README.md", title: "x" }, "a@acme.test", [])).toBeNull();
    expect(await c.recheck({ externalId: "repo:acme/missing:file:README.md", title: "x" }, "a@acme.test", [])).toBe(false);
    expect((await c.bulkAcl!()).map((b) => b.prefix)).toEqual(["repo:acme/handbook:", "repo:acme/infra:"]);
  });

  it("watch() creates a signed push/issues hook per repo and updates an existing one", async () => {
    const state = { tree: 1, hooks: [{ id: 55, config: { url: "https://api.test/v1/hooks/knowledge/github/s" } }] };
    const e = env(githubFetch(state), { repos: ["acme/handbook", "acme/infra"] });
    const r = await githubConnector(e).watch!({ url: "https://api.test/v1/hooks/knowledge/github/s", secret: "shh" });
    expect(r).toEqual({ hooks: { "acme/handbook": 101, "acme/infra": 55 } });
    const post = e.calls.find((x) => x.method === "POST" && x.url.endsWith("/repos/acme/handbook/hooks"))!;
    expect(JSON.parse(post.body!)).toMatchObject({ name: "web", active: true, config: { url: "https://api.test/v1/hooks/knowledge/github/s", content_type: "json", secret: "shh" } });
    expect(JSON.parse(post.body!).events).toEqual(expect.arrayContaining(["push", "issues", "pull_request", "gollum", "member"]));
    expect(e.calls.some((x) => x.method === "PATCH" && x.url.endsWith("/repos/acme/infra/hooks/55"))).toBe(true);
  });
});

// ---- Linear
function linearFetch(seen: Array<{ query: string; variables: Record<string, unknown> }>) {
  const fx = fixture("linear.json");
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(String(input)).toBe("https://api.linear.app/graphql");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).authorization).toBe("Bearer tok");
    const { query, variables } = JSON.parse(String(init!.body)) as { query: string; variables: Record<string, any> };
    seen.push({ query, variables });
    if (/^query \{ teams/.test(query)) return j({ data: { teams: fx.teams } });
    if (query.startsWith("query Issues")) {
      if (variables.filter.updatedAt) return j({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false } } } });
      return j({ data: { issues: fx.issues[variables.after === "c1" ? 1 : 0] } });
    }
    if (query.startsWith("query Docs")) return j({ data: { documents: variables.filter.updatedAt ? { nodes: [], pageInfo: { hasNextPage: false } } : fx.documents } });
    if (query.startsWith("query Members")) return j({ data: { team: { members: { nodes: fx.members[variables.id] ?? [] } } } });
    if (query.startsWith("query I(")) return j({ data: { issue: fx.issue[variables.id] ?? null } });
    if (query.startsWith("query D(")) return j({ data: { document: fx.document[variables.id] ?? null } });
    if (query.startsWith("query T(") && query.includes("issue(")) return j({ data: { issue: fx.issue[variables.id] ?? null } });
    if (query.startsWith("query T(")) return j({ data: { document: fx.document[variables.id] ?? null } });
    if (query.startsWith("mutation W")) return j({ data: { webhookCreate: { success: true, webhook: { id: `wh-${variables.input.teamId}` } } } });
    return j({ errors: [{ message: "unknown query" }] });
  }) as typeof fetch;
}

describe("linear connector", () => {
  it("lists issues (paged) and project documents for the chosen teams; archived come back deleted; incremental", async () => {
    const seen: Array<{ query: string; variables: Record<string, unknown> }> = [];
    const c = linearConnector(env(linearFetch(seen), { teamIds: ["ENG", "t-ops"] }));
    const page = await c.listChanges(null);
    const items = byId(page.items);
    expect(Object.keys(items).sort()).toEqual(["doc:doc-1", "issue:iss-1", "issue:iss-2"]);
    expect(items["issue:iss-1"]).toMatchObject({ title: "ENG-1: Flaky deploys", deleted: false, ownerEmail: "ana@acme.test", authorEmails: ["ben@acme.test"] });
    expect(items["issue:iss-2"]!.deleted).toBe(true);
    expect(seen.find((s) => s.query.startsWith("query Issues"))!.variables.filter).toEqual({ team: { id: { in: ["t-eng", "t-ops"] } } });
    expect(seen.find((s) => s.query.startsWith("query Docs"))!.variables.filter).toEqual({ project: { accessibleTeams: { some: { id: { in: ["t-eng", "t-ops"] } } } } });
    expect(page.cursor).toEqual({ issues: "2026-10-13T09:00:00.000Z", docs: "2026-10-14T09:00:00.000Z" });
    const text = (await c.fetch(items["issue:iss-1"]!)).text;
    expect(text).toContain("# ENG-1: Flaky deploys");
    expect(text).toContain("State: In Progress · Assignee: Ben Ode");
    expect(text).toContain("Ana Lima: Seen again today.");
    expect((await c.fetch(items["doc:doc-1"]!)).text).toBe("# Q4 roadmap\n\n## Goals\n\nShip SSO.");
    const next = await c.listChanges(page.cursor);
    expect(next.items).toEqual([]);
    expect(seen.filter((s) => s.query.startsWith("query Issues")).at(-1)!.variables.filter).toMatchObject({ updatedAt: { gt: "2026-10-13T09:00:00.000Z" } });
  });

  it("ACL = active members of the item's teams (documents: union of the project's teams), also without listing meta", async () => {
    const c = linearConnector(env(linearFetch([]), { teamIds: ["ENG"] }));
    const items = byId((await c.listChanges(null)).items);
    expect(await c.acl(items["issue:iss-1"]!)).toEqual({ publicInOrg: false, users: ["ana@acme.test"], groups: [] });
    expect(await c.acl(items["doc:doc-1"]!)).toEqual({ publicInOrg: false, users: ["ana@acme.test", "mia@acme.test"], groups: [] });
    // After a restart (itemFromDoc carries no meta) the teams are looked up again.
    expect(await c.acl({ externalId: "doc:doc-1", title: "x" })).toEqual({ publicInOrg: false, users: ["ana@acme.test", "mia@acme.test"], groups: [] });
    expect(await c.acl({ externalId: "issue:iss-1", title: "x" })).toEqual({ publicInOrg: false, users: ["ana@acme.test"], groups: [] });
    expect(await c.recheck(items["issue:iss-1"]!, "ana@acme.test", [])).toBeNull();
  });

  it("watch() creates one signed webhook per team", async () => {
    const seen: Array<{ query: string; variables: Record<string, any> }> = [];
    const r = await linearConnector(env(linearFetch(seen), { teamIds: ["ENG", "OPS"] })).watch!({ url: "https://api.test/v1/hooks/knowledge/linear/s", secret: "shh" });
    expect(r).toEqual({ webhooks: { "t-eng": "wh-t-eng", "t-ops": "wh-t-ops" } });
    expect(seen.filter((s) => s.query.startsWith("mutation W"))[0]!.variables.input).toEqual({
      url: "https://api.test/v1/hooks/knowledge/linear/s", teamId: "t-eng", resourceTypes: ["Issue", "Comment", "Document", "Project"], secret: "shh", label: "Vixi AI",
    });
  });
});

// ---- Web
function webFetch(state: { round: number }) {
  const fx = fixture("web.json");
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const h = (init?.headers as Record<string, string>) ?? {};
    expect(h["user-agent"]).toBe(botUa());
    expect(h.authorization).toBeUndefined();
    const u = new URL(String(input));
    if (u.pathname === "/robots.txt") return fx.robots[u.host] ? new Response(fx.robots[u.host]) : new Response("nope", { status: 404 });
    if (fx.sitemaps[String(input)]) return new Response(fx.sitemaps[String(input)], { headers: { "content-type": "application/xml" } });
    const key = String(input).replace(/\/$/, u.pathname === "/" ? "/" : "");
    const page = fx.pages[key];
    if (!page) return new Response("missing", { status: 404 });
    if (state.round > 1 && key.endsWith("/gone")) return new Response("gone", { status: 410 });
    if (page.etag && h["if-none-match"] === page.etag) return new Response(null, { status: 304 });
    return new Response(page.body, { headers: { "content-type": "text/html; charset=utf-8", ...(page.etag ? { etag: page.etag } : {}) } });
  }) as typeof fetch;
}

describe("web connector", () => {
  it("robots.txt: the VixiBot group wins over *, longest match, Allow wins ties, crawl-delay", () => {
    const r = parseRobots(fixture("web.json").robots["www.acme.test"]);
    expect(r.delayMs).toBe(2000);
    expect(robotsAllows(r, "/")).toBe(true);
    expect(robotsAllows(r, "/private/team")).toBe(false);
    expect(robotsAllows(r, "/private/press")).toBe(true);
    expect(robotsAllows(parseRobots("User-agent: *\nDisallow: /"), "/x")).toBe(false);
    expect(robotsAllows(parseRobots("User-agent: *\nDisallow: /*.pdf$"), "/a/b.pdf")).toBe(false);
    expect(robotsAllows(parseRobots("User-agent: *\nDisallow:"), "/x")).toBe(true);
  });

  it("crawls the sitemap politely: robots honoured, off-domain skipped, crawl-delay slept, org-visible; incremental with 304s and deletes", async () => {
    const state = { round: 1 };
    const sleeps: number[] = [];
    const e = env(webFetch(state), { sitemapUrl: "https://www.acme.test/sitemap.xml", urls: ["https://docs.acme.test/start", "https://evil.test/"] },
      { token: async () => { throw new Error("web must not ask for a token"); } });
    const c = webConnector(e, { sleep: async (ms) => { sleeps.push(ms); } });
    const page = await c.listChanges(null);
    const items = byId(page.items);
    expect(Object.keys(items).sort()).toEqual(["https://docs.acme.test/start", "https://www.acme.test/", "https://www.acme.test/about", "https://www.acme.test/gone", "https://www.acme.test/private/press"]);
    expect(items["https://www.acme.test/"]).toMatchObject({ title: "Acme Robotics", updatedAt: new Date("2026-10-01") });
    expect(items["https://www.acme.test/about"]!.title).toBe("About & team");
    expect(e.calls.some((x) => x.url.includes("evil.test"))).toBe(false);
    expect(e.calls.some((x) => x.url.includes("/private/team"))).toBe(false);
    expect(sleeps.length).toBeGreaterThan(0);
    expect(Math.max(...sleeps)).toBe(2000); // www.acme.test asks for 2 s between requests
    const { text, title } = await c.fetch(items["https://www.acme.test/"]!);
    expect(title).toBe("Acme Robotics");
    expect(text).toContain("# Robots for warehouses");
    expect(text).toContain("We build pickers.");
    expect(await c.acl(items["https://www.acme.test/"]!)).toEqual({ publicInOrg: true, users: [], groups: [] });
    expect(await c.recheck(items["https://www.acme.test/"]!, "x@acme.test", [])).toBe(true);

    state.round = 2;
    const e2 = env(webFetch(state), { sitemapUrl: "https://www.acme.test/sitemap.xml", urls: ["https://docs.acme.test/start"] });
    const next = await webConnector(e2, { sleep: async () => {} }).listChanges(page.cursor);
    expect(next.items).toEqual([{ externalId: "https://www.acme.test/gone", title: "https://www.acme.test/gone", deleted: true }]);
    expect(e2.calls.find((x) => x.url === "https://www.acme.test/")!.headers["if-none-match"]).toBe("\"home-v1\"");
    // Dropped from config: removed.
    const e3 = env(webFetch(state), { urls: ["https://docs.acme.test/start"] });
    const after = await webConnector(e3, { sleep: async () => {} }).listChanges(next.cursor);
    expect(after.items.filter((i) => i.deleted).map((i) => i.externalId).sort()).toEqual(["https://www.acme.test/", "https://www.acme.test/about", "https://www.acme.test/private/press"]);
  });

  it("an unreachable robots.txt keeps the crawler out", async () => {
    const f = (async (input: RequestInfo | URL) => (new URL(String(input)).pathname === "/robots.txt" ? new Response("down", { status: 503 }) : new Response("<p>hi</p>"))) as typeof fetch;
    const e = env(f, { urls: ["https://www.acme.test/a"] });
    expect((await webConnector(e, { sleep: async () => {} }).listChanges(null)).items).toEqual([]);
    expect(e.calls.map((x) => new URL(x.url).pathname)).toEqual(["/robots.txt"]);
  });
});
