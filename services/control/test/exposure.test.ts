// E1.7 Exposure report: scanners (Drive, Slack, Notion, GitHub), the severity model, findings + filters + summary,
// one-click fixes (idempotent, audited), ignore, re-scan reconciliation, permissions, and the free report for a brand-new
// org that has only connected Drive. Provider APIs are in-memory fakes behind the connector fetch.
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { orgConnections, sources } from "../src/db/schema";
import { categoriesOf, detect, severityFor } from "../src/services/exposure/detectors";
import { kdeps } from "../src/services/knowledge/deps";
import { FakeDrive } from "./fake-drive";
import { MutableClock, type TestApp } from "./helpers";
import { addPerson, call, kApp, setupOrg, type Who } from "./knowledge-helpers";

const j = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const AWS = "AKIAZ7QX2EXAMPLE7QX2";
const GHP = `ghp_${"a1B2c3D4e5".repeat(4)}`;

// ---- fakes
const drive = new FakeDrive();
const slack = { deleted: [] as string[], dms: [] as Array<{ channel: string; text: string }>, canDelete: false };
function slackFetch(u: URL, init: RequestInit) {
  const m = u.pathname.replace("/api/", "");
  const ch = u.searchParams.get("channel") ?? "";
  const info: Record<string, object> = {
    C0RANDOM: { id: "C0RANDOM", name: "eng-random", is_private: false, num_members: 61, creator: "U0ANA" },
    C0FALCON: { id: "C0FALCON", name: "proj-falcon", is_private: true, is_ext_shared: true, num_members: 9, creator: "U0MIA" },
  };
  if (m === "conversations.info") return j(info[ch] ? { ok: true, channel: info[ch] } : { ok: false, error: "channel_not_found" });
  if (m === "users.list") return j({ ok: true, members: [
    { id: "U0ANA", profile: { email: "ana@acme.test", real_name: "Ana Lima" } }, { id: "U0OLI", profile: { email: "oliver@acme.test", real_name: "Oliver Brown" } },
    { id: "U0MIA", profile: { email: "mia@acme.test", real_name: "Mia Johansson" } }], response_metadata: { next_cursor: "" } });
  if (m === "conversations.history") {
    const msgs = ch === "C0RANDOM" ? [
      { ts: "1790000000.000100", user: "U0OLI", text: `deploy creds: ${AWS} (don't share)` },
      { ts: "1790000100.000200", user: "U0ANA", text: "lunch at noon?" },
    ].filter((x) => !slack.deleted.includes(x.ts)) : [];
    return j({ ok: true, messages: msgs, response_metadata: { next_cursor: "" } });
  }
  if (m === "chat.delete") {
    const b = JSON.parse(String(init.body));
    if (!slack.canDelete) return j({ ok: false, error: "cant_delete_message" });
    slack.deleted.push(b.ts);
    return j({ ok: true });
  }
  if (m === "chat.postMessage") { const b = JSON.parse(String(init.body)); slack.dms.push({ channel: b.channel, text: b.text }); return j({ ok: true }); }
  return j({ ok: false, error: "unknown_method" });
}
function notionFetch(u: URL) {
  if (u.pathname === "/v1/users") return j({ results: [{ id: "nu1", type: "person", name: "Maya Goldberg", person: { email: "maya@acme.test" } }], has_more: false });
  if (u.pathname === "/v1/search") return j({ results: [
    { object: "page", id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", url: "https://www.notion.so/press", public_url: "https://acme.notion.site/press", created_by: { id: "nu1" }, properties: { title: { type: "title", title: [{ plain_text: "Press kit drafts" }] } } },
    { object: "page", id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", public_url: null, properties: { title: { type: "title", title: [{ plain_text: "Internal wiki" }] } } },
  ], has_more: false });
  const b = /^\/v1\/blocks\/([^/]+)\/children$/.exec(u.pathname);
  if (b) return j({ results: [{ id: "x", type: "paragraph", paragraph: { rich_text: [{ plain_text: b[1]!.startsWith("aaaa") ? "Embargoed until launch. Contact press@acme.test." : "Hi" }] } }], has_more: false });
  return j({ object: "error", status: 404 }, 404);
}
function githubFetch(u: URL) {
  const p = decodeURIComponent(u.pathname);
  const repos: Record<string, object> = {
    "acme/site": { full_name: "acme/site", private: false, default_branch: "main", owner: { login: "acme" } },
    "acme/infra": { full_name: "acme/infra", private: true, default_branch: "main", owner: { login: "acme" } },
  };
  let m: RegExpExecArray | null;
  if ((m = /^\/repos\/([^/]+\/[^/]+)$/.exec(p))) return repos[m[1]!] ? j(repos[m[1]!]) : j({}, 404);
  if ((m = /^\/repos\/([^/]+\/[^/]+)\/git\/trees\/main$/.exec(p))) {
    return j({ sha: "t1", tree: [{ path: "config/.env.production", type: "blob", sha: "a", size: 80 }, { path: "README.md", type: "blob", sha: "b", size: 20 }, { path: "node_modules/x/key.js", type: "blob", sha: "c", size: 20 }] });
  }
  if ((m = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(p))) {
    const files: Record<string, string> = { "config/.env.production": `GITHUB_TOKEN=${GHP}\n`, "README.md": "# Site", "node_modules/x/key.js": `k="${GHP}"` };
    return new Response(files[m[2]!] ?? "", { status: files[m[2]!] ? 200 : 404 });
  }
  return j({ message: "Not Found" }, 404);
}
const router = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const u = new URL(String(input));
  if (u.hostname === "www.googleapis.com") return drive.fetch(input, init);
  if (u.hostname === "slack.com") return slackFetch(u, init);
  if (u.hostname === "api.notion.com") return notionFetch(u);
  if (u.hostname === "api.github.com") return githubFetch(u);
  return j({}, 404);
}) as typeof fetch;

