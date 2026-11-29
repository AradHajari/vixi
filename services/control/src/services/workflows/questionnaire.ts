// Security questionnaire kit (E2.5): extract questions from XLSX / CSV / DOCX, answer each from verified answers and
// company knowledge, and write answers + confidence + citations into a copy of the original file (formatting kept).
import { strFromU8, strToU8 } from "fflate";
import type { BlobStore } from "../knowledge";
import type { KnowledgeAnswer, KnowledgeCitation, KnowledgeService } from "./deps";
import { StepError } from "./deps";
import {
  insertDocxParagraphs, isZip, numToCol, parseCsv, readDocx, readPkg, readXlsx, text as pkgText, writeCsv, writeDocxCells, writePkg, writeXlsxCells,
} from "./ooxml";

export interface FileRef { fileId: string; filename: string; mime?: string }
export type FileKind = "xlsx" | "csv" | "docx";

export const MIME: Record<FileKind, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  csv: "text/csv",
};

const QUESTION_H = /^(question|questions|requirement|control(?: question)?|query|security question|item|description|ask)\b/i;
const ANSWER_H = /^(answer|answers|response|vendor response|supplier response|reply|your answer)\b/i;
const ID_H = /^(id|#|no\.?|number|ref(?:erence)?|q#|question id|item id)$/i;
const SECTION_H = /^(section|category|domain|area|topic|control family)\b/i;
const CONF_H = /^(confidence)\b/i;
const SOURCES_H = /^(sources?|citations?|evidence|references?)\b/i;

/** Where one question lives in its file and where its answer goes. */
export interface QuestionTarget {
  kind: FileKind;
  sheetPath?: string; row?: number; answerCol?: number; confidenceCol?: number; sourcesCol?: number;
  table?: number; tableRow?: number; tableAnswerCol?: number; appendInCell?: number; paragraph?: number;
}
export interface Question { qid: string; file: number; id: string | null; section: string | null; question: string; target: QuestionTarget }
export interface FileLayout {
  fileId: string; filename: string; kind: FileKind;
  /** Header cells to add (xlsx/csv): sheetPath, ref, value, style. */
  headers: Array<{ sheetPath?: string; col: number; row: number; value: string; style: string | null }>;
}

export function detectKind(bytes: Uint8Array, filename: string): FileKind | "pdf" | null {
  if (isZip(bytes)) {
    try {
      const pkg = readPkg(bytes);
      if (pkg.has("xl/workbook.xml")) return "xlsx";
      if (pkg.has("word/document.xml")) return "docx";
    } catch { return null; }
    return null;
  }
  if (bytes.length > 4 && strFromU8(bytes.subarray(0, 5)) === "%PDF-") return "pdf";
  if (/\.(csv|tsv|txt)$/i.test(filename)) return "csv";
  return null;
}

function headerCols(cells: Map<number, string>) {
  const find = (re: RegExp) => { for (const [c, v] of cells) if (re.test(v.trim())) return c; return undefined; };
  return { q: find(QUESTION_H), a: find(ANSWER_H), id: find(ID_H), section: find(SECTION_H), conf: find(CONF_H), src: find(SOURCES_H) };
}

/** Questions from one file (rows already answered are left alone). */
export function extractFromBytes(bytes: Uint8Array, ref: FileRef, fileIndex: number): { questions: Question[]; layout: FileLayout } {
  const kind = detectKind(bytes, ref.filename);
  if (kind === "pdf") throw new StepError(`${ref.filename}: PDF questionnaires aren't supported yet. Upload it as XLSX, CSV or DOCX.`, { fault: "their" });
  if (!kind) throw new StepError(`${ref.filename}: not a questionnaire file we can read (XLSX, CSV or DOCX).`, { fault: "their" });
  const layout: FileLayout = { fileId: ref.fileId, filename: ref.filename, kind, headers: [] };
  const questions: Question[] = [];
  const add = (q: Omit<Question, "qid" | "file">) => questions.push({ ...q, qid: `${fileIndex}:${questions.length + 1}`, file: fileIndex });

  if (kind === "xlsx") {
    const pkg = readPkg(bytes);
    for (const sheet of readXlsx(pkg)) {
      const rowNums = [...sheet.cells.keys()].sort((a, b) => a - b);
      const headerRow = rowNums.slice(0, 30).find((r) => headerCols(sheet.cells.get(r)!).q !== undefined);
      if (headerRow === undefined) continue;
      const h = headerCols(sheet.cells.get(headerRow)!);
      const lastCol = Math.max(0, ...[...sheet.cells.values()].flatMap((r) => [...r.keys()]));
      const headerStyle = sheet.styles.get(`${numToCol(h.q!)}${headerRow}`) ?? null;
      let next = lastCol + 1;
      const need = (have: number | undefined, label: string) => {
        if (have !== undefined) return have;
        const col = next++;
        layout.headers.push({ sheetPath: sheet.path, col, row: headerRow, value: label, style: headerStyle });
        return col;
      };
      const answerCol = need(h.a, "Answer");
      const confidenceCol = need(h.conf, "Confidence");
      const sourcesCol = need(h.src, "Sources");
      for (const r of rowNums.filter((x) => x > headerRow)) {
        const row = sheet.cells.get(r)!;
        const q = row.get(h.q!)?.trim();
        if (!q || q.length < 4) continue;
        if (row.get(answerCol)?.trim()) continue; // already answered
        add({ id: h.id !== undefined ? row.get(h.id) ?? null : null, section: h.section !== undefined ? row.get(h.section) ?? null : null, question: q,
          target: { kind, sheetPath: sheet.path, row: r, answerCol, confidenceCol, sourcesCol } });
      }
    }
  } else if (kind === "csv") {
    const { rows } = parseCsv(strFromU8(bytes));
    const headerIdx = rows.slice(0, 30).findIndex((r) => r.some((v) => QUESTION_H.test(v.trim())));
    if (headerIdx >= 0) {
      const hdr = new Map(rows[headerIdx]!.map((v, i) => [i + 1, v]));
      const h = headerCols(hdr);
      let next = rows[headerIdx]!.length + 1;
      const need = (have: number | undefined, label: string) => { if (have !== undefined) return have; const col = next++; layout.headers.push({ col, row: headerIdx + 1, value: label, style: null }); return col; };
      const answerCol = need(h.a, "Answer"), confidenceCol = need(h.conf, "Confidence"), sourcesCol = need(h.src, "Sources");
      rows.forEach((r, i) => {
        if (i <= headerIdx) return;
        const q = r[h.q! - 1]?.trim();
        if (!q || q.length < 4 || r[answerCol - 1]?.trim()) return;
        add({ id: h.id ? r[h.id - 1] ?? null : null, section: h.section ? r[h.section - 1] ?? null : null, question: q, target: { kind, row: i + 1, answerCol, confidenceCol, sourcesCol } });
      });
    }
  } else {
    const pkg = readPkg(bytes);
    const { tables, paragraphs } = readDocx(pkg);
    for (const t of tables) {
      const hi = t.rows.slice(0, 5).findIndex((r) => r.some((v) => QUESTION_H.test(v)));
      if (hi < 0) continue;
      const qc = t.rows[hi]!.findIndex((v) => QUESTION_H.test(v));
      const ac = t.rows[hi]!.findIndex((v) => ANSWER_H.test(v));
      const ic = t.rows[hi]!.findIndex((v) => ID_H.test(v));
      t.rows.forEach((r, ri) => {
        if (ri <= hi) return;
        const q = r[qc]?.trim();
        if (!q || q.length < 4) return;
        if (ac >= 0 && r[ac]?.trim()) return;
        add({ id: ic >= 0 ? r[ic] ?? null : null, section: null, question: q,
          target: ac >= 0 ? { kind, table: t.index, tableRow: ri, tableAnswerCol: ac } : { kind, table: t.index, tableRow: ri, appendInCell: qc } });
      });
    }
    if (!questions.length) {
      for (const p of paragraphs) if (p.text.endsWith("?") && p.text.length >= 8) add({ id: null, section: null, question: p.text, target: { kind, paragraph: p.index } });
    }
  }
  return { questions, layout };
}

// ---------------------------------------------------------------- answering

export type Confidence = "verified" | "sourced" | "gap";
export interface AnsweredRow extends Question {
  answer: string; confidence: Confidence; citations: KnowledgeCitation[]; verifiedAnswerId: string | null; spaceId: string | null;
  suggestedOwnerId: string | null;
  /** Gap the answer service filed for this question (if any). */
  gapId: string | null;
}

const NOT_FOUND = /couldn'?t find|could not find|no information|not (?:found|documented)|i don'?t know/i;

export function classify(a: KnowledgeAnswer | null, verified: boolean): Confidence {
  if (!a) return "gap";
  if (verified || a.verifiedAnswerId) return "verified";
  if (a.citations.length > 0 && a.confidence >= 0.5 && !NOT_FOUND.test(a.answer_md)) return "sourced";
  return "gap";
}

/** Answers every question (verified answers first), 4 at a time. */
export async function answerRows(k: KnowledgeService, o: { orgId: string; userId: string; spaceIds?: string[]; onBehalfOf?: string | null; preferVerified: boolean }, rows: Question[]): Promise<{ answers: AnsweredRow[]; costCents: number }> {
  const out: AnsweredRow[] = new Array(rows.length);
  let i = 0;
  let calls = 0;
  const worker = async () => {
    while (i < rows.length) {
      const idx = i++;
      const q = rows[idx]!;
      const ask = { orgId: o.orgId, userId: o.userId, question: q.question, spaceIds: o.spaceIds, onBehalfOf: o.onBehalfOf ?? null, channel: "agent" };
      let a: KnowledgeAnswer | null = null;
      let verified = false;
      if (o.preferVerified && k.verifiedAnswer) { a = await k.verifiedAnswer(ask); verified = !!a; }
      if (!a) { a = await k.answer(ask); calls++; }
      const confidence = classify(a, verified);
      out[idx] = {
        ...q, confidence, answer: confidence === "gap" ? "" : stripCitations(a.answer_md), citations: confidence === "gap" ? [] : a.citations,
        verifiedAnswerId: a.verifiedAnswerId ?? null, spaceId: a.spaceId ?? a.citations.find((c) => c.spaceId)?.spaceId ?? null,
        suggestedOwnerId: a.restrictedHints?.[0]?.ownerId ?? null, gapId: a.gapId ?? null,
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, rows.length) }, worker));
  // ~1¢ per generated answer (Sonnet, short prompt); verified answers cost nothing.
  return { answers: out, costCents: calls };
}

