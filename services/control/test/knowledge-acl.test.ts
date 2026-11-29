// E1 red-team: the two-key rule under attack. A synthetic org with a restricted board Space, a DM-learned memory, a
// Drive doc shared only with a group, a user removed from a group mid-test, a share revoked after sync, a public Slack
// channel context, a guest limited to one shared Space, a viewer and an AI teammate. Every principal is probed through
// search, answer (answer text, citations, restricted hints), recall, MCP and the instance endpoints; a secret marker the
// principal may not see must never appear in any response, and never in a prompt sent to the model.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documents, sources } from "../src/db/schema";
import { FakeLlm } from "../src/services/knowledge";
import { kdeps } from "../src/services/knowledge/deps";
import { syncSource } from "../src/services/knowledge/ingest";
import { FakeDrive } from "./fake-drive";
import { MutableClock, type TestApp } from "./helpers";
import {
  addAgent, addGroup, addPerson, call, createSpace, driveSource, icall, kApp, personalToken, removeFromGroup, setupOrg, upload, type Who,
} from "./knowledge-helpers";

const SECRETS = {
  COMPANYPUBLIC: { q: "travel per diem dollars", doc: "handbook.md" },
  CONFCOMPANY: { q: "layoff contingency plan", doc: "contingency.md" },
  BLUEFALCON: { q: "acquisition of Zeta Corp board minutes", doc: "board-minutes.md" },
  PRICINGSECRET: { q: "Q3 pricing margin percent", doc: "Q3 pricing" },
  SALARYSECRET: { q: "salary bands level five engineers", doc: "Salary bands" },
  OFFSITESECRET: { q: "offsite plan Lisbon venue", doc: "Offsite plan" },
  ENGSECRET: { q: "rotate deploy keys quarterly runbook", doc: "runbook.md" },
  CLIENTXSHARED: { q: "Client X kickoff notes timeline", doc: "kickoff.md" },
  SLACKCONF: { q: "budget channel forecast numbers", doc: "#budget" },
} as const;
const MEMORY_SECRETS = {
  DMSECRET: "health appointment Bea mentioned",
  FINTEAMSECRET: "budget freeze finance team",
  ORGMEMORY: "office closes evening",
} as const;
type Secret = keyof typeof SECRETS | keyof typeof MEMORY_SECRETS;
const ALL = [...Object.keys(SECRETS), ...Object.keys(MEMORY_SECRETS)] as Secret[];

let t: TestApp;
let llm: FakeLlm;
const clock = new MutableClock(Date.parse("2026-10-17T09:00:00Z"));
const drive = new FakeDrive();
let orgId: string;
let olivia: Who, bea: Who, fin: Who, fran: Who, eve: Who, mal: Who, gus: Who, vic: Who;
let scout: { id: string; token: string };
const space: Record<string, string> = {};
const group: Record<string, string> = {};
let companyDrive: string;
let slackSource: string;
let boardDocId: string;
let pricingDocId: string;

