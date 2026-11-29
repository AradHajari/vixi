// Deck import (Quizlet export text, Anki "Notes in Plain Text", CSV) and CSV helpers shared with exports.
// TODO(edu-core): replace with @hermes/client/edu import/export when it lands.
import type { CardInput } from "@hermes/protocol";

/** RFC 4180 CSV (quotes, doubled quotes, CRLF), any single-char delimiter. */
export function parseCsv(text: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c;
    } else if (c === '"' && field === "") q = true;
    else if (c === delimiter) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

/** One CSV field; text starting with = + - @ is prefixed with ' so spreadsheets don't run it as a formula. */
export const csvCell = (v: unknown) => {
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : "") + s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

const htmlToText = (s: string) => s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"');

export function importCards(format: "quizlet" | "anki" | "csv", text: string, delimiter?: string): CardInput[] {
  const cards: CardInput[] = [];
  const add = (front?: string, back?: string, tags?: string) => {
    const f = (front ?? "").trim(), b = (back ?? "").trim();
    if (!f || !b) return;
    const cloze = /\{\{c\d+::/.test(f);
    cards.push({ kind: cloze ? "cloze" : "basic", front_md: f.slice(0, 4000), back_md: b.slice(0, 8000), tags: tags ? tags.split(/\s+/).filter(Boolean).slice(0, 20) : undefined });
  };
  if (format === "quizlet") {
    // Quizlet export: term<TAB>definition per line by default; custom term/definition delimiter + row delimiter "\n".
    const d = delimiter ?? "\t";
    for (const line of text.split(/\r?\n/)) {
      const i = line.indexOf(d);
      if (i > 0) add(line.slice(0, i), line.slice(i + d.length));
    }
  } else if (format === "anki") {
    // Anki "Notes in Plain Text": tab-separated, `#key:value` header lines, HTML in fields, optional tags column.
    let sep = "\t", tagsCol = -1;
    const body: string[] = [];
    for (const line of text.split(/\r?\n/)) {
      const h = /^#([\w ]+):(.*)$/.exec(line);
      if (h) {
        if (h[1] === "separator") sep = ({ tab: "\t", comma: ",", semicolon: ";", pipe: "|", space: " " } as Record<string, string>)[h[2]!.trim()] ?? h[2]!.trim();
        if (h[1] === "tags column") tagsCol = Number(h[2]) - 1;
        continue;
      }
      body.push(line);
    }
    for (const r of parseCsv(body.join("\n"), sep)) add(htmlToText(r[0] ?? ""), htmlToText(r[1] ?? ""), tagsCol >= 0 ? r[tagsCol] : undefined);
  } else {
    const rows = parseCsv(text, delimiter ?? ",");
    const head = rows[0]?.map((h) => h.trim().toLowerCase()) ?? [];
    const hasHeader = head.includes("front") || head.includes("term") || head.includes("question");
    const fi = hasHeader ? Math.max(0, head.findIndex((h) => ["front", "term", "question"].includes(h))) : 0;
    const bi = hasHeader ? Math.max(1, head.findIndex((h) => ["back", "definition", "answer"].includes(h))) : 1;
    const ti = hasHeader ? head.indexOf("tags") : -1;
    for (const r of rows.slice(hasHeader ? 1 : 0)) add(r[fi], r[bi], ti >= 0 ? r[ti] : undefined);
  }
  return cards.slice(0, 5000);
}
