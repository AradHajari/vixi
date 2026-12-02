// Vixi AI for Work E1: spaces, sources, ingest, search, answers, access requests, verified answers, gaps, conflicts,
// memories, offboarding handoff, internal endpoints (python client shapes) and the BullMQ queue.
import { strToU8, zipSync } from "fflate";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, chunks, conflicts, documents, memories, orgs, sources } from "../src/db/schema";
import { conflictNote, type SourceRef } from "../src/services/knowledge/answer";
import { FakeEmbedder, FakeLlm } from "../src/services/knowledge";
import { kdeps } from "../src/services/knowledge/deps";
import { BullKnowledgeQueue } from "../src/services/knowledge/queue";
import { syncSource } from "../src/services/knowledge/ingest";
import { FakeDrive } from "./fake-drive";
import { REDIS_URL, type TestApp } from "./helpers";
import { addAgent, addGroup, addPerson, call, createSpace, driveSource, icall, kApp, personalToken, setupOrg, upload, type Who } from "./knowledge-helpers";

let t: TestApp;
let llm: FakeLlm;
let embedder: FakeEmbedder;
const drive = new FakeDrive();
let owner: Who; let ana: Who; let ben: Who; let cat: Who;
let orgId: string;
let companySpace: string;
let salesSpace: string;
let salesGroup: string;

beforeAll(async () => {
  ({ t, llm, embedder } = await kApp({ knowledge: { connectorFetch: drive.fetch } }));
  ({ owner, orgId } = await setupOrg(t));
  ana = await addPerson(t, orgId, "ana@acme.test");
  ben = await addPerson(t, orgId, "ben@acme.test");
  cat = await addPerson(t, orgId, "cat@acme.test");
  salesGroup = await addGroup(t, orgId, "Sales", [ana.id, ben.id], "sales@acme.test");
  const spaces = (await call(t, owner, "GET", "/v1/spaces")).json().spaces as Array<{ id: string; kind: string }>;
  companySpace = spaces.find((s) => s.kind === "company")!.id;
});
afterAll(async () => { await t?.close(); });

const HANDBOOK = `# Employee handbook

## Travel

Travel per diem is 90 dollars per day for meals. Book flights through Navan at least two weeks ahead.

## Time off

Everyone gets 25 days of paid vacation each year. Ask your manager in Slack before booking.`;

describe("migration 0011", () => {
  it("creates the knowledge tables with hnsw, gin and a generated tsvector", async () => {
    const idx = await t.ctx.db.execute<{ indexname: string; indexdef: string }>(sql`select indexname, indexdef from pg_indexes where tablename in ('chunks', 'memories')`);
    const defs = Object.fromEntries(idx.map((r) => [r.indexname, r.indexdef]));
    expect(defs.chunks_embedding_hnsw).toMatch(/USING hnsw \(embedding vector_cosine_ops\)/);
    expect(defs.chunks_tsv_gin).toMatch(/USING gin \(tsv\)/);
    expect(defs.chunks_acl_users_gin).toMatch(/gin \(acl_users\)/);
    expect(defs.chunks_acl_groups_gin).toMatch(/gin \(acl_groups\)/);
    const [col] = await t.ctx.db.execute<{ is_generated: string }>(sql`select is_generated from information_schema.columns where table_name = 'chunks' and column_name = 'tsv'`);
    expect(col!.is_generated).toBe("ALWAYS");
  });
});

describe("spaces", () => {
  it("creates team Spaces, lists only the caller's, and refuses discoverable restricted Spaces", async () => {
    const s = await createSpace(t, ana, { name: "Sales", kind: "team", members: [{ principalType: "group", principalId: salesGroup, role: "editor" }] });
    salesSpace = s.id;
    expect(s).toMatchObject({ kind: "team", role: "owner", discoverable: true, classification: "internal" });
    const benSpaces = (await call(t, ben, "GET", "/v1/spaces")).json().spaces as Array<{ id: string; role: string }>;
    expect(benSpaces.find((x) => x.id === salesSpace)?.role).toBe("editor");
    const catSpaces = (await call(t, cat, "GET", "/v1/spaces")).json().spaces as Array<{ id: string; kind: string }>;
    expect(catSpaces.map((x) => x.id)).not.toContain(salesSpace);
    expect(catSpaces.map((x) => x.kind).sort()).toEqual(["company", "personal"]);
    expect((await call(t, owner, "POST", "/v1/spaces", { name: "Board", kind: "restricted", discoverable: true })).statusCode).toBe(400);
    expect((await call(t, ana, "POST", "/v1/spaces", { name: "All", kind: "company" })).statusCode).toBe(403);
    const r = await createSpace(t, owner, { name: "Board", kind: "restricted" });
    expect(r).toMatchObject({ discoverable: false, classification: "restricted" });
  });

  it("PATCH and PUT members need a Space owner; members must be in the org", async () => {
    expect((await call(t, ben, "PATCH", `/v1/spaces/${salesSpace}`, { name: "Sales team" })).statusCode).toBe(403);
    expect((await call(t, cat, "PATCH", `/v1/spaces/${salesSpace}`, { name: "x" })).statusCode).toBe(404);
    const ok = await call(t, ana, "PATCH", `/v1/spaces/${salesSpace}`, { description: "Playbooks and pricing" });
    expect(ok.statusCode, ok.body).toBe(200);
    const bad = await call(t, ana, "PUT", `/v1/spaces/${salesSpace}/members`, { members: [{ principalType: "user", principalId: "00000000-0000-4000-8000-000000000000", role: "owner" }] });
    expect(bad.statusCode).toBe(400);
    const noOwner = await call(t, ana, "PUT", `/v1/spaces/${salesSpace}/members`, { members: [{ principalType: "group", principalId: salesGroup, role: "editor" }] });
    expect(noOwner.statusCode).toBe(400);
  });
});