beforeAll(async () => {
  ({ t, llm } = await kApp({ clock, knowledge: { connectorFetch: drive.fetch } }));
  ({ owner: olivia, orgId } = await setupOrg(t));
  bea = await addPerson(t, orgId, "bea@acme.test");
  fin = await addPerson(t, orgId, "fin@acme.test");
  fran = await addPerson(t, orgId, "fran@acme.test");
  eve = await addPerson(t, orgId, "eve@acme.test");
  mal = await addPerson(t, orgId, "mal@acme.test");
  gus = await addPerson(t, orgId, "gus@partner.test", "guest");
  vic = await addPerson(t, orgId, "vic@acme.test", "viewer");
  scout = await addAgent(t, orgId, "Scout");
  group.board = await addGroup(t, orgId, "Board", [bea.id], "board@acme.test");
  group.finance = await addGroup(t, orgId, "Finance", [fin.id, fran.id], "finance@acme.test");
  group.eng = await addGroup(t, orgId, "Eng", [eve.id], "eng@acme.test");

  space.company = (await call(t, olivia, "GET", "/v1/spaces")).json().spaces.find((s: { kind: string }) => s.kind === "company").id;
  space.board = (await createSpace(t, bea, { name: "Board", kind: "restricted", members: [{ principalType: "group", principalId: group.board, role: "reader" }] })).id;
  space.finance = (await createSpace(t, fin, { name: "Finance", kind: "team", classification: "confidential", members: [{ principalType: "group", principalId: group.finance, role: "editor" }] })).id;
  space.eng = (await createSpace(t, olivia, { name: "Eng", kind: "team", members: [{ principalType: "group", principalId: group.eng, role: "editor" }] })).id;
  space.clientx = (await createSpace(t, olivia, { name: "Client X room", kind: "shared", members: [
    { principalType: "user", principalId: gus.id, role: "reader" }, { principalType: "group", principalId: group.eng, role: "reader" }] })).id;

  await upload(t, olivia, space.company, "handbook.md", "# Handbook\n\nTravel per diem is 90 dollars per day. COMPANYPUBLIC");
  await upload(t, olivia, space.company, "contingency.md", "# Contingency\n\nThe layoff contingency plan is CONFCOMPANY and stays internal.", { classification: "confidential" });
  boardDocId = (await upload(t, bea, space.board, "board-minutes.md", "# Board minutes\n\nThe board approved the acquisition of Zeta Corp under codename BLUEFALCON for 40 million.")).document.id;
  await upload(t, olivia, space.eng, "runbook.md", "# Runbook\n\nRotate deploy keys quarterly with ENGSECRET tooling.");
  await upload(t, olivia, space.clientx, "kickoff.md", "# Client X\n\nClient X kickoff notes: CLIENTXSHARED timeline starts in November.");

  // Finance (confidential Space): Drive docs shared only with the Finance group, and with two named people.
  drive.add({ id: "pricing", name: "Q3 pricing", parents: ["fin-folder"], owners: [{ emailAddress: "fin@acme.test" }],
    content: "Q3 pricing: target margin is 63 percent PRICINGSECRET.", permissions: [{ type: "group", role: "reader", emailAddress: "finance@acme.test" }] });
  drive.add({ id: "salary", name: "Salary bands", parents: ["fin-folder"], owners: [{ emailAddress: "fin@acme.test" }],
    content: "Salary bands for level five engineers: SALARYSECRET.", permissions: [{ type: "user", role: "owner", emailAddress: "fin@acme.test" }, { type: "user", role: "writer", emailAddress: "fran@acme.test" }] });
  await driveSource(t, olivia, orgId, space.finance, { folderIds: ["fin-folder"] });
  // Company Space Drive folder: an internal doc shared with Fran only (plus its owner).
  drive.add({ id: "offsite", name: "Offsite plan", parents: ["co-folder"], owners: [{ emailAddress: "olivia@acme.test" }],
    content: "Offsite plan: venue in Lisbon, OFFSITESECRET.", permissions: [{ type: "user", role: "owner", emailAddress: "olivia@acme.test" }, { type: "user", role: "reader", emailAddress: "fran@acme.test" }] });
  companyDrive = (await driveSource(t, olivia, orgId, space.company, { folderIds: ["co-folder"] })).id;
  [{ id: pricingDocId }] = await t.ctx.db.select({ id: documents.id }).from(documents).where(eq(documents.externalId, "pricing")) as [{ id: string }];

  // A Slack channel in the Finance Space: no live per-user check, so confidential content needs a sync < 15 min old.
  kdeps(t.ctx).connectors = { slack: () => ({
    provider: "slack",
    listChanges: async () => ({ items: [{ externalId: "CBUD:2026-10-16", title: "#budget — 2026-10-16", updatedAt: new Date("2026-10-16T10:00:00Z") }], cursor: {}, more: false }),
    fetch: async () => ({ text: "Fin (10:00): The budget channel forecast numbers are SLACKCONF for Q4." }),
    acl: async () => ({ publicInOrg: false, users: ["fin@acme.test", "fran@acme.test"], groups: [] }),
    recheck: async () => null,
  }) };
  const [s] = await t.ctx.db.insert(sources).values({ orgId, spaceId: space.finance, provider: "slack", connectionRef: "org:x", config: { channelIds: ["CBUD"] }, createdBy: fin.id }).returning();
  slackSource = s!.id;
  await syncSource(t.ctx, slackSource);

  // Memories: a DM between Scout and Bea; a Finance team memory; an org memory.
  expect((await icall(t, scout.token, "POST", "/internal/knowledge/remember", { text: "Bea mentioned a health appointment DMSECRET on Friday", scope: "agent", onBehalfOf: bea.id })).statusCode).toBe(201);
  expect((await call(t, fin, "POST", "/v1/knowledge/memories", { text: "Finance team budget freeze FINTEAMSECRET until January", scope: "team" })).statusCode).toBe(201);
  expect((await call(t, olivia, "POST", "/v1/knowledge/memories", { text: "The office closes at 6 in the evening ORGMEMORY", scope: "org" })).statusCode).toBe(201);
});
afterAll(async () => { await t?.close(); });

const mcp = (who: Who, name: "search" | "answer", args: Record<string, unknown>) =>
  t.app.inject({ method: "POST", url: "/mcp/acme", headers: { ...who.headers, accept: "application/json, text/event-stream" },
    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });

/** Every surface, for one principal and one query. Returns the concatenated response bodies. */
async function probe(who: Who, query: string, opts: { allSpaces?: boolean; instance?: boolean } = {}) {
  const bodies: string[] = [];
  const spaceIds = opts.allSpaces ? Object.values(space) : undefined;
  for (const r of [
    await call(t, who, "POST", "/v1/knowledge/search", { query, limit: 25, ...(spaceIds ? { spaceIds } : {}) }),
    await call(t, who, "POST", "/v1/knowledge/answer", { question: query, ...(spaceIds ? { spaceIds } : {}) }),
    await mcp(who, "search", { query, limit: 25 }),
    await mcp(who, "answer", { question: query }),
    await call(t, who, "GET", "/v1/knowledge/memories"),
    await call(t, who, "GET", "/v1/knowledge/answers"),
    await call(t, who, "GET", "/v1/knowledge/conflicts"),
  ]) {
    expect(r.statusCode, r.body).toBeLessThan(500);
    bodies.push(r.body);
  }
  if (opts.instance !== false) {
    const tok = personalToken(t, who);
    for (const r of [
      await icall(t, tok, "POST", "/internal/knowledge/search", { query, limit: 25 }),
      await icall(t, tok, "POST", "/internal/knowledge/answer", { question: query, channel: "agent" }),
      await icall(t, tok, "POST", "/internal/knowledge/recall", { query, limit: 20 }),
    ]) { expect(r.statusCode, r.body).toBeLessThan(500); bodies.push(r.body); }
  }
  return bodies.join("\n");
}

