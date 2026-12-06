// Card and grade import/export: Quizlet paste, Anki TSV, RFC 4180 CSV (contract §2.1 import/export).
import type { AssignmentQuestion, CardInput, Submission } from "@hermes/protocol";

export type ImportFormat = "quizlet" | "anki" | "csv";
export interface ImportResult { cards: CardInput[]; skipped: number; warnings: string[] }

const sepOf = (s: string | undefined, fallback: string) =>
  s === undefined || s === "" ? fallback : s === "tab" ? "\t" : s === "comma" ? "," : s === "newline" ? "\n" : s === "semicolon" ? ";" : s.replace(/\\t/g, "\t").replace(/\\n/g, "\n");

const clozeKind = (front: string): CardInput["kind"] => (/\{\{c\d+::/.test(front) ? "cloze" : "basic");

export interface QuizletOptions {
  /** Between term and definition: "tab" (default when tabs are present), "comma", "-" or any string. */
  termSep?: string;
  /** Between cards: "newline" (default) or "semicolon" or any string. */
  cardSep?: string;
}

/**
 * Quizlet "Export" paste: `term<TAB>definition` per line by default. Detects tab, " - " and comma
 * separators and semicolon-separated cards when not told.
 */
export function parseQuizlet(text: string, opts: QuizletOptions = {}): ImportResult {
  const src = text.replace(/\r\n?/g, "\n").trim();
  const cardSep = sepOf(opts.cardSep, !src.includes("\n") && src.includes(";") ? ";" : "\n");
  const rows = src.split(cardSep).map((r) => r.trim()).filter(Boolean);
  const termSep = sepOf(opts.termSep, src.includes("\t") ? "\t" : rows.every((r) => r.includes(" - ")) ? " - " : ",");
  const cards: CardInput[] = [];
  let skipped = 0;
  for (const row of rows) {
    const k = row.indexOf(termSep);
    if (k <= 0) { skipped++; continue; }
    const front = row.slice(0, k).trim(), back = row.slice(k + termSep.length).trim();
    if (!front || !back) { skipped++; continue; }
    cards.push({ kind: clozeKind(front), front_md: front, back_md: back });
  }
  return { cards, skipped, warnings: skipped ? [`Skipped ${skipped} line${skipped === 1 ? "" : "s"} without a term and definition.`] : [] };
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", "#39": "'" };
/** Anki fields are HTML: keep line breaks, drop tags, decode the common entities. */
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(div|p|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      const k = e.toLowerCase();
      if (ENTITIES[k] !== undefined) return ENTITIES[k]!;
      if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
      if (k.startsWith("#")) return String.fromCodePoint(Number(k.slice(1)));
      return m;
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Anki "Notes in Plain Text" export: `#key:value` headers, tab-separated fields (quoted when they hold tabs/newlines). */
export function parseAnki(text: string): ImportResult {
  const lines = text.replace(/\r\n?/g, "\n");
  let sep = "\t", tagsCol = 0, html = true;
  const body: string[] = [];
  for (const line of lines.split("\n")) {
    const h = /^#([a-z ]+):(.*)$/i.exec(line);
    if (h && body.length === 0) {
      const key = h[1]!.trim().toLowerCase(), v = h[2]!.trim();
      if (key === "separator") sep = { tab: "\t", comma: ",", semicolon: ";", space: " ", pipe: "|", colon: ":" }[v.toLowerCase()] ?? v;
      else if (key === "tags column") tagsCol = Number(v) || 0;
      else if (key === "html") html = v.toLowerCase() !== "false";
      continue;
    }
    body.push(line);
  }
  const rows = parseDelimited(body.join("\n"), sep);
  const cards: CardInput[] = [];
  let skipped = 0;
  for (const r of rows) {
    if (r.length < 2 || !r[0]!.trim()) { if (r.some((c) => c.trim())) skipped++; continue; }
    const clean = (s: string) => (html ? htmlToText(s) : s.trim());
    const front = clean(r[0]!), back = clean(r[1]!);
    const tags = tagsCol > 0 && r[tagsCol - 1] ? r[tagsCol - 1]!.split(/\s+/).filter(Boolean) : undefined;
    cards.push({ kind: clozeKind(front), front_md: front, back_md: back, ...(tags?.length ? { tags } : {}) });
  }
  return { cards, skipped, warnings: skipped ? [`Skipped ${skipped} note${skipped === 1 ? "" : "s"} with fewer than two fields.`] : [] };
}

const ankiField = (s: string) => {
  const v = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br>");
  return /[\t"]/.test(v) ? `"${v.replace(/"/g, "\"\"")}"` : v;
};

/** Anki-importable TSV (File → Import, "Notes in Plain Text"). */
export function toAnkiTsv(cards: Pick<CardInput, "front_md" | "back_md" | "tags">[]): string {
  const head = "#separator:tab\n#html:true\n#tags column:3\n";
  return head + cards.map((c) => [ankiField(c.front_md), ankiField(c.back_md), (c.tags ?? []).map((t) => t.replace(/\s+/g, "_")).join(" ")].join("\t")).join("\n") + "\n";
}

// ── CSV (RFC 4180) ───────────────────────────────────────────────────────────
/** Parses delimited text with RFC 4180 quoting ("" escapes, quoted newlines). */
export function parseDelimited(text: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false, i = 0;
  const src = text.replace(/^﻿/, "");
  const endCell = () => { row.push(cell); cell = ""; };
  const endRow = () => { endCell(); rows.push(row); row = []; };
  while (i < src.length) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === "\"") {
        if (src[i + 1] === "\"") { cell += "\""; i += 2; continue; }
        quoted = false; i++; continue;
      }
      cell += ch; i++; continue;
    }
    if (ch === "\"" && cell === "") { quoted = true; i++; continue; }
    if (src.startsWith(delimiter, i)) { endCell(); i += delimiter.length; continue; }
    if (ch === "\r" && src[i + 1] === "\n") { endRow(); i += 2; continue; }
    if (ch === "\n" || ch === "\r") { endRow(); i++; continue; }
    cell += ch; i++;
  }
  if (cell !== "" || row.length) endRow();
  return rows;
}
export const parseCsv = (text: string, delimiter = ",") => parseDelimited(text, delimiter);

export type CsvCell = string | number | boolean | null | undefined;
/** One RFC 4180 field. Text that a spreadsheet would run as a formula (=, +, -, @) gets a leading apostrophe. */
export function csvField(v: CsvCell): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, "\"\"")}"` : s;
}
/** RFC 4180: CRLF line ends, quoted fields where needed. */
export function toCsv(rows: CsvCell[][]): string {
  return rows.map((r) => r.map(csvField).join(",")).join("\r\n") + "\r\n";
}