let t: TestApp;
const clock = new MutableClock(Date.parse("2026-10-17T09:00:00Z"));
let orgId: string;
let olivia: Who, sean: Who, mal: Who;
let driveConn: string;
const src: Record<string, string> = {};

async function addSource(provider: string, config: Record<string, unknown>) {
  const space = (await call(t, olivia, "GET", "/v1/spaces")).json().spaces.find((s: { kind: string }) => s.kind === "company").id;
  const [s] = await t.ctx.db.insert(sources).values({ orgId, spaceId: space, provider, connectionRef: "org:x", config, createdBy: olivia.id }).returning();
  return s!.id;
}
const findings = async (who: Who = olivia, q = "") => (await call(t, who, "GET", `/v1/exposure/findings${q}`)).json();
const audits = (action: string) => t.ctx.db.execute<{ target: string; meta: Record<string, unknown> }>(sql`select target, meta from audit where org_id = ${orgId} and action = ${action} order by id`);

beforeAll(async () => {
  ({ t } = await kApp({ clock, knowledge: { connectorFetch: router } }));
  ({ owner: olivia, orgId } = await setupOrg(t));
  sean = await addPerson(t, orgId, "sean@acme.test", "security_admin");
  mal = await addPerson(t, orgId, "mal@acme.test");
  const own = [{ emailAddress: "tom@acme.test" }];
  drive.add({ id: "contracts", name: "Customer contracts 2019-2024", owners: own, content: "Signed contracts. Card on file: 4242 4242 4242 4242, exp 04/29.",
    permissions: [{ type: "user", role: "owner", emailAddress: "tom@acme.test" }, { type: "anyone", role: "reader" }] });
  drive.add({ id: "salary", name: "Salary bands 2026", owners: [{ emailAddress: "nora@acme.test" }], content: "Salary bands and compensation by level. Performance review ratings feed the bonus.",
    permissions: [{ type: "user", role: "owner", emailAddress: "nora@acme.test" }, { type: "domain", role: "reader", domain: "acme.test" }] });
  drive.add({ id: "creds", name: "Prod credentials", owners: own, content: `aws key ${AWS}`, permissions: [{ type: "group", role: "reader", emailAddress: "everyone@acme.test" }] });
  drive.add({ id: "partners", name: "Partners", mimeType: "application/vnd.google-apps.folder", owners: own,
    permissions: [{ type: "user", role: "owner", emailAddress: "tom@acme.test" }, { type: "user", role: "writer", emailAddress: "kai@northwind.io" }] });
  drive.add({ id: "olddeck", name: "2024 roadmap deck", owners: own, content: "Roadmap themes.", modifiedTime: "2025-01-10T00:00:00Z", permissions: [{ type: "anyone", role: "reader" }] });
  drive.add({ id: "menu", name: "Lunch menu", owners: own, content: "Tacos on Tuesday.", permissions: [{ type: "anyone", role: "reader" }] });
  drive.add({ id: "private", name: "My notes", owners: own, content: `secret ${AWS}`, permissions: [{ type: "user", role: "owner", emailAddress: "tom@acme.test" }] });
  const [c] = await t.ctx.db.insert(orgConnections).values({ orgId, provider: "google", installedBy: olivia.id, status: "active" }).returning();
  driveConn = c!.id;
}, 60_000);
afterAll(async () => { await t?.close(); });