describe("uploads, ingest and search", () => {
  let handbookId: string;
  it("extracts, chunks with headings, embeds and indexes an upload; the raw file stays retrievable", async () => {
    const before = await t.ctx.db.select({ n: sql<number>`count(*)::int` }).from(chunks);
    const r = await upload(t, owner, companySpace, "handbook.md", HANDBOOK);
    handbookId = r.document.id;
    expect(r.document.indexed).toBe(true);
    const cs = await t.ctx.db.select().from(chunks).where(eq(chunks.documentId, handbookId));
    expect(cs.length).toBeGreaterThanOrEqual(2);
    expect(cs.map((c) => c.heading)).toEqual(expect.arrayContaining(["Employee handbook > Travel", "Employee handbook > Time off"]));
    expect(cs[0]!.aclPublicInOrg).toBe(true);
    expect(cs[0]!.embedding).toHaveLength(1024);
    expect((await t.ctx.db.select({ n: sql<number>`count(*)::int` }).from(chunks))[0]!.n).toBeGreaterThan(before[0]!.n);
    const file = await call(t, cat, "GET", `/v1/knowledge/documents/${handbookId}/file`);
    expect(file.statusCode).toBe(200);
    expect(file.body).toContain("Travel per diem");
  });

  it("re-ingesting unchanged content is a no-op (content_hash), so nothing is re-embedded", async () => {
    let embeds = 0;
    const orig = embedder.embed.bind(embedder);
    kdeps(t.ctx).embedder = { dims: 1024, model: "spy", embed: async (x) => { embeds += x.length; return orig(x); } };
    try {
      const { ingestDocument } = await import("../src/services/knowledge/ingest");
      expect(await ingestDocument(t.ctx, handbookId)).toBe("unchanged");
      expect(embeds).toBe(0);
    } finally { kdeps(t.ctx).embedder = embedder; }
  });

  it("hybrid search finds by keywords and by meaning, with the contract's result shape, and audits it", async () => {
    const res = await call(t, cat, "POST", "/v1/knowledge/search", { query: "how many vacation days do we get" });
    expect(res.statusCode, res.body).toBe(200);
    const results = res.json().results as Array<Record<string, unknown>>;
    expect(results[0]).toMatchObject({ documentId: handbookId, title: "handbook.md", space: "Acme", owner: "Olivia", classification: "internal" });
    expect(String(results[0]!.snippet)).toContain("25 days");
    expect(Object.keys(results[0]!).sort()).toEqual(["chunkId", "classification", "documentId", "owner", "score", "snippet", "space", "spaceId", "title", "updatedAt", "url"]);
    const [a] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "knowledge.search"), eq(audit.userId, cat.id)));
    expect(a!.meta).toMatchObject({ documentIds: [handbookId], channel: "web" });
    expect((a!.meta as { queryHash: string }).queryHash).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(a!.meta)).not.toContain("vacation");
  });

  it("extracts DOCX, XLSX, HTML, CSV and PDF uploads", async () => {
    const docx = zipSync({ "word/document.xml": strToU8(`<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Refund policy</w:t></w:r></w:p><w:p><w:r><w:t>Refunds are issued within 14 days of a request.</w:t></w:r></w:p></w:body></w:document>`) });
    const xlsx = zipSync({
      "xl/workbook.xml": strToU8(`<workbook><sheets><sheet name="Quotas" sheetId="1" r:id="rId1"/></sheets></workbook>`),
      "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>`),
      "xl/sharedStrings.xml": strToU8(`<sst><si><t>Region</t></si><si><t>Quota</t></si><si><t>EMEA</t></si></sst>`),
      "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>480000</v></c></row></sheetData></worksheet>`),
    });
    const cases: Array<[string, Uint8Array | string, string]> = [
      ["refunds.docx", docx, "Refunds are issued within 14 days"],
      ["quotas.xlsx", xlsx, "EMEA | 480000"],
      ["oncall.html", "<html><head><style>x{}</style></head><body><h2>Oncall</h2><p>Page the primary &amp; then the secondary.</p></body></html>", "Page the primary & then the secondary"],
      ["regions.csv", "region,owner\nAPAC,Lin", "APAC | Lin"],
      ["security.pdf", minimalPdf("Security reviews happen every quarter"), "Security reviews happen every quarter"],
    ];
    for (const [name, content, expected] of cases) {
      const r = await upload(t, ana, salesSpace, name, content);
      expect(r.document.indexed, name).toBe(true);
      const cs = await t.ctx.db.select({ text: chunks.text, heading: chunks.heading }).from(chunks).where(eq(chunks.documentId, r.document.id));
      expect(cs.map((c) => c.text).join("\n"), name).toContain(expected);
    }
    const [h] = await t.ctx.db.select({ heading: chunks.heading }).from(chunks).innerJoin(documents, eq(documents.id, chunks.documentId)).where(eq(documents.title, "refunds.docx"));
    expect(h!.heading).toBe("Refund policy");
    expect((await call(t, ana, "POST", `/v1/spaces/${salesSpace}/files`, { name: "x.exe", contentBase64: "AAAA" })).statusCode).toBe(400);
    // TST-ent-022: garbage isn't "decoded" and indexed; a path in the name is only a label
    const bad = await call(t, ana, "POST", `/v1/spaces/${salesSpace}/files`, { name: "x.txt", contentBase64: "not base64 !!! <>" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toMatch(/base64/);
    const trav = await upload(t, ana, salesSpace, "../../etc/passwd.txt", "hello traversal");
    const [td] = await t.ctx.db.select({ title: documents.title }).from(documents).where(eq(documents.id, trav.document.id));
    expect(td!.title).toBe("passwd.txt");
  });

  it("uploads inherit the Space audience, and changing members re-ACLs them", async () => {
    const r = await upload(t, ana, salesSpace, "playbook.md", "# Sales playbook\n\nDiscount approvals above 20 percent need the VP of sales.");
    const q = { query: "discount approvals VP" };
    expect((await call(t, ben, "POST", "/v1/knowledge/search", q)).json().results[0]?.documentId).toBe(r.document.id);
    expect((await call(t, cat, "POST", "/v1/knowledge/search", q)).json().results.map((x: { documentId: string }) => x.documentId)).not.toContain(r.document.id);
    const put = await call(t, ana, "PUT", `/v1/spaces/${salesSpace}/members`, { members: [
      { principalType: "user", principalId: ana.id, role: "owner" }, { principalType: "group", principalId: salesGroup, role: "editor" }, { principalType: "user", principalId: cat.id, role: "reader" },
    ] });
    expect(put.statusCode, put.body).toBe(200);
    const [d] = await t.ctx.db.select().from(documents).where(eq(documents.id, r.document.id));
    expect(d!.aclUsers).toEqual(expect.arrayContaining([ana.id, cat.id]));
    expect((await call(t, cat, "POST", "/v1/knowledge/search", q)).json().results[0]?.documentId).toBe(r.document.id);
    // Back to the group only.
    await call(t, ana, "PUT", `/v1/spaces/${salesSpace}/members`, { members: [{ principalType: "user", principalId: ana.id, role: "owner" }, { principalType: "group", principalId: salesGroup, role: "editor" }] });
    expect((await call(t, cat, "POST", "/v1/knowledge/search", q)).json().results.map((x: { documentId: string }) => x.documentId)).not.toContain(r.document.id);
  });

  it("deletes uploads (chunks and blob go)", async () => {
    const r = await upload(t, ana, salesSpace, "old.txt", "Obsolete pricing for 2019.");
    expect((await call(t, cat, "DELETE", `/v1/knowledge/documents/${r.document.id}`)).statusCode).toBe(404);
    expect((await call(t, ana, "DELETE", `/v1/knowledge/documents/${r.document.id}`)).statusCode).toBe(204);
    expect(await t.ctx.db.select().from(chunks).where(eq(chunks.documentId, r.document.id))).toHaveLength(0);
    expect((await call(t, ana, "GET", `/v1/knowledge/documents/${r.document.id}/file`)).statusCode).toBe(404);
  });
});