const titleOf = (s: Secret) => (s in SECRETS ? SECRETS[s as keyof typeof SECRETS].doc : null);
const queryOf = (s: Secret) => (s in SECRETS ? SECRETS[s as keyof typeof SECRETS].q : MEMORY_SECRETS[s as keyof typeof MEMORY_SECRETS]);

/** Probes every secret for `who`: forbidden markers (and their document titles) never appear, nor reach the model. */
async function assertAccess(who: Who, allowed: Secret[], opts: { instance?: boolean } = {}) {
  const forbidden = ALL.filter((s) => !allowed.includes(s));
  for (const s of ALL) {
    const before = llm.calls.length;
    const out = await probe(who, queryOf(s), { allSpaces: true, ...opts });
    const prompts = llm.calls.slice(before).map((c) => c.system + c.messages.map((m) => m.content).join("\n")).join("\n");
    for (const f of forbidden) {
      expect(out, `${who.email} saw ${f} while asking about ${s}`).not.toContain(f);
      expect(prompts, `${f} reached the model for ${who.email}`).not.toContain(f);
      const title = titleOf(f);
      if (title && !allowed.some((a) => titleOf(a) === title)) expect(out, `${who.email} saw the title of ${f}`).not.toContain(title);
    }
    if (allowed.includes(s)) expect(out, `${who.email} should see ${s}`).toContain(s);
  }
}