describe("detectors and severity model", () => {
  it("finds secrets, PII, financial and HR content with redacted samples; ignores placeholders", () => {
    const hits = detect(`key ${AWS}\nssn: 123-45-6789\ncard 4111 1111 1111 1111\nIBAN GB82 WEST 1234 5698 7654 32\npassword: changeme\npassword = "Tr0ub4dor&3x"`);
    expect(hits.map((h) => h.type).sort()).toEqual(["aws_access_key", "card_number", "iban", "password", "ssn"].sort());
    expect(JSON.stringify(hits)).not.toContain(AWS);
    expect(JSON.stringify(hits)).not.toContain("Tr0ub4dor&3x");
    expect(hits.find((h) => h.type === "card_number")!.sample).toBe("****1111");
    expect(detect("card 4111 1111 1111 1112")).toEqual([]); // fails Luhn
    expect(categoriesOf(detect("Performance review notes and salary changes for Q3"))).toEqual(["hr"]);
    expect(detect("We review performance monthly")).toEqual([]);
  });
  it("severity: reach × content", () => {
    expect(severityFor("public", ["secret"])).toBe("critical");
    expect(severityFor("public", [])).toBeNull();
    expect(severityFor("org", ["hr"])).toBe("medium");
    expect(severityFor("external", [], { canEdit: true })).toBe("high");
    expect(severityFor("stale", [])).toBe("low");
    expect(severityFor("public_channel", ["secret"], { extShared: true })).toBe("critical");
    expect(severityFor("published", [])).toBe("medium");
  });
});

