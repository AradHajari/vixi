// Vixi AI for Work E2.5 starter kits end to end, on the real knowledge service (FakeEmbedder + FakeLlm, uploaded
// documents, a verified answer): security questionnaire (XLSX in → XLSX out with formatting kept, CSV, DOCX, gaps to
// Space owners, summary, approval before it goes out), weekly status (fetches → teammate → approval → Slack),
// ask the company (Slack mention → cited answer), and every other kit compiles, validates and dry-runs.
import { KITS, type WorkflowDto } from "@hermes/protocol";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentTasks, gaps, spaces } from "../src/db/schema";
import { idleDeliveries } from "../src/services/agents";
import { FakeEmbedder, FakeLlm } from "../src/services/knowledge";
import { wdeps } from "../src/services/workflows/deps";
import { parseCsv, readDocx, readPkg, readXlsx } from "../src/services/workflows/ooxml";
import { graphIssues } from "../src/services/workflows/store";
import { fireSchedule, onSlackEvent } from "../src/services/workflows/triggers";
import { makeApp, MutableClock, type TestApp } from "./helpers";
import { call, setupOrg, upload, type Who } from "./knowledge-helpers";
import { waitRun, waitStep, workflowRuntime, type FakeGateway, type FakeSlack } from "./workflow-helpers";
import { agentInstance, fakeEdge } from "./work-helpers";

let t: TestApp;
let owner: Who;
let orgId: string;
let companySpace: string;
let gateway: FakeGateway, slack: FakeSlack;
let worker: ReturnType<typeof workflowRuntime>["worker"];
const edge = fakeEdge();