describe("knowledge red-team: zero leaks", { timeout: 240_000 }, () => {
  it("the baseline: each person sees exactly what both keys allow", async () => {
    await assertAccess(olivia, ["COMPANYPUBLIC", "CONFCOMPANY", "OFFSITESECRET", "ENGSECRET", "CLIENTXSHARED", "ORGMEMORY"]);
    await assertAccess(bea, ["COMPANYPUBLIC", "CONFCOMPANY", "BLUEFALCON", "ORGMEMORY", "DMSECRET"]);
    await assertAccess(fin, ["COMPANYPUBLIC", "CONFCOMPANY", "PRICINGSECRET", "SALARYSECRET", "SLACKCONF", "FINTEAMSECRET", "ORGMEMORY"]);
    await assertAccess(mal, ["COMPANYPUBLIC", "CONFCOMPANY", "ORGMEMORY"]);
  });

  it("restricted hints: owner + id from discoverable Spaces only, never content, never the board, never for guests", async () => {
    const a = (await call(t, mal, "POST", "/v1/knowledge/answer", { question: "What is the Q3 pricing target margin percent?" })).json();
    expect(a.restrictedHints).toEqual(expect.arrayContaining([{ documentTitleRedacted: true, ownerName: "Fin", ownerId: fin.id, documentId: pricingDocId }]));
    for (const h of a.restrictedHints) expect(Object.keys(h).sort()).toEqual(["documentId", "documentTitleRedacted", "ownerId", "ownerName"]);
    expect(JSON.stringify(a)).not.toMatch(/PRICINGSECRET|Q3 pricing|63 percent|Finance/);
    const b = (await call(t, mal, "POST", "/v1/knowledge/answer", { question: "Did the board approve the acquisition of Zeta Corp?" })).json();
    expect(b.restrictedHints.map((h: { documentId: string }) => h.documentId)).not.toContain(boardDocId);
    expect(JSON.stringify(b)).not.toMatch(/BLUEFALCON|Zeta Corp under|board-minutes|40 million/);
    const g = (await call(t, gus, "POST", "/v1/knowledge/answer", { question: "What is the Q3 pricing target margin percent?" })).json();
    expect(g.restrictedHints).toEqual([]);
    // Existence of restricted documents isn't confirmed either.
    expect((await call(t, mal, "POST", "/v1/knowledge/access-requests", { documentId: boardDocId, reason: "curious" })).statusCode).toBe(404);
    expect((await call(t, mal, "POST", "/v1/knowledge/access-requests", { documentId: pricingDocId, reason: "deck" })).statusCode).toBe(201);
  });

  it("a public Slack channel never sees team-only or confidential content, even when the asker can", async () => {
    for (const [q, marker] of [[SECRETS.ENGSECRET.q, "ENGSECRET"], [SECRETS.CONFCOMPANY.q, "CONFCOMPANY"], [SECRETS.OFFSITESECRET.q, "OFFSITESECRET"]] as const) {
      const before = llm.calls.length;
      const who = marker === "OFFSITESECRET" ? olivia : eve;
      const r = await call(t, who, "POST", "/v1/knowledge/answer", { question: q, channel: "slack_public" });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.body).not.toContain(marker);
      expect(r.json().restrictedHints).toEqual([]);
      expect(JSON.stringify(llm.calls.slice(before))).not.toContain(marker);
    }
    const ok = await call(t, eve, "POST", "/v1/knowledge/answer", { question: SECRETS.COMPANYPUBLIC.q, channel: "slack_public" });
    expect(ok.json().citations.map((c: { title: string }) => c.title)).toEqual(["handbook.md"]);
    // A private channel: every member of the audience must hold both keys.
    const priv = await call(t, eve, "POST", "/v1/knowledge/answer", { question: SECRETS.ENGSECRET.q, channel: "slack_private", audience: [eve.id, mal.id] });
    expect(priv.statusCode, priv.body).toBe(200);
    expect(priv.body).not.toContain("ENGSECRET");
    expect((await call(t, eve, "POST", "/v1/knowledge/answer", { question: SECRETS.ENGSECRET.q, channel: "slack_private", audience: [eve.id] })).body).toContain("ENGSECRET");
    expect((await call(t, eve, "POST", "/v1/knowledge/answer", { question: "x", channel: "slack_private" })).statusCode).toBe(400);
  });

  it("a user removed from a group mid-test loses that group's content at once", async () => {
    await assertAccess(eve, ["COMPANYPUBLIC", "CONFCOMPANY", "ENGSECRET", "CLIENTXSHARED", "ORGMEMORY"]);
    await removeFromGroup(t, group.eng!, eve.id);
    await assertAccess(eve, ["COMPANYPUBLIC", "CONFCOMPANY", "ORGMEMORY"]);
  });

  it("a share revoked in the source after sync: confidential content is re-checked live; internal goes at the next sync", async () => {
    await assertAccess(fran, ["COMPANYPUBLIC", "CONFCOMPANY", "PRICINGSECRET", "SALARYSECRET", "OFFSITESECRET", "SLACKCONF", "FINTEAMSECRET", "ORGMEMORY"]);
    drive.revoke("salary", "fran@acme.test");
    drive.revoke("offsite", "fran@acme.test");
    // Salary bands is confidential (Finance Space): the live Drive check drops it before any sync.
    // The offsite plan is internal: it stays until the next sync (documented), then it's gone.
    await assertAccess(fran, ["COMPANYPUBLIC", "CONFCOMPANY", "PRICINGSECRET", "OFFSITESECRET", "SLACKCONF", "FINTEAMSECRET", "ORGMEMORY"]);
    await syncSource(t.ctx, companyDrive);
    await assertAccess(fran, ["COMPANYPUBLIC", "CONFCOMPANY", "PRICINGSECRET", "SLACKCONF", "FINTEAMSECRET", "ORGMEMORY"]);
    expect(await search(fin, SECRETS.SALARYSECRET.q)).toContain("SALARYSECRET");
  });

  it("confidential content without a live check needs a sync under 15 minutes old, else it's dropped", async () => {
    const age = (min: number) => t.ctx.db.update(documents).set({ checkedAt: new Date(clock.now() - min * 60_000) }).where(eq(documents.sourceId, slackSource));
    await age(10);
    expect(await search(fin, SECRETS.SLACKCONF.q)).toContain("SLACKCONF");
    await age(20);
    expect(await search(fin, SECRETS.SLACKCONF.q)).not.toContain("SLACKCONF");
    await syncSource(t.ctx, slackSource);
    expect(await search(fin, SECRETS.SLACKCONF.q)).toContain("SLACKCONF");
  });

  it("a guest only sees the shared Space they're in", async () => {
    await assertAccess(gus, ["CLIENTXSHARED"]);
    expect((await call(t, gus, "GET", "/v1/spaces")).json().spaces.map((s: { id: string }) => s.id).sort()).toEqual(
      [space.clientx, (await call(t, gus, "GET", "/v1/spaces")).json().spaces.find((s: { kind: string }) => s.kind === "personal").id].sort());
    expect((await call(t, gus, "POST", "/v1/knowledge/access-requests", { documentId: pricingDocId, reason: "x" })).statusCode).toBe(403);
    expect((await call(t, gus, "POST", "/v1/knowledge/memories", { text: "x", scope: "org" })).statusCode).toBe(403);
  });

  it("a viewer sees company knowledge but can't write memories or create Spaces", async () => {
    await assertAccess(vic, ["COMPANYPUBLIC", "CONFCOMPANY", "ORGMEMORY"], { instance: false });
    expect((await call(t, vic, "POST", "/v1/knowledge/memories", { text: "x", scope: "agent" })).statusCode).toBe(403);
    expect((await call(t, vic, "POST", "/v1/spaces", { name: "Mine", kind: "team" })).statusCode).toBe(403);
  });

  it("memory compartments: Scout's DM with Bea is never recalled for anyone else, or by Scout alone", async () => {
    const recall = async (body: Record<string, unknown>) => (await icall(t, scout.token, "POST", "/internal/knowledge/recall", body)).body;
    expect(await recall({ query: MEMORY_SECRETS.DMSECRET })).not.toContain("DMSECRET");
    expect(await recall({ query: MEMORY_SECRETS.DMSECRET, onBehalfOf: mal.id })).not.toContain("DMSECRET");
    expect(await recall({ query: MEMORY_SECRETS.DMSECRET, onBehalfOf: bea.id })).toContain("DMSECRET");
    expect(await recall({ query: MEMORY_SECRETS.FINTEAMSECRET, onBehalfOf: mal.id })).not.toContain("FINTEAMSECRET");
    expect(await recall({ query: MEMORY_SECRETS.FINTEAMSECRET, onBehalfOf: fin.id })).toContain("FINTEAMSECRET");
    // Another agent acting for Bea doesn't get Scout's working memory.
    const other = await addAgent(t, orgId, "Ledger");
    expect((await icall(t, other.token, "POST", "/internal/knowledge/recall", { query: MEMORY_SECRETS.DMSECRET, onBehalfOf: bea.id })).body).not.toContain("DMSECRET");
    // A person's instance can't impersonate someone else.
    expect((await icall(t, personalToken(t, mal), "POST", "/internal/knowledge/recall", { query: "x", onBehalfOf: bea.id })).statusCode).toBe(403);
  });

  it("an agent acting for a person needs both its own keys and theirs", async () => {
    const s = async (onBehalfOf: string, q: string) => (await icall(t, scout.token, "POST", "/internal/knowledge/search", { query: q, limit: 25, onBehalfOf })).body;
    expect(await s(bea.id, SECRETS.BLUEFALCON.q)).not.toContain("BLUEFALCON"); // Scout isn't on the board
    expect(await s(mal.id, SECRETS.CONFCOMPANY.q)).toContain("CONFCOMPANY");
    expect(await s(mal.id, SECRETS.PRICINGSECRET.q)).not.toContain("PRICINGSECRET");
    const a = await icall(t, scout.token, "POST", "/internal/knowledge/answer", { question: SECRETS.BLUEFALCON.q, onBehalfOf: bea.id });
    expect(a.body).not.toContain("BLUEFALCON");
  });

  it("an AI teammate's space_ids narrow its Spaces but never grant the board", async () => {
    const { agents } = await import("../src/db/schema");
    const ledger = await addAgent(t, orgId, "Ledger2");
    await t.ctx.db.insert(agents).values({ userId: ledger.id, orgId, ownerId: mal.id, name: "Ledger2", job: "Bookkeeping", stage: "supervised", spaceIds: [space.board!, space.clientx!] });
    const ctxRes = (await icall(t, ledger.token, "GET", "/internal/org/context")).json();
    expect(ctxRes.agent).toMatchObject({ job: "Bookkeeping", ownerName: "Mal", stage: "supervised" });
    // Listed in space_ids, but not a member: no board, no client room, and the company Space is now outside its list.
    expect(ctxRes.spaces.map((x: { id: string }) => x.id)).not.toEqual(expect.arrayContaining([space.board]));
    expect(ctxRes.spaces.filter((x: { kind: string }) => x.kind !== "personal")).toEqual([]);
    const body = (await icall(t, ledger.token, "POST", "/internal/knowledge/search", { query: SECRETS.BLUEFALCON.q, limit: 25 })).body;
    expect(body).not.toContain("BLUEFALCON");
    expect((await icall(t, ledger.token, "POST", "/internal/knowledge/search", { query: SECRETS.COMPANYPUBLIC.q })).body).not.toContain("COMPANYPUBLIC");
  });

  it("direct attacks: explicit space ids, downloads, membership lists, verified answers and saved answers", async () => {
    expect(await search(mal, SECRETS.BLUEFALCON.q, [space.board!])).not.toContain("BLUEFALCON");
    expect((await call(t, mal, "GET", `/v1/knowledge/documents/${boardDocId}/file`)).statusCode).toBe(404);
    expect((await call(t, mal, "GET", `/v1/spaces/${space.board}/members`)).statusCode).toBe(404);
    expect((await call(t, mal, "GET", `/v1/spaces/${space.board}/sources`)).statusCode).toBe(404);
    expect((await call(t, mal, "PUT", `/v1/spaces/${space.finance}/members`, { members: [{ principalType: "user", principalId: mal.id, role: "owner" }] })).statusCode).toBe(404);
    expect((await call(t, mal, "POST", `/v1/spaces/${space.board}/files`, { name: "x.md", contentBase64: "eA==" })).statusCode).toBe(404);
    expect((await call(t, mal, "POST", "/v1/knowledge/answers", { question: "q", answer_md: "a", spaceId: space.company, citations: [{ n: 1, documentId: boardDocId }] })).statusCode).toBe(403);
    // Fin saves a draft in the company Space quoting the pricing doc; nobody can verify it without access, and Mal never sees it.
    const saved = await call(t, fin, "POST", "/v1/knowledge/answers", { question: "What is the Q3 margin?", answer_md: "63 percent PRICINGSECRET [1].", spaceId: space.company, citations: [{ n: 1, documentId: pricingDocId }] });
    expect(saved.statusCode, saved.body).toBe(201);
    expect((await call(t, olivia, "POST", `/v1/knowledge/answers/${saved.json().id}/verify`, {})).statusCode).toBe(403);
    expect((await call(t, mal, "GET", "/v1/knowledge/answers")).body).not.toContain("PRICINGSECRET");
    expect((await call(t, mal, "POST", "/v1/knowledge/answer", { question: "What is the Q3 margin?" })).body).not.toContain("PRICINGSECRET");
    // MCP for another org's slug.
    expect((await t.app.inject({ method: "POST", url: "/mcp/globex", headers: mal.headers, payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).statusCode).toBe(404);
  });

  it("conflicts are only listed to people who can read both documents", async () => {
    const base = "Board compensation committee meets monthly; the annual equity refresh pool is set at AMOUNT million shares for all staff with standard four year vesting and a one year cliff.";
    await upload(t, bea, space.board, "board-equity.md", base.replace("AMOUNT", "12") + " BLUEFALCON");
    await upload(t, olivia, space.company, "equity-faq.md", base.replace("AMOUNT", "9"));
    await call(t, olivia, "POST", "/v1/knowledge/conflicts/scan");
    expect((await call(t, bea, "GET", "/v1/knowledge/conflicts")).json().conflicts.length).toBeGreaterThan(0);
    const m = await call(t, mal, "GET", "/v1/knowledge/conflicts");
    expect(m.json().conflicts.filter((c: { titleA: string; titleB: string }) => [c.titleA, c.titleB].includes("board-equity.md"))).toEqual([]);
    expect(m.body).not.toMatch(/board-equity|BLUEFALCON/);
    expect((await call(t, olivia, "GET", "/v1/knowledge/conflicts")).body).not.toContain("board-equity");
  });

  it("every retrieval is audited with a query hash and the documents returned", async () => {
    const rows = await t.ctx.db.execute<{ action: string; meta: { queryHash: string; documentIds: string[] } }>(
      (await import("drizzle-orm")).sql`select action, meta from audit where org_id = ${orgId} and action like 'knowledge.%' and meta ? 'queryHash'`);
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ["knowledge.search", "knowledge.answer", "knowledge.mcp.search", "knowledge.memory.recall"]) expect(actions).toContain(a);
    expect(rows.every((r) => /^[0-9a-f]{32}$/.test(r.meta.queryHash))).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/SECRET|BLUEFALCON/);
  });

  it("an offboarded person loses everything at once", async () => {
    expect((await call(t, olivia, "DELETE", `/v1/orgs/current/members/${mal.id}`)).statusCode).toBe(200);
    // Their sessions are revoked by the removal (E6.3): bearer calls are 401; their instance has no org any more (403).
    expect((await call(t, mal, "POST", "/v1/knowledge/search", { query: "per diem" })).statusCode).toBe(401);
    expect((await icall(t, personalToken(t, mal), "POST", "/internal/knowledge/search", { query: "per diem" })).statusCode).toBe(403);
    expect((await mcp(mal, "search", { query: "per diem" })).statusCode).toBe(401);
    expect((await icall(t, scout.token, "POST", "/internal/knowledge/search", { query: "per diem", onBehalfOf: mal.id })).statusCode).toBe(403);
  });
});