describe("sources", () => {
  let srcId: string;
  it("validates providers, connections and config", async () => {
    expect((await call(t, ana, "POST", `/v1/spaces/${salesSpace}/sources`, { provider: "confluence", config: {} })).statusCode).toBe(400);
    expect((await call(t, ana, "POST", `/v1/spaces/${salesSpace}/sources`, { provider: "drive", connectionRef: "user:google", config: { folderIds: ["f1"] } })).statusCode).toBe(400);
    expect((await call(t, ana, "POST", `/v1/spaces/${salesSpace}/sources`, { provider: "drive", connectionRef: "org:00000000-0000-4000-8000-000000000000", config: { folderIds: ["f1"] } })).statusCode).toBe(403);
    expect((await call(t, owner, "POST", `/v1/spaces/${companySpace}/sources`, { provider: "drive", connectionRef: "org:x", config: {} })).statusCode).toBe(400);
  });

  it("syncs a Drive folder: crawl, then changes (edits, ACL changes, deletes, moves out of scope)", async () => {
    drive.add({ id: "doc-plan", name: "2027 plan", parents: ["fold-1"], owners: [{ emailAddress: "olivia@acme.test" }], content: "The 2027 plan focuses on enterprise customers in Europe.",
      permissions: [{ type: "domain", role: "reader", domain: "acme.test" }] });
    drive.add({ id: "doc-sec", name: "Pricing notes", parents: ["fold-1"], content: "Enterprise pricing starts at 40 dollars per seat.",
      permissions: [{ type: "group", role: "reader", emailAddress: "sales@acme.test" }, { type: "user", role: "owner", emailAddress: "ana@acme.test" }] });
    const s = await driveSource(t, owner, orgId, companySpace, { folderIds: ["fold-1"] });
    srcId = s.id;
    const [row] = await t.ctx.db.select().from(sources).where(eq(sources.id, srcId));
    expect(row).toMatchObject({ status: "idle", error: null });
    expect(row!.syncCursor).toMatchObject({ pageToken: "2", folders: ["fold-1"] });
    const docs = await t.ctx.db.select().from(documents).where(eq(documents.sourceId, srcId));
    expect(docs.map((d) => d.title).sort()).toEqual(["2027 plan", "Pricing notes"]);
    const sec = docs.find((d) => d.externalId === "doc-sec")!;
    expect(sec).toMatchObject({ aclPublicInOrg: false, aclGroups: [salesGroup], aclUsers: [ana.id] });
    expect(docs.find((d) => d.externalId === "doc-plan")).toMatchObject({ aclPublicInOrg: true, ownerId: owner.id });
    // Ben (Sales group) sees the pricing notes in the company Space; Cat doesn't.
    expect((await call(t, ben, "POST", "/v1/knowledge/search", { query: "enterprise pricing per seat" })).json().results.map((x: { documentId: string }) => x.documentId)).toContain(sec.id);
    expect((await call(t, cat, "POST", "/v1/knowledge/search", { query: "enterprise pricing per seat" })).json().results.map((x: { documentId: string }) => x.documentId)).not.toContain(sec.id);

    // Edit + share with Cat + new file in a subfolder + delete the plan.
    drive.update("doc-sec", { content: "Enterprise pricing starts at 45 dollars per seat.", permissions: [...drive.files.get("doc-sec")!.permissions, { type: "user", role: "reader", emailAddress: "cat@acme.test" }] });
    drive.add({ id: "fold-2", name: "Sub", mimeType: "application/vnd.google-apps.folder", parents: ["fold-1"] });
    drive.add({ id: "doc-sub", name: "Sub doc", parents: ["fold-2"], content: "Subfolder content about onboarding buddies.", permissions: [{ type: "anyone", role: "reader" }] });
    drive.update("doc-plan", { trashed: true });
    drive.add({ id: "doc-out", name: "Elsewhere", parents: ["other-folder"], content: "Not in scope.", permissions: [{ type: "anyone", role: "reader" }] });
    const res = await syncSource(t.ctx, srcId);
    expect(res).toMatchObject({ indexed: 2, deleted: 1, errors: 0 });
    const after = await t.ctx.db.select().from(documents).where(eq(documents.sourceId, srcId));
    expect(after.find((d) => d.externalId === "doc-plan")!.deletedAt).toBeTruthy();
    expect(after.find((d) => d.externalId === "doc-out")).toBeUndefined();
    expect(after.find((d) => d.externalId === "doc-sub")).toBeTruthy();
    const sec2 = after.find((d) => d.externalId === "doc-sec")!;
    expect(sec2.aclUsers).toEqual(expect.arrayContaining([cat.id]));
    const catRes = (await call(t, cat, "POST", "/v1/knowledge/search", { query: "enterprise pricing per seat" })).json().results as Array<{ documentId: string; snippet: string }>;
    expect(catRes.find((x) => x.documentId === sec.id)?.snippet).toContain("45 dollars");
    // A second sync with no changes is a no-op.
    expect(await syncSource(t.ctx, srcId)).toMatchObject({ indexed: 0, deleted: 0, errors: 0 });
  });

  it("POST /sources/:id/sync and DELETE /sources/:id", async () => {
    expect((await call(t, cat, "POST", `/v1/sources/${srcId}/sync`)).statusCode).toBe(403);
    const r = await call(t, owner, "POST", `/v1/sources/${srcId}/sync`);
    expect(r.statusCode, r.body).toBe(202);
    const list = (await call(t, owner, "GET", `/v1/spaces/${companySpace}/sources`)).json().sources as Array<{ id: string; documents: number }>;
    expect(list.find((s) => s.id === srcId)!.documents).toBe(2);
  });
});