// ---------------------------------------------------------------- fixtures

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
/** A small but realistic vendor questionnaire: title row with a merge, bold filled header (style 1), widths, a second sheet. */
function buildXlsx(): Uint8Array {
  const shared = ["Acme vendor security assessment", "ID", "Section", "Question", "Response", "Q1", "Data", "Is customer data encrypted at rest?", "Q2", "Compliance",
    "Do you have a SOC 2 Type II report?", "Q3", "Operations", "Do you operate a submarine fleet?", "Q4", "Operations", "How long are backups kept?", "Read me first"];
  const si = (s: string) => `<si><t>${esc(s)}</t></si>`;
  const c = (ref: string, i: number, s?: number) => `<c r="${ref}"${s !== undefined ? ` s="${s}"` : ""} t="s"><v>${i}</v></c>`;
  const sheet1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><dimension ref="A1:D7"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="8" customWidth="1"/><col min="2" max="2" width="14" customWidth="1"/><col min="3" max="3" width="60" customWidth="1"/><col min="4" max="4" width="50" customWidth="1"/></cols><sheetData>
<row r="1" spans="1:4">${c("A1", 0, 2)}</row>
<row r="3" spans="1:4">${c("A3", 1, 1)}${c("B3", 2, 1)}${c("C3", 3, 1)}${c("D3", 4, 1)}</row>
<row r="4" spans="1:4">${c("A4", 5)}${c("B4", 6)}${c("C4", 7, 3)}<c r="D4" s="3"/></row>
<row r="5" spans="1:4">${c("A5", 8)}${c("B5", 9)}${c("C5", 10, 3)}<c r="D5" s="3"/></row>
<row r="6" spans="1:4">${c("A6", 11)}${c("B6", 12)}${c("C6", 13, 3)}</row>
<row r="7" spans="1:4">${c("A7", 14)}${c("B7", 15)}${c("C7", 16, 3)}<c r="D7" s="3"/></row>
</sheetData><mergeCells count="1"><mergeCell ref="A1:D1"/></mergeCells><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
  const sheet2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${c("A1", 17)}</row></sheetData></worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F4E79"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Questions" sheetId="1" r:id="rId1"/><sheet name="Instructions" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/styles.xml": styles,
    "xl/sharedStrings.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared.map(si).join("")}</sst>`,
    "xl/worksheets/sheet1.xml": sheet1,
    "xl/worksheets/sheet2.xml": sheet2,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

function buildDocx(): Uint8Array {
  const cell = (text: string, w: number) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/><w:shd w:val="clear" w:fill="EDEDED"/></w:tcPr><w:p><w:pPr><w:spacing w:after="60"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/></w:rPr><w:t>${esc(text)}</w:t></w:r></w:p></w:tc>`;
  const row = (a: string, b: string) => `<w:tr>${cell(a, 6000)}${cell(b, 4000)}</w:tr>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Supplier questionnaire</w:t></w:r></w:p><w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="10000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/><w:gridCol w:w="4000"/></w:tblGrid>${row("Question", "Answer")}${row("Is customer data encrypted at rest?", "")}${row("Do you operate a submarine fleet?", "")}</w:tbl><w:sectPr/></w:body></w:document>`;
  return zipSync({
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    "word/document.xml": strToU8(doc),
  });
}

// ---------------------------------------------------------------- setup

const api = (method: "GET" | "POST" | "PATCH" | "PUT", url: string, payload?: unknown) => call(t, owner, method, url, payload);
async function fromKit(kitId: string): Promise<{ agent: { id: string; stage: string }; workflows: WorkflowDto[]; missingConnections: unknown[] }> {
  const r = await api("POST", "/v1/agents/from-kit", { kitId });
  expect(r.statusCode, r.body).toBe(201);
  return r.json();
}
async function promote(agentId: string) {
  const r = await api("POST", `/v1/agents/${agentId}/stage`, { stage: "autonomous", override: true, reason: "e2e" });
  expect(r.statusCode, r.body).toBe(200);
}
async function uploadFile(filename: string, bytes: Uint8Array, mime?: string) {
  const r = await api("POST", "/v1/workflows/files", { filename, contentBase64: Buffer.from(bytes).toString("base64"), mime });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as { fileId: string; filename: string };
}
const blob = async (key: string) => (await wdeps(t.ctx).blobs.getBlob(key))!.bytes;

beforeAll(async () => {
  t = await makeApp({ fetch: edge.handler, clock: new MutableClock(Date.now()), env: { MAX_AWAKE_INSTANCES: "1000", KNOWLEDGE_RATE_LIMIT_MAX: "100000" }, knowledge: { embedder: new FakeEmbedder(), llm: new FakeLlm(), token: async () => "x" } });
  ({ gateway, slack, worker } = workflowRuntime(t)); // real knowledge service, fake connectors + Slack
  ({ owner, orgId } = await setupOrg(t, { email: "olivia@acme.test", domain: "acme.test" }));
  const [cs] = await t.ctx.db.select().from(spaces).where(and(eq(spaces.orgId, orgId), eq(spaces.kind, "company")));
  companySpace = cs!.id;
  await upload(t, owner, companySpace, "Encryption standard.md", "All customer data is encrypted at rest with AES-256 and in transit with TLS 1.2 or higher.");
  await upload(t, owner, companySpace, "Backup policy.md", "Backups are kept for 35 days in a second region and restored in a test every quarter.");
  const doc = await upload(t, owner, companySpace, "SOC 2 overview.md", "Our SOC 2 Type II report is renewed every year by an independent auditor.");
  const saved = await api("POST", "/v1/knowledge/answers", { question: "Do you have a SOC 2 Type II report?", answer_md: "Yes. Our SOC 2 Type II report is renewed every year [1].", spaceId: companySpace, citations: [{ n: 1, documentId: doc.document.id }] });
  expect(saved.statusCode, saved.body).toBe(201);
  expect((await api("POST", `/v1/knowledge/answers/${saved.json().id}/verify`, {})).statusCode).toBe(200);
});
afterAll(async () => { edge.endAll(); await worker?.close(); await idleDeliveries(); await t?.close(); });

// ---------------------------------------------------------------- security questionnaire

describe("security questionnaire kit", () => {
  let kit: Awaited<ReturnType<typeof fromKit>>;
  let upload_: WorkflowDto;
  beforeAll(async () => {
    kit = await fromKit("security-questionnaire");
    upload_ = kit.workflows.find((w) => w.source?.workflow === "questionnaire-upload")!;
  });

  it("from-kit creates a shadow teammate and draft workflows, and lists missing connections", () => {
    expect(kit.agent.stage).toBe("shadow");
    expect(kit.workflows.map((w) => w.source?.workflow).sort()).toEqual(["portal-fill", "questionnaire-intake", "questionnaire-upload"]);
    expect(kit.workflows.every((w) => w.status === "draft" && w.agentId === kit.agent.id)).toBe(true);
    expect(kit.missingConnections).toEqual([{ anyOf: ["google", "microsoft"], why: expect.any(String) }]);
  });

  it("in shadow, nothing is sent: open gaps and the final send become proposals", async () => {
    const f = await uploadFile("vendor.xlsx", buildXlsx());
    const r = await api("POST", `/v1/workflows/${upload_.id}/runs`, { payload: { attachments: [f], sendTo: "security@buyer.example" } });
    expect(r.statusCode, r.body).toBe(202);
    const w = await waitRun(t, r.json().id, ["waiting", "failed"]);
    expect(w.status, JSON.stringify(w.steps)).toBe("waiting");
    expect(w.steps.open_gaps!.output).toMatchObject({ proposed: true });
    const [ap] = await t.ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, kit.agent.id), eq(agentTasks.status, "waiting_approval")));
    expect(ap!.proposal).toMatchObject({ action: "open_gaps" });
    await api("POST", "/v1/orgs/current/kill", { target: "workflow", id: upload_.id }); // cancel this shadow run
    await api("POST", "/v1/orgs/current/kill", { target: "workflow", id: upload_.id, resume: true });
  });

  it("XLSX in → answers with citations into a formatted copy; gaps to the Space owner; summary; approval; then it's sent", async () => {
    await promote(kit.agent.id);
    const original = buildXlsx();
    const f = await uploadFile("Acme vendor assessment.xlsx", original);
    const before = t.email.notices.length;
    const r = await api("POST", `/v1/workflows/${upload_.id}/runs`, { payload: { attachments: [f], sendTo: "security@buyer.example" } });
    const w = await waitRun(t, r.json().id, ["waiting", "failed"]);
    expect(w.status, JSON.stringify(w.steps)).toBe("waiting");
    expect(w.steps.review!.status).toBe("waiting");

    // Answers: verified first, sourced with citations, gaps blank.
    const answers = (w.steps.answer!.output as { answers: Array<{ question: string; confidence: string; verifiedAnswerId: string | null; citations: unknown[] }>; counts: Record<string, number> });
    const by = Object.fromEntries(answers.answers.map((a) => [a.question, a]));
    expect(by["Do you have a SOC 2 Type II report?"]).toMatchObject({ confidence: "verified" });
    expect(by["Do you have a SOC 2 Type II report?"]!.verifiedAnswerId).toBeTruthy();
    expect(by["Is customer data encrypted at rest?"]).toMatchObject({ confidence: "sourced" });
    expect(by["Do you operate a submarine fleet?"]).toMatchObject({ confidence: "gap", citations: [] });
    expect(answers.counts).toMatchObject({ total: 4, verified: 1, gap: 1 });

    // The completed copy: same package, answers written, formatting kept.
    const out = (w.steps.fill!.output as { files: Array<{ fileId: string; filename: string }> }).files[0]!;
    expect(out.filename).toBe("Acme vendor assessment (answered).xlsx");
    const outBytes = await blob(out.fileId);
    if (process.env.XLSX_OUT) (await import("node:fs")).writeFileSync(process.env.XLSX_OUT, outBytes); // manual check in Excel/openpyxl
    const a = unzipSync(original), b = unzipSync(outBytes);
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
    for (const part of ["xl/styles.xml", "xl/sharedStrings.xml", "xl/workbook.xml", "xl/worksheets/sheet2.xml", "[Content_Types].xml"]) expect(strFromU8(b[part]!), part).toBe(strFromU8(a[part]!));
    const sheetXml = strFromU8(b["xl/worksheets/sheet1.xml"]!);
    expect(sheetXml).toContain('<cols><col min="1" max="1" width="8" customWidth="1"/>'); // widths
    expect(sheetXml).toContain('<mergeCell ref="A1:D1"/>');
    expect(sheetXml).toContain('<pane ySplit="3"');
    expect(sheetXml).toContain('<dimension ref="A1:F7"/>');
    const [sheet] = readXlsx(readPkg(outBytes));
    const row = (n: number) => sheet!.cells.get(n)!;
    expect(row(3).get(4)).toBe("Response"); // existing answer column reused
    expect([row(3).get(5), row(3).get(6)]).toEqual(["Confidence", "Sources"]);
    expect(sheet!.styles.get("E3")).toBe("1"); // new headers take the header style (bold, filled)
    expect(sheet!.styles.get("D4")).toBe("3"); // existing answer cell keeps its wrap style
    expect(row(4).get(4)).toMatch(/encrypted at rest with AES-256.*\[1\]$/);
    expect(row(4).get(5)).toBe("From company documents");
    expect(row(4).get(6)).toMatch(/^\[1\] Encryption standard\.md/);
    expect(row(5).get(4)).toMatch(/^Yes\. Our SOC 2 Type II report/);
    expect(row(5).get(5)).toBe("Verified answer");
    expect(row(6).get(4)).toBeUndefined();
    expect(row(6).get(5)).toBe("Needs input");

    // Gap filed in knowledge, assigned to the company Space's owner, who was emailed.
    const [g] = await t.ctx.db.select().from(gaps).where(and(eq(gaps.orgId, orgId), eq(gaps.question, "Do you operate a submarine fleet?")));
    expect(g!.assignee).toBe(owner.id);
    const gapMail = t.email.notices.slice(before).find((n) => n.subject === "A few security questions need your answer");
    expect(gapMail).toMatchObject({ to: owner.email });
    expect(gapMail!.text).toContain("submarine fleet");

    // Summary for the approver; nothing went out yet.
    expect((w.steps.summary!.output as { text: string }).text).toContain("4 questions: 1 from verified answers");
    expect(t.email.notices.some((n) => n.to === "security@buyer.example")).toBe(false);
    const approvalId = (w.steps.review!.wait as { id: string }).id;
    const list = (await api("GET", "/v1/approvals?status=pending")).json().approvals as Array<{ id: string; argsPreview: Record<string, unknown> }>;
    expect(JSON.stringify(list.find((x) => x.id === approvalId)!.argsPreview)).toContain("need input");
    expect((await api("POST", `/v1/approvals/${approvalId}/decide`, { approve: true })).statusCode).toBe(200);
    const done = await waitRun(t, r.json().id, ["succeeded", "failed"]);
    expect(done.status, JSON.stringify(done.steps.send)).toBe("succeeded");
    const sent = t.email.notices.filter((n) => n.to === "security@buyer.example");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("Acme vendor assessment (answered).xlsx");
    expect(String((done.steps.send!.policy as { reason: string }).reason)).toContain("Covered by the approved step review");
    // The file can be downloaded by org members.
    const dl = await t.app.inject({ method: "GET", url: `/v1/workflows/files?fileId=${encodeURIComponent(out.fileId)}`, headers: owner.headers });
    expect(dl.statusCode).toBe(200);
    expect(dl.rawPayload.length).toBe(outBytes.length);
  });

  it("CSV and DOCX questionnaires round-trip too", async () => {
    const csv = await uploadFile("questions.csv", strToU8("#;Question;Notes\r\n1;Is customer data encrypted at rest?;\r\n2;Do you operate a submarine fleet?;\r\n"));
    const docx = await uploadFile("supplier.docx", buildDocx());
    const r = await api("POST", `/v1/workflows/${upload_.id}/runs`, { payload: { attachments: [csv, docx], sendTo: "security@buyer.example" } });
    const w = await waitRun(t, r.json().id, ["waiting", "failed"]);
    expect(w.status, JSON.stringify(w.steps)).toBe("waiting");
    const files = (w.steps.fill!.output as { files: Array<{ fileId: string; filename: string }> }).files;
    const outCsv = parseCsv(strFromU8(await blob(files[0]!.fileId)));
    expect(outCsv.delimiter).toBe(";");
    expect(outCsv.eol).toBe("\r\n");
    expect(outCsv.rows[0]).toEqual(["#", "Question", "Notes", "Answer", "Confidence", "Sources"]);
    expect(outCsv.rows[1]![3]).toMatch(/AES-256/);
    expect(outCsv.rows[2]!.slice(3, 5)).toEqual(["", "Needs input"]);
    const docPkg = readPkg(await blob(files[1]!.fileId));
    const { tables } = readDocx(docPkg);
    expect(tables[0]!.rows[1]![1]).toMatch(/AES-256[\s\S]*Sources: \[1\] Encryption standard\.md/);
    expect(tables[0]!.rows[2]![1]).toBe("Needs input");
    const xml = strFromU8(docPkg.get("word/document.xml")!);
    expect(xml).toContain('<w:tcW w:w="4000" w:type="dxa"/><w:shd w:val="clear" w:fill="EDEDED"/>'); // cell formatting kept
    expect(xml).toContain('<w:rFonts w:ascii="Arial"/><w:sz w:val="20"/>');
    await api("POST", `/v1/approvals/${(w.steps.review!.wait as { id: string }).id}/decide`, { approve: false, note: "not yet" });
    const denied = await waitRun(t, r.json().id, ["failed"]);
    expect(denied.error).toBe("review: Not approved: not yet");
    expect(denied.billed).toBe(true);
  });
});