/** Cards as CSV: front, back, tags, kind. */
export function cardsToCsv(cards: Array<Pick<CardInput, "front_md" | "back_md" | "tags"> & { kind?: CardInput["kind"] }>): string {
  return toCsv([["front", "back", "tags", "kind"], ...cards.map((c) => [c.front_md, c.back_md, (c.tags ?? []).join(" "), c.kind ?? "basic"])]);
}

/** CSV with a header row (front/back, term/definition, question/answer) or plain two columns. */
export function cardsFromCsv(text: string, delimiter = ","): ImportResult {
  const rows = parseDelimited(text, delimiter).filter((r) => r.some((c) => c.trim()));
  if (!rows.length) return { cards: [], skipped: 0, warnings: [] };
  const head = rows[0]!.map((h) => h.trim().toLowerCase());
  const fi = head.findIndex((h) => ["front", "term", "question", "q"].includes(h));
  const bi = head.findIndex((h) => ["back", "definition", "answer", "a"].includes(h));
  const ti = head.indexOf("tags");
  const hasHead = fi >= 0 && bi >= 0;
  const [f, b] = hasHead ? [fi, bi] : [0, 1];
  const cards: CardInput[] = [];
  let skipped = 0;
  for (const r of hasHead ? rows.slice(1) : rows) {
    const front = (r[f] ?? "").trim(), back = (r[b] ?? "").trim();
    if (!front || !back) { skipped++; continue; }
    const tags = hasHead && ti >= 0 && r[ti] ? r[ti]!.split(/\s+/).filter(Boolean) : undefined;
    cards.push({ kind: clozeKind(front), front_md: front, back_md: back, ...(tags?.length ? { tags } : {}) });
  }
  return { cards, skipped, warnings: skipped ? [`Skipped ${skipped} row${skipped === 1 ? "" : "s"} without both sides.`] : [] };
}

/** POST /edu/decks/:id/import body → cards. */
export function importCards(format: ImportFormat, text: string, delimiter?: string): ImportResult {
  if (format === "anki") return parseAnki(text);
  if (format === "csv") return cardsFromCsv(text, sepOf(delimiter, ","));
  return parseQuizlet(text, { termSep: delimiter });
}

/** Grades CSV (teacher export): one row per submission, one column per question, then total. */
export function gradesToCsv(questions: Pick<AssignmentQuestion, "id" | "label" | "points">[], submissions: Pick<Submission, "studentName" | "status" | "late" | "total" | "grades">[]): string {
  const max = questions.reduce((s, q) => s + q.points, 0);
  const header: CsvCell[] = ["Student", "Status", "Late", ...questions.map((q) => `Q${q.label} (${q.points})`), `Total (${max})`];
  const rows: CsvCell[][] = submissions.map((s) => [
    s.studentName, s.status, s.late ? "yes" : "no",
    ...questions.map((q) => s.grades?.find((g) => g.questionId === q.id)?.score ?? null),
    s.total,
  ]);
  return toCsv([header, ...rows]);
}