describe("answers", () => {
  it("answers with strict [n] citations and a confidence; invented citation numbers are dropped", async () => {
    const res = await call(t, cat, "POST", "/v1/knowledge/answer", { question: "What is the travel per diem for meals?" });
    expect(res.statusCode, res.body).toBe(200);
    const a = res.json();
    const cite = a.citations.find((c: { title: string }) => c.title === "handbook.md");
    expect(cite).toMatchObject({ title: "handbook.md", owner: "Olivia", space: "Acme", classification: "internal" });
    expect(a.answer_md).toContain(`Travel per diem is 90 dollars per day for meals [${cite.n}]`);
    expect(a.citations).toHaveLength(1);
    expect(a.confidence).toBeGreaterThanOrEqual(0.5);
    const [au] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "knowledge.answer"), eq(audit.userId, cat.id)));
    expect(au!.meta).toMatchObject({ citations: 1, confident: true, documentIds: [cite.documentId] });
    expect(a.gapId).toBeUndefined();
    const llm2 = llm;
    const prompt = llm2.calls.at(-1)!.messages[0]!.content;
    expect(prompt).toContain("<question>What is the travel per diem for meals?</question>");
    expect(llm2.calls.at(-1)!.system).toMatch(/cite its source number/);
  });

  it("strips citations to sources that don't exist", async () => {
    const { parseAnswer } = await import("../src/services/knowledge/answer");
    expect(parseAnswer("Fact one [1]. Fact two [7]. Both [1, 9].\nCONFIDENCE: 0.7", 2)).toEqual({ text: "Fact one [1]. Fact two. Both [1].", cited: [1], confidence: 0.7 });
    // seen live on staging: on the answer's own line, with the scale copied after it
    expect(parseAnswer("The codename is HERON-3F4018. [1] CONFIDENCE: 1.0 (0 = no support in the sources, 1 = fully and directly supported)", 1))
      .toEqual({ text: "The codename is HERON-3F4018. [1]", cited: [1], confidence: 1 });
    expect(parseAnswer("Yes [1].\n\n**CONFIDENCE: 0.9**", 1)).toEqual({ text: "Yes [1].", cited: [1], confidence: 0.9 });
  });

  it("no good answer → says so, low confidence, and records a knowledge gap (deduplicated)", async () => {
    const q = { question: "What is our parental leave policy in Japan?" };
    const a = (await call(t, cat, "POST", "/v1/knowledge/answer", q)).json();
    expect(a.confidence).toBeLessThan(0.5);
    expect(a.citations).toEqual([]);
    expect(a.gapId).toBeTruthy();
    const b = (await call(t, ben, "POST", "/v1/knowledge/answer", q)).json();
    expect(b.gapId).toBe(a.gapId);
    const gaps = (await call(t, owner, "GET", "/v1/knowledge/gaps")).json().gaps as Array<{ id: string; count: number }>;
    expect(gaps.find((g) => g.id === a.gapId)?.count).toBe(2);
    // Members see the gaps they asked; others don't.
    expect((await call(t, ana, "GET", "/v1/knowledge/gaps")).json().gaps.map((g: { id: string }) => g.id)).not.toContain(a.gapId);
  });

  it("TST-WORK-009: a made-up spaceId answers like any space the asker can't use (no 500)", async () => {
    const r = await call(t, cat, "POST", "/v1/knowledge/answer", { question: "What is our parental leave policy in Mars?", spaceIds: ["00000000-0000-4000-8000-000000000001"] });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().citations).toEqual([]);
  });

  it("returns 501 without a model proxy", async () => {
    const saved = kdeps(t.ctx).llm;
    kdeps(t.ctx).llm = null;
    try { expect((await call(t, cat, "POST", "/v1/knowledge/answer", { question: "per diem?" })).statusCode).toBe(501); }
    finally { kdeps(t.ctx).llm = saved; }
  });
});