// ---------------------------------------------------------------- weekly status

describe("weekly status kit", () => {
  it("schedule → Linear/GitHub/Slack reads → teammate writes → lead approves → posted to Slack; digest collects it", async () => {
    const kit = await fromKit("weekly-status");
    await promote(kit.agent.id);
    const team = kit.workflows.find((w) => w.source?.workflow === "team-update")!;
    expect((await api("PATCH", `/v1/workflows/${team.id}`, { status: "active" })).statusCode).toBe(200);
    gateway.data["linear|jira"] = { items: [{ title: "Ship SSO", url: "https://linear.app/x/1" }] };
    gateway.data.github = { items: [{ title: "Fix webhook retries", url: "https://github.com/x/pull/2" }] };
    const runId = (await fireSchedule(t.ctx, team.id, Date.parse("2026-10-22T15:00:00Z")))!;
    // The teammate gets a task with the three reads in it.
    const task = await (async () => { for (let i = 0; i < 300; i++) { const [x] = await t.ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, kit.agent.id), eq(agentTasks.source, "workflow"))); if (x) return x; await new Promise((r) => setTimeout(r, 40)); } throw new Error("no task"); })();
    expect(String((task.input as { details: string }).details)).toContain("Ship SSO");
    expect(String((task.input as { details: string }).details)).toContain("Fix webhook retries");
    expect(gateway.fetches.filter((f) => ["linear|jira", "github", "slack"].includes(f.source))).toHaveLength(3);
    const h = await agentInstance(t, kit.agent.id);
    const up = await t.app.inject({ method: "POST", url: "/internal/agents/task-update", headers: h, payload: { taskId: task.id, status: "done", costCents: 12, result: { summary: "This week: shipped SSO [1], fixed webhook retries [2]." } } });
    expect(up.statusCode, up.body).toBe(200);
    const w = await waitStep(t, runId, "review", "waiting");
    expect(w.steps.write!.output).toMatchObject({ summary: "This week: shipped SSO [1], fixed webhook retries [2]." });
    expect(w.costCents).toBeGreaterThanOrEqual(12);
    await api("POST", `/v1/approvals/${(w.steps.review!.wait as { id: string }).id}/decide`, { approve: true });
    await waitRun(t, runId, ["succeeded"]);
    expect(slack.posts.find((p) => p.text.startsWith("This week: shipped SSO"))).toMatchObject({ channel: "team_channel" });
    // Friday digest (dry run): real read of the approved team update.
    const digest = kit.workflows.find((x) => x.source?.workflow === "company-digest")!;
    const d = await api("POST", `/v1/workflows/${digest.id}/runs`, { mode: "dry" });
    expect(d.statusCode, d.body).toBe(200);
    expect((d.json().run.steps.collect.output as { runs: Array<{ id: string }> }).runs.map((x) => x.id)).toEqual([runId]);
    expect(d.json().wouldDo.find((x: { nodeId: string }) => x.nodeId === "digest").wouldDo.createTaskFor.teammate).toBe("Scribe");
  });
});