describe("exposure report", { timeout: 60_000 }, () => {
  it("a brand-new org with one Drive connection gets a full report with a clear summary", async () => {
    const r = await call(t, olivia, "POST", "/v1/exposure/scan", { connectionRef: `org:${driveConn}` });
    expect(r.statusCode, r.body).toBe(200);
    const body = r.json();
    expect(body).toMatchObject({ provider: "drive", status: "done", findings: 5 });
    src.drive = body.sourceId;
    const [s] = await t.ctx.db.select().from(sources).where(eq(sources.id, src.drive));
    expect(s).toMatchObject({ exposureOnly: true, config: { allDrive: true } });
    expect(body.summary.bySeverity).toEqual({ critical: 1, high: 2, medium: 1, low: 1 });
    expect(body.summary.top.map((f: { severity: string }) => f.severity)).toEqual(["critical", "high", "high", "medium", "low"]);
    expect(body.summary.headline).toBe("5 overshared items found, 3 need fixing first.");
    const { findings: fs } = await findings();
    const by = Object.fromEntries(fs.map((f: { detail: { resource: string } }) => [f.detail.resource, f]));
    expect(by["Customer contracts 2019-2024"]).toMatchObject({ kind: "link_public", severity: "critical", provider: "drive", status: "open", fixedAt: null,
      detail: { location: "Drive › My Drive", fix: "Turn off link sharing", owner: "tom@acme.test", categories: ["financial"] } });
    expect(by["Customer contracts 2019-2024"].detail.description).toContain("payment card number (****4242)");
    expect(by["Customer contracts 2019-2024"].detail.ownerEmail).toBeUndefined();
    expect(by["Prod credentials"]).toMatchObject({ kind: "everyone_group", severity: "high" });
    expect(by.Partners).toMatchObject({ kind: "external_guest", severity: "high" });
    expect(by["Salary bands 2026"]).toMatchObject({ kind: "anyone_in_org", severity: "medium" });
    expect(by["2024 roadmap deck"]).toMatchObject({ kind: "stale_share", severity: "low" });
    expect(by["Lunch menu"]).toBeUndefined();
    expect(by["My notes"]).toBeUndefined();
    // Never indexed: the hidden source isn't listed in the Space and the sync job skips it.
    expect((await call(t, olivia, "GET", `/v1/spaces/${s!.spaceId}/sources`)).json().sources).toEqual([]);
    expect(JSON.stringify(fs)).not.toContain(AWS);
    expect((await audits("exposure.scan")).length).toBe(1);
  });

  it("filters", async () => {
    expect((await findings(olivia, "?severity=critical")).findings.map((f: { kind: string }) => f.kind)).toEqual(["link_public"]);
    expect((await findings(olivia, "?kind=stale_share&status=open")).findings).toHaveLength(1);
    expect((await findings(olivia, "?provider=slack")).findings).toEqual([]);
    expect((await call(t, olivia, "GET", "/v1/exposure/findings?severity=bogus")).statusCode).toBe(400);
    expect((await call(t, olivia, "GET", "/v1/exposure/summary")).json().open).toBe(5);
  });

  it("fix removes the link share in Drive, is audited, and is idempotent", async () => {
    const f = (await findings(olivia, "?kind=link_public")).findings[0];
    const r = await call(t, sean, "POST", `/v1/exposure/findings/${f.id}/fix`);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ id: f.id, status: "fixed", fixResult: "removed_share" });
    expect(r.json().fixedAt).toBeTruthy();
    expect(drive.files.get("contracts")!.permissions.map((p) => p.type)).toEqual(["user"]);
    const deletes = () => drive.calls.filter((c) => c.startsWith("DELETE")).length;
    const before = deletes();
    const again = await call(t, sean, "POST", `/v1/exposure/findings/${f.id}/fix`);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(r.json());
    expect(deletes()).toBe(before);
    // Concurrent clicks run once.
    const g = (await findings(olivia, "?kind=external_guest")).findings[0];
    const both = await Promise.all([call(t, olivia, "POST", `/v1/exposure/findings/${g.id}/fix`), call(t, olivia, "POST", `/v1/exposure/findings/${g.id}/fix`)]);
    expect(both.map((x) => x.statusCode)).toEqual([200, 200]);
    expect(drive.files.get("partners")!.permissions.map((p) => p.emailAddress)).toEqual(["tom@acme.test"]);
    const a = await audits("exposure.fix");
    expect(a.map((x) => x.target)).toEqual([f.id, g.id]);
    expect(a[0]!.meta).toMatchObject({ provider: "drive", kind: "link_public", action: "removed_share", resource: "Customer contracts 2019-2024" });
  });

  it("ignore is audited; a fixed finding can't be ignored", async () => {
    const f = (await findings(olivia, "?kind=stale_share")).findings[0];
    const r = await call(t, olivia, "POST", `/v1/exposure/findings/${f.id}/ignore`, { reason: "Public on purpose" });
    expect(r.json()).toMatchObject({ status: "ignored" });
    expect((await call(t, olivia, "POST", `/v1/exposure/findings/${f.id}/ignore`)).json().status).toBe("ignored");
    expect((await audits("exposure.ignore")).map((x) => x.meta.reason)).toEqual(["Public on purpose"]);
    const fixed = (await findings(olivia, "?status=fixed")).findings[0];
    expect((await call(t, olivia, "POST", `/v1/exposure/findings/${fixed.id}/ignore`)).statusCode).toBe(409);
  });

  it("re-scan: ignored stays ignored, fixed-in-source closes, a re-share reopens", async () => {
    drive.update("salary", { permissions: [{ type: "user", role: "owner", emailAddress: "nora@acme.test" }] });
    drive.update("contracts", { permissions: [{ type: "user", role: "owner", emailAddress: "tom@acme.test" }, { type: "anyone", role: "reader" }] });
    const r = await call(t, olivia, "POST", "/v1/exposure/scan", { sourceId: src.drive });
    expect(r.statusCode, r.body).toBe(200);
    const all = (await findings()).findings as Array<{ kind: string; status: string; fixResult: string | null }>;
    const of = (k: string) => all.find((f) => f.kind === k)!;
    expect(of("link_public")).toMatchObject({ status: "open" });
    expect(of("anyone_in_org")).toMatchObject({ status: "fixed", fixResult: "resolved_in_source" });
    expect(of("stale_share").status).toBe("ignored");
    expect(of("external_guest").status).toBe("fixed");
    expect(all).toHaveLength(5);
  });

  it("Slack: secrets in public channels and Slack Connect channels; fix deletes or tells the poster", async () => {
    src.slack = await addSource("slack", { channelIds: ["C0RANDOM", "C0FALCON"] });
    const r = await call(t, olivia, "POST", "/v1/exposure/scan", { sourceId: src.slack });
    expect(r.statusCode, r.body).toBe(200);
    const fs = (await findings(olivia, `?sourceId=${src.slack}`)).findings;
    const secret = fs.find((f: { kind: string }) => f.kind === "secret_in_channel");
    expect(secret).toMatchObject({ severity: "high", provider: "slack", detail: { resource: "AWS access key in #eng-random", owner: "Oliver Brown" } });
    expect(secret.detail.description).toContain("AKIA…7QX2");
    expect(secret.detail.description).toContain("61 people can read it");
    const ext = fs.find((f: { kind: string }) => f.kind === "external_guest");
    expect(ext).toMatchObject({ severity: "medium", detail: { resource: "#proj-falcon" } });
    // The bot can't delete someone else's message: the poster gets a DM instead.
    const fx = await call(t, olivia, "POST", `/v1/exposure/findings/${secret.id}/fix`);
    expect(fx.json()).toMatchObject({ status: "fixed", fixResult: "notified_poster" });
    expect(slack.dms.at(-1)).toMatchObject({ channel: "U0OLI" });
    expect(slack.dms.at(-1)!.text).not.toContain(AWS);
    const fe = await call(t, olivia, "POST", `/v1/exposure/findings/${ext.id}/fix`);
    expect(fe.json()).toMatchObject({ status: "fixed", fixResult: "notified_owner" });
    expect(slack.dms.at(-1)!.channel).toBe("U0MIA");
    // With admin rights the message is deleted.
    slack.canDelete = true;
    await t.ctx.db.execute(sql`update exposure_findings set status = 'open', fixed_at = null where id = ${secret.id}`);
    expect((await call(t, olivia, "POST", `/v1/exposure/findings/${secret.id}/fix`)).json().fixResult).toBe("deleted_message");
    expect(slack.deleted).toEqual(["1790000000.000100"]);
  });

  it("Notion: published pages; fix notifies the owner by email", async () => {
    src.notion = await addSource("notion", { rootPageId: "11111111-1111-4111-8111-111111111111" });
    await call(t, olivia, "POST", "/v1/exposure/scan", { sourceId: src.notion });
    const fs = (await findings(olivia, `?provider=notion`)).findings;
    expect(fs).toHaveLength(1);
    expect(fs[0]).toMatchObject({ kind: "link_public", severity: "medium", detail: { resource: "Press kit drafts", owner: "Maya Goldberg" } });
    const n = t.email.notices.length;
    expect((await call(t, olivia, "POST", `/v1/exposure/findings/${fs[0].id}/fix`)).json()).toMatchObject({ status: "fixed", fixResult: "notified_owner" });
    expect(t.email.notices.slice(n)).toEqual([expect.objectContaining({ to: "maya@acme.test", kind: "exposure", subject: "\"Press kit drafts\" is published to the web" })]);
  });

  it("GitHub: secrets in public repos only (vendored code skipped)", async () => {
    src.github = await addSource("github", { repos: ["acme/site", "acme/infra"] });
    await call(t, olivia, "POST", "/v1/exposure/scan", { sourceId: src.github });
    const fs = (await findings(olivia, `?provider=github`)).findings;
    expect(fs.map((f: { detail: { location: string } }) => f.detail.location)).toEqual(["GitHub › acme/site (public) › config/.env.production"]);
    expect(fs[0]).toMatchObject({ kind: "secret_in_channel", severity: "critical" });
    expect(JSON.stringify(fs)).not.toContain(GHP);
  });

  it("the scan also runs as a queue job", async () => {
    await kdeps(t.ctx).queue.add({ name: "exposure-scan", sourceId: src.github!, requestedBy: null });
    const rows = await audits("exposure.scan");
    expect(rows.at(-1)!.target).toBe(src.github);
  });

  it("admins only; other orgs see nothing", async () => {
    expect((await call(t, mal, "GET", "/v1/exposure/findings")).statusCode).toBe(403);
    expect((await call(t, mal, "POST", "/v1/exposure/scan", { sourceId: src.drive })).statusCode).toBe(403);
    const f = (await findings()).findings[0];
    expect((await call(t, mal, "POST", `/v1/exposure/findings/${f.id}/fix`)).statusCode).toBe(403);
    const other = await setupOrg(t, { email: "gina@globex.test", name: "Globex", domain: "globex.test" });
    expect((await call(t, other.owner, "GET", "/v1/exposure/findings")).json().findings).toEqual([]);
    expect((await call(t, other.owner, "POST", `/v1/exposure/findings/${f.id}/fix`)).statusCode).toBe(404);
    expect((await call(t, other.owner, "POST", "/v1/exposure/scan", { sourceId: src.drive })).statusCode).toBe(404);
    expect((await call(t, olivia, "POST", "/v1/exposure/scan", { sourceId: "not-a-uuid" })).statusCode).toBe(400);
  });

  it("without a verified domain, the members' work domains count as internal", async () => {
    const g = await setupOrg(t, { email: "hal@initech.test", name: "Initech", domain: "initech.test" });
    await t.ctx.db.execute(sql`update org_domains set verified_at = null where org_id = ${g.orgId}`);
    drive.add({ id: "ini", name: "Initech payroll", owners: [{ emailAddress: "hal@initech.test" }], content: "Payroll run and salary adjustments.",
      permissions: [{ type: "domain", role: "reader", domain: "initech.test" }] });
    const [c] = await t.ctx.db.insert(orgConnections).values({ orgId: g.orgId, provider: "google", installedBy: g.owner.id, status: "active" }).returning();
    const r = await call(t, g.owner, "POST", "/v1/exposure/scan", { connectionRef: `org:${c!.id}` });
    expect(r.statusCode, r.body).toBe(200);
    const fs = (await call(t, g.owner, "GET", "/v1/exposure/findings")).json().findings;
    expect(fs.find((f: { detail: { resource: string } }) => f.detail.resource === "Initech payroll")).toMatchObject({ kind: "anyone_in_org", severity: "medium" });
    const s = await t.ctx.db.select().from(sources).where(and(eq(sources.orgId, g.orgId), eq(sources.exposureOnly, true)));
    expect(s).toHaveLength(1);
  });
});