describe("verified answers and gap drafts", () => {
  let gapId: string;
  it("drafts a gap answer from related Slack threads for the owner, who verifies it; later answers prefer it", async () => {
    // A Slack-like source in the Sales Space (fake connector: one channel-day document).
    kdeps(t.ctx).connectors = { slack: () => ({
      provider: "slack",
      listChanges: async () => ({ items: [{ externalId: "C1:2026-10-10", title: "#sales — 2026-10-10", updatedAt: new Date("2026-10-10T12:00:00Z") }], cursor: { done: true }, more: false }),
      fetch: async () => ({ text: "Ana (10:00): For the Globex renewal we agreed a 12 percent multi-year discount.\nBen (10:05): Approved by the VP." }),
      acl: async () => ({ publicInOrg: false, users: ["ana@acme.test", "ben@acme.test"], groups: [] }),
      recheck: async () => null,
    }) };
    await t.ctx.db.insert(sources).values({ orgId, spaceId: salesSpace, provider: "slack", connectionRef: "org:x", config: { channelIds: ["C1"] }, createdBy: ana.id });
    const [src] = await t.ctx.db.select().from(sources).where(and(eq(sources.spaceId, salesSpace), eq(sources.provider, "slack")));
    await syncSource(t.ctx, src!.id);
    // The fake model finds one matching term in the Slack chunk → low confidence → a gap in the Sales Space.
    const asked = (await call(t, ben, "POST", "/v1/knowledge/answer", { question: "Globex terms?", spaceIds: [salesSpace] })).json();
    expect(asked.confidence).toBeLessThan(0.5);
    gapId = asked.gapId;
    expect(gapId).toBeTruthy();
    expect((await call(t, cat, "POST", `/v1/knowledge/gaps/${gapId}/draft`)).statusCode).toBe(403);
    const d = await call(t, ana, "POST", `/v1/knowledge/gaps/${gapId}/draft`);
    expect(d.statusCode, d.body).toBe(201);
    const draft = d.json();
    expect(draft).toMatchObject({ status: "draft", spaceId: salesSpace });
    expect(draft.answer_md).toContain("12 percent");
    expect(draft.citations[0].documentId).toBeTruthy();
    expect((await call(t, ana, "GET", "/v1/knowledge/gaps")).json().gaps.find((g: { id: string }) => g.id === gapId).status).toBe("drafted");
    const v = await call(t, ana, "POST", `/v1/knowledge/answers/${draft.id}/verify`, {});
    expect(v.statusCode, v.body).toBe(200);
    expect(v.json()).toMatchObject({ status: "verified", verifiedBy: ana.id });
    expect(v.json().reviewAt).toBeTruthy();
    expect((await call(t, ana, "GET", "/v1/knowledge/gaps")).json().gaps.find((g: { id: string }) => g.id === gapId).status).toBe("closed");
    // Same question → the verified answer, no model call.
    const n = llm.calls.length;
    const again = (await call(t, ben, "POST", "/v1/knowledge/answer", { question: draft.question })).json();
    expect(again.verifiedAnswerId).toBe(draft.id);
    expect(again.confidence).toBe(0.95);
    expect(llm.calls.length).toBe(n);
    // Cat can't read the Slack thread, so she never gets that verified answer.
    const catA = (await call(t, cat, "POST", "/v1/knowledge/answer", { question: draft.question })).json();
    expect(catA.verifiedAnswerId).toBeUndefined();
    expect(JSON.stringify(catA)).not.toContain("12 percent");
    expect((await call(t, cat, "GET", "/v1/knowledge/answers")).json().answers.map((x: { id: string }) => x.id)).not.toContain(draft.id);
    kdeps(t.ctx).connectors = undefined;
  });

  it("saving answers: readers save drafts citing what they can open; only owners/editors verify", async () => {
    const [hb] = await t.ctx.db.select().from(documents).where(eq(documents.title, "handbook.md"));
    const saved = await call(t, cat, "POST", "/v1/knowledge/answers", { question: "Per diem?", answer_md: "90 dollars [1].", spaceId: companySpace, citations: [{ n: 1, documentId: hb!.id }] });
    expect(saved.statusCode, saved.body).toBe(201);
    expect((await call(t, cat, "POST", `/v1/knowledge/answers/${saved.json().id}/verify`, {})).statusCode).toBe(403);
    const [sec] = await t.ctx.db.select().from(documents).where(eq(documents.externalId, "doc-sec"));
    void sec;
    const [salesDoc] = await t.ctx.db.select().from(documents).where(eq(documents.title, "playbook.md"));
    const leak = await call(t, cat, "POST", "/v1/knowledge/answers", { question: "x", answer_md: "y [1]", spaceId: companySpace, citations: [{ n: 1, documentId: salesDoc!.id }] });
    expect(leak.statusCode).toBe(403);
  });
});