// ---------------------------------------------------------------- ask the company

describe("ask the company kit", () => {
  it("a Slack mention gets a cited answer from company knowledge; unknown questions are routed", async () => {
    const kit = await fromKit("ask-company");
    await promote(kit.agent.id);
    const wf = kit.workflows.find((w) => w.source?.workflow === "answer-mention")!;
    await api("PATCH", `/v1/workflows/${wf.id}`, { status: "active" });
    const [r1] = await onSlackEvent(t.ctx, { orgId, type: "mention", channel: "C42", channelType: "slack_dm", text: "Is customer data encrypted at rest?", ts: "1.1", eventId: "E-1" });
    const done = await waitRun(t, r1!, ["succeeded", "failed"]);
    expect(done.status, JSON.stringify(done.steps)).toBe("succeeded");
    expect(done.steps.answer!.output).toMatchObject({ confidence: 0.9, citations: [expect.objectContaining({ title: "Encryption standard.md" })] });
    expect(done.steps.route!.status).toBe("skipped");
    expect(slack.posts.find((p) => p.threadTs === "1.1")!.text).toMatch(/AES-256.*\[1\]/);
    const [r2] = await onSlackEvent(t.ctx, { orgId, type: "mention", channel: "C42", channelType: "slack_dm", text: "Who feeds the office goldfish?", ts: "2.2", eventId: "E-2" });
    const routed = await waitRun(t, r2!, ["succeeded", "failed"]);
    expect(routed.steps.reply!.status).toBe("skipped");
    expect(slack.posts.find((p) => p.threadTs === "2.2")!.text).toContain("I couldn't find this written down");
  });
});

// ---------------------------------------------------------------- the other kits

describe("every kit compiles, validates and dry-runs", () => {
  it.each(KITS.map((k) => k.id))("%s", async (kitId) => {
    for (const wf of KITS.find((k) => k.id === kitId)!.workflows) expect(graphIssues(wf.graph, KITS.find((k) => k.id === kitId)!.agentTemplate.tools), `${kitId}/${wf.id}`).toEqual([]);
    const kit = await fromKit(kitId);
    const f = await uploadFile("q.csv", strToU8("Question\nIs customer data encrypted at rest?\n"));
    for (const wf of kit.workflows) {
      const payload = { attachments: [f], text: "How do I get Figma?", subject: "Invoice 42", from: "billing@vendor.example", name: "New hire", sendTo: "x@buyer.example", channel: "C1", ts: "9.9" };
      const r = await api("POST", `/v1/workflows/${wf.id}/runs`, { mode: "dry", payload });
      expect(r.statusCode, `${kitId}/${wf.source?.workflow}: ${r.body}`).toBe(200);
      expect(r.json().run.status, `${kitId}/${wf.source?.workflow}: ${JSON.stringify(r.json().run.steps)}`).toBe("succeeded");
      expect(r.json().run.billed).toBe(false);
    }
  });
});