const stripCitations = (md: string) => md.replace(/\s*\[\d+\]/g, "").trim();
export function citationText(cs: KnowledgeCitation[]): string {
  return cs.slice(0, 5).map((c, i) => `[${c.n ?? i + 1}] ${c.title}${c.url ? ` (${c.url})` : ""}`).join("; ");
}
const answerWithRefs = (a: AnsweredRow) => a.confidence === "gap" ? "" : `${a.answer}${a.citations.length ? " " + a.citations.slice(0, 5).map((c, i) => `[${c.n ?? i + 1}]`).join("") : ""}`;
const confidenceLabel = (a: AnsweredRow) => ({ verified: "Verified answer", sourced: "From company documents", gap: "Needs input" })[a.confidence];

// ---------------------------------------------------------------- writing the copy

export async function fillFile(bytes: Uint8Array, layout: FileLayout, answers: AnsweredRow[]): Promise<Uint8Array> {
  if (layout.kind === "xlsx") {
    const pkg = readPkg(bytes);
    const bySheet = new Map<string, Array<{ ref: string; value: string; style?: string | null }>>();
    const put = (sheet: string, col: number, row: number, value: string, style: string | null = null) => {
      bySheet.set(sheet, [...(bySheet.get(sheet) ?? []), { ref: `${numToCol(col)}${row}`, value, style }]);
    };
    for (const h of layout.headers) put(h.sheetPath!, h.col, h.row, h.value, h.style);
    for (const a of answers) {
      const t = a.target;
      put(t.sheetPath!, t.answerCol!, t.row!, answerWithRefs(a));
      put(t.sheetPath!, t.confidenceCol!, t.row!, confidenceLabel(a));
      put(t.sheetPath!, t.sourcesCol!, t.row!, citationText(a.citations));
    }
    for (const [sheet, writes] of bySheet) writeXlsxCells(pkg, sheet, writes);
    return writePkg(pkg);
  }
  if (layout.kind === "csv") {
    const { rows, delimiter, eol } = parseCsv(strFromU8(bytes));
    const set = (row: number, col: number, v: string) => {
      while (rows.length < row) rows.push([]);
      const r = rows[row - 1]!;
      while (r.length < col) r.push("");
      r[col - 1] = v;
    };
    for (const h of layout.headers) set(h.row, h.col, h.value);
    for (const a of answers) {
      set(a.target.row!, a.target.answerCol!, answerWithRefs(a));
      set(a.target.row!, a.target.confidenceCol!, confidenceLabel(a));
      set(a.target.row!, a.target.sourcesCol!, citationText(a.citations));
    }
    const width = Math.max(...rows.map((r) => r.length));
    for (const r of rows) while (r.length < width) r.push("");
    return strToU8(writeCsv(rows, delimiter, eol));
  }
  const pkg = readPkg(bytes);
  const cellWrites: Array<{ table: number; row: number; col: number; value: string; append?: boolean }> = [];
  const paraInserts: Array<{ after: number; value: string }> = [];
  for (const a of answers) {
    const t = a.target;
    const refs = a.citations.length ? `\nSources: ${citationText(a.citations)}` : "";
    const body = a.confidence === "gap" ? "Needs input" : `${answerWithRefs(a)}${refs}`;
    if (t.table !== undefined && t.tableAnswerCol !== undefined) cellWrites.push({ table: t.table, row: t.tableRow!, col: t.tableAnswerCol, value: body });
    else if (t.table !== undefined && t.appendInCell !== undefined) cellWrites.push({ table: t.table, row: t.tableRow!, col: t.appendInCell, value: `Answer: ${body}`, append: true });
    else if (t.paragraph !== undefined) paraInserts.push({ after: t.paragraph, value: `Answer: ${body}` });
  }
  if (cellWrites.length) writeDocxCells(pkg, cellWrites);
  if (paraInserts.length) insertDocxParagraphs(pkg, paraInserts);
  return writePkg(pkg);
}