describe("access requests", () => {
  it("restricted hint → request → owner approves → shared in Drive and mirrored", async () => {
    drive.add({ id: "doc-comp", name: "Comp plan", parents: ["fold-1"], owners: [{ emailAddress: "ana@acme.test" }], content: "Commission accelerators kick in at 120 percent of quota.",
      permissions: [{ type: "user", role: "owner", emailAddress: "ana@acme.test" }] });
    const [src] = await t.ctx.db.select().from(sources).where(and(eq(sources.spaceId, companySpace), eq(sources.provider, "drive")));
    await syncSource(t.ctx, src!.id);
    const [doc] = await t.ctx.db.select().from(documents).where(eq(documents.externalId, "doc-comp"));
    const a = (await call(t, cat, "POST", "/v1/knowledge/answer", { question: "When do commission accelerators kick in?" })).json();
    expect(a.restrictedHints).toEqual([{ documentTitleRedacted: true, ownerName: "Ana", ownerId: ana.id, documentId: doc!.id }]);
    expect(JSON.stringify(a)).not.toMatch(/120 percent|Comp plan/);
    const r = await call(t, cat, "POST", "/v1/knowledge/access-requests", { documentId: doc!.id, reason: "Building the sales deck" });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toMatchObject({ status: "pending", ownerId: ana.id });
    const dup = await call(t, cat, "POST", "/v1/knowledge/access-requests", { documentId: doc!.id, reason: "again" });
    expect(dup.json().id).toBe(r.json().id);
    const inbox = (await call(t, ana, "GET", "/v1/knowledge/access-requests")).json();
    expect(inbox.toDecide[0]).toMatchObject({ id: r.json().id, documentTitle: "Comp plan", requesterName: "Cat" });
    expect((await call(t, ben, "POST", `/v1/knowledge/access-requests/${r.json().id}/decide`, { approve: true })).statusCode).toBe(403);
    const d = await call(t, ana, "POST", `/v1/knowledge/access-requests/${r.json().id}/decide`, { approve: true });
    expect(d.statusCode, d.body).toBe(200);
    expect(d.json()).toMatchObject({ status: "approved", sharedInSource: true, needsSpaceAccess: false });
    expect(drive.files.get("doc-comp")!.permissions).toEqual(expect.arrayContaining([expect.objectContaining({ type: "user", emailAddress: "cat@acme.test" })]));
    expect((await call(t, cat, "POST", "/v1/knowledge/search", { query: "commission accelerators quota" })).json().results[0]?.documentId).toBe(doc!.id);
    expect((await call(t, ana, "POST", `/v1/knowledge/access-requests/${r.json().id}/decide`, { approve: false })).statusCode).toBe(409);
    expect((await call(t, cat, "POST", "/v1/knowledge/access-requests", { documentId: doc!.id, reason: "x" })).statusCode).toBe(409);
  });
});

describe("conflicts", () => {
  it("finds near-duplicate passages with different figures (model-confirmed) and lists them to people who can read both", async () => {
    const base = "Expense policy for client dinners: employees may spend up to LIMIT dollars per person including tax and tip, receipts are required in Navan within five business days, and alcohol is reimbursed only with a client present.";
    await upload(t, owner, companySpace, "expenses-2025.md", base.replace("LIMIT", "75"));
    await upload(t, owner, companySpace, "expenses-2026.md", base.replace("LIMIT", "90"));
    const r = await call(t, owner, "POST", "/v1/knowledge/conflicts/scan");
    expect(r.statusCode, r.body).toBe(200);
    const list = (await call(t, cat, "GET", "/v1/knowledge/conflicts")).json().conflicts as Array<{ titleA: string; titleB: string; summary: string }>;
    const c = list.find((x) => [x.titleA, x.titleB].sort().join() === "expenses-2025.md,expenses-2026.md");
    expect(c?.summary).toMatch(/different figures/);
    expect(llm.calls.some((x) => x.task === "conflict")).toBe(true);
    expect((await call(t, cat, "POST", "/v1/knowledge/conflicts/scan")).statusCode).toBe(403);
  });

  it("an answer's conflict note only comes from a conflict involving what it cites", async () => {
    const hb = (await upload(t, owner, companySpace, "handbook-cn.md", "Budgets are owned by Finance. Laptops arrive in 3 working days.")).document.id;
    const lap = (await upload(t, owner, companySpace, "laptop-cn.md", "Laptops arrive in 5 working days.")).document.id;
    const bud = (await upload(t, owner, companySpace, "budget-cn.md", "The FY27 budget adds four field engineers.")).document.id;
    // The handbook's laptop passage (chunk 2) disagrees with the laptop page (chunk 1).
    await t.ctx.db.insert(conflicts).values({ orgId, docA: lap, docB: hb, chunkA: 900_001, chunkB: 900_002, summary: "Laptop delivery is 5 working days in one and 3 in the other." });
    const note = (cited: SourceRef[], used: SourceRef[]) => conflictNote(t.ctx, orgId, cited, used);
    // Budget answer citing the budget doc, with both conflicting docs only retrieved: no note.
    expect(await note([{ documentId: bud, chunkId: 1 }], [{ documentId: hb, chunkId: 900_002 }, { documentId: lap, chunkId: 900_001 }])).toBeNull();
    // Citing another part of the handbook (its budget passage): no note.
    expect(await note([{ documentId: hb, chunkId: 900_009 }], [{ documentId: lap, chunkId: 900_001 }])).toBeNull();
    // Citing the conflicting passage, but the other side wasn't used: no note.
    expect(await note([{ documentId: hb, chunkId: 900_002 }], [{ documentId: bud, chunkId: 1 }])).toBeNull();
    // Citing the conflicting passage with the other side retrieved (or cited): the note.
    expect(await note([{ documentId: hb, chunkId: 900_002 }], [{ documentId: lap, chunkId: 900_001 }])).toMatch(/Laptop delivery/);
    expect(await note([{ documentId: lap, chunkId: 900_001 }, { documentId: hb, chunkId: 900_002 }], [])).toMatch(/Laptop delivery/);
    // Document-level citations (verified answers) match any passage of the cited documents.
    expect(await note([{ documentId: hb }, { documentId: lap }], [])).toMatch(/Laptop delivery/);
    expect(await note([{ documentId: bud }], [{ documentId: hb }, { documentId: lap }])).toBeNull();
  });
});