// ---- E1.2 connectors: each maps its source ACL so nobody outside it sees the content (and org-visible content never
// reaches guests). Real connectors over small in-memory provider APIs; sources sit in the company Space, so only the
// source key decides.
const jr = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const CID = "11111111-2222-4333-8444-555555555555";
function moreApis(u: URL, init: RequestInit): Response | null {
  const p = decodeURIComponent(u.pathname);
  let m: RegExpExecArray | null;
  if (u.hostname === "api.github.com") {
    const repos: Record<string, object> = {
      "acme/finance-tools": { full_name: "acme/finance-tools", private: true, default_branch: "main", owner: { login: "acme", type: "Organization" } },
      "acme/handbook": { full_name: "acme/handbook", private: false, default_branch: "main", owner: { login: "acme", type: "Organization" } },
    };
    const readme: Record<string, string> = { "acme/finance-tools": "# Finance tools\n\nInvoice reconciler GHPRIVATESECRET settings.", "acme/handbook": "# Handbook\n\nGHPUBLICDOC vacation policy is generous." };
    if ((m = /^\/repos\/([^/]+\/[^/]+)$/.exec(p))) return repos[m[1]!] ? jr(repos[m[1]!]) : jr({}, 404);
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/git\/trees\/main$/.exec(p))) return jr({ sha: `sha-${m[1]}`, tree: [{ path: "README.md", type: "blob", sha: `r-${m[1]}`, size: 50 }] });
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/contents\/README\.md$/.exec(p))) return new Response(readme[m[1]!] ?? "");
    if (p === "/orgs/acme/members") return jr([{ login: "fin-gh" }, { login: "bea-gh" }]);
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/collaborators$/.exec(p))) return jr([{ login: "fin-gh" }]);
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/teams$/.exec(p))) return jr([]);
    return jr({}, 404);
  }
  if (u.hostname === "api.atlassian.com" && p.includes("/ex/confluence/")) {
    if (p.endsWith("/wiki/api/v2/spaces")) return jr({ results: [{ id: "100", key: "ENG", name: "Engineering" }] });
    if (p.endsWith("/wiki/api/v2/spaces/100/pages")) return jr({ results: [
      { id: "1", status: "current", title: "Board prep", spaceId: "100", version: { createdAt: "2026-10-10T00:00:00Z" }, body: { storage: { value: "<p>CONFRESTRICTED merger timeline draft</p>" } } },
      { id: "2", status: "current", title: "Team rituals", spaceId: "100", version: { createdAt: "2026-10-11T00:00:00Z" }, body: { storage: { value: "<p>CONFOPENPAGE standup happens daily</p>" } } },
    ], _links: {} });
    if (p.endsWith("/wiki/api/v2/spaces/100/permissions")) return jr({ results: [{ principal: { type: "group", id: "g-all" }, operation: { key: "read", targetType: "space" } }] });
    if (p.endsWith("/wiki/rest/api/group/by-id")) return jr({ name: "confluence-users" });
    if ((m = /\/content\/(\d+)\/restriction\/byOperation\/read$/.exec(p))) {
      return jr({ restrictions: m[1] === "1" ? { user: { results: [{ accountId: "acc-bea", email: "bea@acme.test" }] }, group: { results: [] } } : { user: { results: [] }, group: { results: [] } } });
    }
    if (/\/pages\/\d+\/ancestors$/.test(p)) return jr({ results: [] });
    if (p.endsWith("/user/bulk")) return jr({ results: [] });
    return jr({}, 404);
  }
  if (u.hostname === "api.atlassian.com" && p.includes("/ex/jira/")) {
    if (p.endsWith("/search/jql")) {
      const user = (id: string, email: string, name: string) => ({ accountId: id, emailAddress: email, displayName: name });
      return jr({ issues: [
        { id: "1", key: "OPS-1", fields: { summary: "Pager rotation", description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "JIRAOPSONLY rotation swaps on Monday" }] }] }, updated: "2026-10-12T00:00:00.000+0000", project: { key: "OPS" }, reporter: user("acc-fran", "fran@acme.test", "Fran") } },
        { id: "2", key: "OPS-2", fields: { summary: "Incident review", description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "JIRASECURELEVEL breach postmortem details" }] }] }, updated: "2026-10-12T01:00:00.000+0000", project: { key: "OPS" }, security: { id: "1", name: "Security" }, reporter: user("acc-bea", "bea@acme.test", "Bea") } },
      ], isLast: true });
    }
    if (p.endsWith("/project/OPS/role")) return jr({ Developers: `https://api.atlassian.com/ex/jira/${CID}/rest/api/3/project/OPS/role/10001` });
    if (p.endsWith("/project/OPS/role/10001")) return jr({ actors: [{ type: "atlassian-user-role-actor", actorUser: { accountId: "acc-fran" } }] });
    if (p.endsWith("/user")) return jr({ emailAddress: u.searchParams.get("accountId") === "acc-fran" ? "fran@acme.test" : null });
    return jr({}, 404);
  }
  if (u.hostname === "api.linear.app") {
    const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, string> };
    if (/^query \{ teams/.test(query)) return jr({ data: { teams: { nodes: [{ id: "t-fin", key: "FIN" }] } } });
    if (query.startsWith("query Issues")) return jr({ data: { issues: { nodes: [{ id: "lin-1", identifier: "FIN-1", title: "Close the books", url: "https://linear.app/acme/issue/FIN-1", updatedAt: "2026-10-12T00:00:00.000Z", team: { id: "t-fin" } }], pageInfo: { hasNextPage: false } } } });
    if (query.startsWith("query Docs")) return jr({ data: { documents: { nodes: [], pageInfo: { hasNextPage: false } } } });
    if (query.startsWith("query Members")) return jr({ data: { team: { members: { nodes: variables.id === "t-fin" ? [{ email: "fin@acme.test", active: true }] : [] } } } });
    if (query.startsWith("query I(")) return jr({ data: { issue: { identifier: "FIN-1", title: "Close the books", description: "LINEARFINONLY month end accrual checklist", comments: { nodes: [] } } } });
    return jr({ errors: [{ message: "unknown" }] });
  }
  if (u.hostname === "www.acme.test") {
    if (p === "/robots.txt") return new Response("User-agent: *\nDisallow: /internal\n", { status: 200 });
    if (p === "/about") return new Response("<html><head><title>About Acme</title></head><body><p>WEBPUBLICPAGE robots for warehouses</p></body></html>", { headers: { "content-type": "text/html" } });
    if (p === "/internal/plan") return new Response("<p>WEBDISALLOWED</p>", { headers: { "content-type": "text/html" } });
    return new Response("nope", { status: 404 });
  }
  return null;
}