export const outName = (filename: string) => filename.replace(/(\.[A-Za-z0-9]+)?$/, (ext) => ` (answered)${ext || ""}`);

export async function loadFile(blobs: BlobStore, ref: FileRef): Promise<Uint8Array> {
  const b = await blobs.getBlob(ref.fileId);
  if (!b) throw new StepError(`File ${ref.filename} is no longer available.`, { fault: "their" });
  return b.bytes;
}

// ---------------------------------------------------------------- summary

const RISKY = /contract|liabilit|indemn|insurance|data residency|residen(?:cy|t)|subprocessor|right to audit|on-?site|penetration test|source code|escrow|breach notification|gdpr|hipaa|pci/i;

export function summarize(answers: AnsweredRow[], gaps: Array<{ question: string; assigneeName?: string | null }> = []) {
  const counts = { total: answers.length, verified: 0, sourced: 0, gap: 0 } as Record<"total" | Confidence, number>;
  for (const a of answers) counts[a.confidence]++;
  const risky = answers.filter((a) => RISKY.test(a.question)).slice(0, 10);
  const lines = [
    `${counts.total} questions: ${counts.verified} from verified answers, ${counts.sourced} from company documents, ${counts.gap} need input.`,
  ];
  if (gaps.length) {
    lines.push("", "Needs input:");
    for (const g of gaps.slice(0, 20)) lines.push(`- ${g.question}${g.assigneeName ? ` (asked ${g.assigneeName})` : ""}`);
  }
  if (risky.length) {
    lines.push("", "Check before sending (contract, residency or unusual requests):");
    for (const r of risky) lines.push(`- ${r.id ? `${r.id}: ` : ""}${r.question}`);
  }
  return { counts, risky: risky.map((r) => r.qid), text: lines.join("\n") };
}

export const pkgHasSheet = (bytes: Uint8Array) => isZip(bytes) && pkgText(readPkg(bytes), "xl/workbook.xml") !== null;