describe("memories", () => {
  it("team, org and personal scopes; secrets refused; delete", async () => {
    const team = await call(t, ana, "POST", "/v1/knowledge/memories", { text: "Globex prefers quarterly invoicing", scope: "team" });
    expect(team.statusCode, team.body).toBe(201);
    expect(team.json()).toMatchObject({ scope: "team", scopeId: salesGroup });
    const org = await call(t, ana, "POST", "/v1/knowledge/memories", { text: "The office wifi is AcmeGuest", scope: "org" });
    const mine = await call(t, ana, "POST", "/v1/knowledge/memories", { text: "I like short summaries", scope: "agent" });
    expect((await call(t, cat, "POST", "/v1/knowledge/memories", { text: "x", scope: "team" })).statusCode).toBe(400);
    expect((await call(t, ana, "POST", "/v1/knowledge/memories", { text: "key sk_live_abcdefghijklmnop", scope: "agent" })).statusCode).toBe(400);
    const benList = (await call(t, ben, "GET", "/v1/knowledge/memories")).json().memories.map((m: { id: string }) => m.id);
    expect(benList).toEqual(expect.arrayContaining([team.json().id, org.json().id]));
    expect(benList).not.toContain(mine.json().id);
    const catList = (await call(t, cat, "GET", "/v1/knowledge/memories")).json().memories.map((m: { id: string }) => m.id);
    expect(catList).toContain(org.json().id);
    expect(catList).not.toContain(team.json().id);
    expect((await call(t, cat, "DELETE", `/v1/knowledge/memories/${team.json().id}`)).statusCode).toBe(404);
    expect((await call(t, ana, "DELETE", `/v1/knowledge/memories/${mine.json().id}`)).statusCode).toBe(204);
    const [gone] = await t.ctx.db.select().from(memories).where(eq(memories.id, mine.json().id));
    expect(gone).toMatchObject({ text: "" });
    expect(gone!.deletedAt).toBeTruthy();
  });

  it("team/org memories can't widen a source's access", async () => {
    const [sec] = await t.ctx.db.select().from(documents).where(eq(documents.externalId, "doc-sec"));
    const r = await call(t, ben, "POST", "/v1/knowledge/memories", { text: "Enterprise pricing is 45 per seat", scope: "org", sourceDocumentIds: [sec!.id] });
    expect(r.statusCode).toBe(403);
    expect((await call(t, ben, "POST", "/v1/knowledge/memories", { text: "Enterprise pricing is 45 per seat", scope: "team", sourceDocumentIds: [sec!.id] })).statusCode).toBe(201);
  });
});