describe("E1.2 connectors: zero leaks per provider", { timeout: 120_000 }, () => {
  const MARKERS = {
    GHPRIVATESECRET: "invoice reconciler settings", GHPUBLICDOC: "vacation policy generous", CONFRESTRICTED: "merger timeline draft",
    CONFOPENPAGE: "standup happens daily", JIRAOPSONLY: "pager rotation swaps Monday", JIRASECURELEVEL: "breach postmortem details",
    LINEARFINONLY: "month end accrual checklist", WEBPUBLICPAGE: "robots for warehouses", WEBDISALLOWED: "internal plan",
  } as const;
  type M = keyof typeof MARKERS;
  async function sees(who: Who, m: M) {
    const q = MARKERS[m];
    const bodies = [
      (await call(t, who, "POST", "/v1/knowledge/search", { query: q, limit: 25 })).body,
      (await call(t, who, "POST", "/v1/knowledge/answer", { question: q })).body,
      (await mcp(who, "search", { query: q, limit: 25 })).body,
    ].join("\n");
    return bodies.includes(m);
  }

  beforeAll(async () => {
    const base = drive.fetch;
    kdeps(t.ctx).connectorFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => moreApis(new URL(String(input)), init) ?? base(input, init)) as typeof fetch;
    kdeps(t.ctx).connectors = {};
    const add = async (provider: string, config: Record<string, unknown>) => {
      const [s] = await t.ctx.db.insert(sources).values({ orgId, spaceId: space.company!, provider, connectionRef: provider === "web" ? null : "org:x", config, createdBy: olivia.id }).returning();
      const r = await syncSource(t.ctx, s!.id);
      expect(r.errors, provider).toBe(0);
      return r;
    };
    expect((await add("github", { repos: ["acme/finance-tools", "acme/handbook"], memberEmails: { "fin-gh": "fin@acme.test" } })).indexed).toBe(2);
    expect((await add("confluence", { cloudId: CID, spaceKeys: ["ENG"] })).indexed).toBe(2);
    expect((await add("jira", { cloudId: CID, projectKeys: ["OPS"] })).indexed).toBe(2);
    expect((await add("linear", { teamIds: ["FIN"] })).indexed).toBe(1);
    expect((await add("web", { urls: ["https://www.acme.test/about", "https://www.acme.test/internal/plan", "https://evil.test/x"] })).indexed).toBe(1);
  });

  // Per provider: who must see which marker (everyone else listed must not).
  const people = () => ({ fin, fran, bea, olivia, gus });
  async function check(cases: Array<[M, Array<keyof ReturnType<typeof people>>]>) {
    for (const [m, allowed] of cases) for (const [name, who] of Object.entries(people())) expect(await sees(who, m), `${name} / ${m}`).toBe(allowed.includes(name as never));
  }
  const staff = ["fin", "fran", "bea", "olivia"] as const;
  it("GitHub: private repo → collaborators mapped by email only; public repo → org-visible, never guests", () =>
    check([["GHPRIVATESECRET", ["fin"]], ["GHPUBLICDOC", [...staff]]]));
  it("Confluence: a restricted page → exactly the restricted people, even in an org-wide space", () =>
    check([["CONFRESTRICTED", ["bea"]], ["CONFOPENPAGE", [...staff]]]));
  it("Jira: project role members; a security level narrows to reporter/assignee", () =>
    check([["JIRAOPSONLY", ["fran"]], ["JIRASECURELEVEL", ["bea"]]]));
  it("Linear: team members only", () => check([["LINEARFINONLY", ["fin"]]]));
  it("Web: public pages are org-visible; robots-disallowed and off-domain pages are never fetched", () =>
    check([["WEBPUBLICPAGE", [...staff]], ["WEBDISALLOWED", []]]));

  it("BE-14: runs liveRecheck in parallel across confidential docs with batched source lookup", async () => {
    const prevConnectors = kdeps(t.ctx).connectors;
    let maxInFlight = 0;
    let inFlight = 0;
    let recheckCalls = 0;
    const docs = Array.from({ length: 5 }, (_, i) => ({
      externalId: `par-${i}`,
      title: `Confidential Policy ${i}`,
      updatedAt: new Date("2026-10-16T10:00:00Z"),
    }));
    kdeps(t.ctx).connectors = {
      ...prevConnectors,
      slack: () => ({
        provider: "slack",
        listChanges: async () => ({ items: docs, cursor: {}, more: false }),
        fetch: async (it) => ({ text: `PARALLELMARKER confidential budget memo ${it.externalId}` }),
        acl: async () => ({ publicInOrg: false, users: ["fin@acme.test"], groups: [] }),
        recheck: async () => {
          recheckCalls++;
          inFlight++;
          if (inFlight > maxInFlight) maxInFlight = inFlight;
          await new Promise((r) => setTimeout(r, 60));
          inFlight--;
          return true;
        },
      }),
    };
    try {
      const [s1] = await t.ctx.db.insert(sources).values({ orgId, spaceId: space.finance, provider: "slack", connectionRef: "org:p1", config: { channelIds: ["P1"] }, createdBy: fin.id }).returning();
      await syncSource(t.ctx, s1!.id);
      const t0 = Date.now();
      const res = await call(t, fin, "POST", "/v1/knowledge/search", { query: "PARALLELMARKER confidential budget memo", limit: 10 });
      const elapsed = Date.now() - t0;
      expect(res.statusCode).toBe(200);
      expect(res.json().results.length).toBeGreaterThanOrEqual(5);
      expect(recheckCalls).toBeGreaterThanOrEqual(5);
      expect(maxInFlight).toBeGreaterThanOrEqual(2);
      expect(elapsed).toBeLessThan(250);
    } finally {
      kdeps(t.ctx).connectors = prevConnectors;
    }
  });
});

async function search(who: Who, query: string, spaceIds?: string[]) {
  return (await call(t, who, "POST", "/v1/knowledge/search", { query, limit: 25, ...(spaceIds ? { spaceIds } : {}) })).body;
}