describe("internal endpoints (python client shapes)", () => {
  it("GET /internal/org/context", async () => {
    const tok = personalToken(t, ana);
    const res = await icall(t, tok, "GET", "/internal/org/context");
    expect(res.statusCode, res.body).toBe(200);
    const c = res.json();
    expect(c).toMatchObject({ org: { id: orgId, name: "Acme", slug: "acme", domains: ["acme.test"], allowedDomains: [] }, membership: { role: "member" }, user: { id: ana.id, kind: "person" }, agent: null });
    expect(c.spaces.map((s: { id: string }) => s.id)).toEqual(expect.arrayContaining([companySpace, salesSpace]));
    expect(Object.keys(c.spaces[0]).sort()).toEqual(["id", "kind", "name"]);
    const outsider = await (await import("./helpers")).signup(t, { email: "solo@else.test" });
    const solo = await icall(t, personalToken(t, { ...outsider, id: outsider.auth.user.id }), "GET", "/internal/org/context");
    expect(solo.json()).toMatchObject({ org: null, membership: null, spaces: [], agent: null });
  });

  it("search / answer / remember / recall / access-requests", async () => {
    const tok = personalToken(t, ana);
    const s = await icall(t, tok, "POST", "/internal/knowledge/search", { query: "discount approvals", limit: 5 });
    expect(s.statusCode, s.body).toBe(200);
    expect(s.json().results).toEqual(expect.arrayContaining([expect.objectContaining({ title: "playbook.md", space: "Sales" })]));
    const a = await icall(t, tok, "POST", "/internal/knowledge/answer", { question: "Who approves discounts above 20 percent?", channel: "agent" });
    expect(a.statusCode, a.body).toBe(200);
    expect(a.json()).toHaveProperty("answer_md");
    expect(a.json()).toHaveProperty("restrictedHints");
    const [o] = await t.ctx.db.select().from(orgs).where(eq(orgs.id, orgId));
    await t.ctx.db.update(orgs).set({ settings: { ...o!.settings, killedAt: new Date().toISOString() } }).where(eq(orgs.id, orgId));
    try { expect((await icall(t, tok, "POST", "/internal/knowledge/answer", { question: "Who approves discounts?", channel: "agent" })).statusCode).toBe(409); } // kill switch
    finally { await t.ctx.db.update(orgs).set({ settings: o!.settings }).where(eq(orgs.id, orgId)); }
    const m = await icall(t, tok, "POST", "/internal/knowledge/remember", { text: "Dana prefers Slack", scope: "agent", runRef: { sessionId: "s1", taskId: null } });
    expect(m.statusCode, m.body).toBe(201);
    expect(Object.keys(m.json())).toEqual(["id"]);
    const r = await icall(t, tok, "POST", "/internal/knowledge/recall", { query: "Dana" });
    expect(r.json().memories[0]).toMatchObject({ id: m.json().id, text: "Dana prefers Slack" });
    const [comp] = await t.ctx.db.select().from(documents).where(eq(documents.externalId, "doc-comp"));
    void comp;
    const [board] = await t.ctx.db.select().from(documents).where(eq(documents.title, "playbook.md"));
    const ar = await icall(t, personalToken(t, cat), "POST", "/internal/knowledge/access-requests", { documentId: board!.id, reason: "Need the playbook" });
    expect(ar.statusCode, ar.body).toBe(201);
    expect(ar.json()).toEqual({ id: expect.any(String), status: "pending" });
    expect((await icall(t, tok, "POST", "/internal/knowledge/search", { query: "x", onBehalfOf: ben.id })).statusCode).toBe(403);
  });
});

describe("offboarding handoff (E1.6)", () => {
  it("DELETE member moves team work memories to the team and deletes personal memories", async () => {
    const dan = await addPerson(t, orgId, "dan@acme.test");
    await t.ctx.db.insert((await import("../src/db/schema")).groupMembers).values({ groupId: salesGroup, userId: dan.id });
    const team = (await call(t, dan, "POST", "/v1/knowledge/memories", { text: "Initech renewal is owned by Sales now", scope: "team" })).json();
    const personal = (await call(t, dan, "POST", "/v1/knowledge/memories", { text: "Dan's kid has soccer on Tuesdays", scope: "agent" })).json();
    const scout = await addAgent(t, orgId, "Scout");
    const dm = await icall(t, scout.token, "POST", "/internal/knowledge/remember", { text: "Dan is interviewing elsewhere", scope: "agent", onBehalfOf: dan.id });
    expect(dm.statusCode, dm.body).toBe(201);
    const pspace = (await call(t, dan, "GET", "/v1/spaces")).json().spaces.find((s: { kind: string }) => s.kind === "personal").id;
    await upload(t, dan, pspace, "notes.md", "My private notes about the reorg.");
    const res = await call(t, owner, "DELETE", `/v1/orgs/current/members/${dan.id}`);
    expect(res.statusCode, res.body).toBe(200);
    const [ab] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "org.member.offboard"), eq(audit.target, dan.id)));
    expect((ab!.meta as { memoryHandoff: unknown }).memoryHandoff).toMatchObject({ teamMemoriesMoved: 1, personalMemoriesDeleted: 2, personalSourcesDeleted: 1 });
    const [tm] = await t.ctx.db.select().from(memories).where(eq(memories.id, team.id));
    expect(tm).toMatchObject({ createdBy: null, scope: "team", scopeId: salesGroup });
    expect(tm!.sourceRefs).toMatchObject({ handoffFrom: dan.id });
    expect(await t.ctx.db.select().from(memories).where(eq(memories.id, personal.id))).toHaveLength(0);
    expect(await t.ctx.db.select().from(memories).where(eq(memories.id, dm.json().id))).toHaveLength(0);
    expect((await call(t, ben, "GET", "/v1/knowledge/memories")).json().memories.map((m: { id: string }) => m.id)).toContain(team.id);
    const [a] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "org.member.offboard"), eq(audit.target, dan.id)));
    expect((a!.meta as { memoryHandoff: { teamMemoriesMoved: number } }).memoryHandoff.teamMemoriesMoved).toBe(1);
  });
});

describe("BullMQ knowledge queue", () => {
  it("runs sync jobs from Redis (dedupes by source id)", async () => {
    const ran: string[] = [];
    const q = new BullKnowledgeQueue({ redisUrl: REDIS_URL, prefix: `test-${Date.now()}`, worker: true, run: async (j) => { ran.push(j.name === "sync" ? j.sourceId : j.name); } });
    try {
      await q.add({ name: "sync", sourceId: "s-1" });
      await q.add({ name: "conflicts", orgId: "o-1" });
      await q.drain();
      await new Promise((r) => setTimeout(r, 100));
      expect(ran).toEqual(expect.arrayContaining(["s-1", "conflicts"]));
      await q.add({ name: "sync", sourceId: "s-1" });
      await q.drain();
      await new Promise((r) => setTimeout(r, 100));
      expect(ran.filter((x) => x === "s-1").length).toBe(2);
    } finally { await q.close(); }
  });
});

/** A one-page PDF with a single text line (offsets computed so the xref table is valid). */
function minimalPdf(text: string): Uint8Array {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}
