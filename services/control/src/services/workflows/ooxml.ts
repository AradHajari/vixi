// Minimal in-place OOXML editing for questionnaires (XLSX, DOCX) on top of fflate. Files are edited at the XML level:
// only the cells/paragraphs we write change, every other part of the package (styles, column widths, merged cells,
// conditional formats, images, other sheets) is copied byte for byte, so the vendor's formatting survives.
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { limitedFilter } from "../../lib/zip-limits";

export type Pkg = Map<string, Uint8Array>;

export function readPkg(bytes: Uint8Array): Pkg {
  const files = unzipSync(bytes, { filter: limitedFilter() });
  return new Map(Object.entries(files));
}
export function writePkg(pkg: Pkg): Uint8Array {
  const z: Zippable = {};
  for (const [k, v] of pkg) z[k] = [v, { level: k.endsWith(".xml") || k.endsWith(".rels") ? 6 : 0 }];
  return zipSync(z);
}
export const text = (pkg: Pkg, name: string): string | null => { const b = pkg.get(name); return b ? strFromU8(b) : null; };
export const setText = (pkg: Pkg, name: string, s: string) => pkg.set(name, strToU8(s));

export function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, e: string) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[e]!;
  });
}
export function escapeXml(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
const attr = (attrs: string, name: string): string | null => {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  return m ? unescapeXml(m[1]!) : null;
};

export const isZip = (b: Uint8Array) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b;

// ---------------------------------------------------------------- XLSX

export function colToNum(col: string): number { let n = 0; for (const ch of col.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
export function numToCol(n: number): string { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
const splitRef = (ref: string) => { const m = /^([A-Z]+)(\d+)$/.exec(ref)!; return { col: colToNum(m[1]!), row: Number(m[2]) }; };

export interface XlsxSheet { name: string; path: string; cells: Map<number, Map<number, string>>; styles: Map<string, string> }

function relsTarget(pkg: Pkg, base: string, rid: string): string | null {
  const relsPath = base.replace(/([^/]+)$/, "_rels/$1.rels");
  const xml = text(pkg, relsPath);
  if (!xml) return null;
  for (const m of xml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    if (attr(m[1]!, "Id") === rid) {
      const t = attr(m[1]!, "Target")!;
      if (t.startsWith("/")) return t.slice(1);
      const dir = base.split("/").slice(0, -1);
      for (const part of t.split("/")) { if (part === "..") dir.pop(); else if (part !== ".") dir.push(part); }
      return dir.join("/");
    }
  }
  return null;
}

function sharedStrings(pkg: Pkg): string[] {
  const xml = text(pkg, "xl/sharedStrings.xml");
  if (!xml) return [];
  return [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => [...m[1]!.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unescapeXml(t[1]!)).join(""));
}

const CELL_RE = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
const ROW_RE = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;

function cellValue(attrs: string, inner: string | undefined, ss: string[]): string {
  if (!inner) return "";
  const t = attr(attrs, "t");
  if (t === "inlineStr") return [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => unescapeXml(x[1]!)).join("");
  const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
  if (v === undefined) return "";
  if (t === "s") return ss[Number(v)] ?? "";
  if (t === "b") return v === "1" ? "TRUE" : "FALSE";
  return unescapeXml(v);
}

export function readXlsx(pkg: Pkg): XlsxSheet[] {
  const wb = text(pkg, "xl/workbook.xml");
  if (!wb) throw new Error("not an XLSX workbook");
  const ss = sharedStrings(pkg);
  const out: XlsxSheet[] = [];
  for (const m of wb.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const name = attr(m[1]!, "name") ?? "Sheet";
    const rid = attr(m[1]!, "r:id");
    const path = rid ? relsTarget(pkg, "xl/workbook.xml", rid) : null;
    const xml = path ? text(pkg, path) : null;
    if (!path || !xml) continue;
    const cells = new Map<number, Map<number, string>>();
    const styles = new Map<string, string>();
    for (const r of xml.matchAll(ROW_RE)) {
      for (const c of (r[2] ?? "").matchAll(CELL_RE)) {
        const ref = attr(c[1]!, "r");
        if (!ref) continue;
        const { col, row } = splitRef(ref);
        const s = attr(c[1]!, "s");
        if (s) styles.set(ref, s);
        const v = cellValue(c[1]!, c[2], ss);
        if (v === "") continue;
        if (!cells.has(row)) cells.set(row, new Map());
        cells.get(row)!.set(col, v);
      }
    }
    out.push({ name, path, cells, styles });
  }
  return out;
}

export interface CellWrite { ref: string; value: string; style?: string | null }

const inlineCell = (ref: string, value: string, style: string | null, extraAttrs = "") =>
  `<c r="${ref}"${style ? ` s="${style}"` : ""}${extraAttrs} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;

/** Writes inline-string cells into one sheet. Existing cells keep their style (`s`); new cells take `style`. */
export function writeXlsxCells(pkg: Pkg, sheetPath: string, writes: CellWrite[]): { formulasReplaced: boolean } {
  let xml = text(pkg, sheetPath);
  if (!xml) throw new Error(`missing sheet ${sheetPath}`);
  let formulasReplaced = false;
  const byRow = new Map<number, CellWrite[]>();
  for (const w of writes) { const r = splitRef(w.ref).row; byRow.set(r, [...(byRow.get(r) ?? []), w]); }
  if (!/<sheetData\b[^>]*\/>/.test(xml) && !/<sheetData\b/.test(xml)) throw new Error("sheet has no sheetData");
  xml = xml.replace(/<sheetData\b([^>]*)\/>/, "<sheetData$1></sheetData>");
  const sdOpen = /<sheetData\b[^>]*>/.exec(xml)!;
  const sdStart = sdOpen.index + sdOpen[0].length;
  const sdEnd = xml.indexOf("</sheetData>", sdStart);
  let body = xml.slice(sdStart, sdEnd);
  let maxCol = 0, maxRow = 0;
  for (const [rowNum, ws] of [...byRow.entries()].sort((a, b) => a[0] - b[0])) {
    ws.sort((a, b) => splitRef(a.ref).col - splitRef(b.ref).col);
    maxRow = Math.max(maxRow, rowNum);
    for (const w of ws) maxCol = Math.max(maxCol, splitRef(w.ref).col);
    let found = false;
    body = body.replace(ROW_RE, (whole, attrs: string, inner: string | undefined) => {
      if (Number(attr(attrs, "r")) !== rowNum) return whole;
      found = true;
      const a = attrs.replace(/\s+spans="[^"]*"/, "");
      let cells = inner ?? "";
      for (const w of ws) {
        let replaced = false;
        cells = cells.replace(CELL_RE, (cw, ca: string, ci: string | undefined) => {
          if (attr(ca, "r") !== w.ref) return cw;
          replaced = true;
          if (ci && /<f\b/.test(ci)) formulasReplaced = true;
          return inlineCell(w.ref, w.value, attr(ca, "s") ?? w.style ?? null);
        });
        if (!replaced) {
          // insert in column order
          const col = splitRef(w.ref).col;
          let insertAt = cells.length;
          for (const m of cells.matchAll(CELL_RE)) {
            const r = attr(m[1]!, "r");
            if (r && splitRef(r).col > col) { insertAt = m.index!; break; }
          }
          cells = cells.slice(0, insertAt) + inlineCell(w.ref, w.value, w.style ?? null) + cells.slice(insertAt);
        }
      }
      return `<row${a}>${cells}</row>`;
    });
    if (!found) {
      const rowXml = `<row r="${rowNum}">${ws.map((w) => inlineCell(w.ref, w.value, w.style ?? null)).join("")}</row>`;
      let insertAt = body.length;
      for (const m of body.matchAll(ROW_RE)) { if (Number(attr(m[1]!, "r")) > rowNum) { insertAt = m.index!; break; } }
      body = body.slice(0, insertAt) + rowXml + body.slice(insertAt);
    }
  }
  xml = xml.slice(0, sdStart) + body + xml.slice(sdEnd);
  // Widen the <dimension> to cover new cells.
  xml = xml.replace(/<dimension ref="([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?"\s*\/>/, (_m, c1: string, r1: string, c2?: string, r2?: string) => {
    const endCol = Math.max(colToNum(c2 ?? c1), maxCol), endRow = Math.max(Number(r2 ?? r1), maxRow);
    return `<dimension ref="${c1}${r1}:${numToCol(endCol)}${endRow}"/>`;
  });
  setText(pkg, sheetPath, xml);
  if (formulasReplaced) dropCalcChain(pkg);
  return { formulasReplaced };
}

function dropCalcChain(pkg: Pkg) {
  if (!pkg.has("xl/calcChain.xml")) return;
  pkg.delete("xl/calcChain.xml");
  const rels = text(pkg, "xl/_rels/workbook.xml.rels");
  if (rels) setText(pkg, "xl/_rels/workbook.xml.rels", rels.replace(/<Relationship\b[^>]*Target="calcChain\.xml"[^>]*\/>/, ""));
  const ct = text(pkg, "[Content_Types].xml");
  if (ct) setText(pkg, "[Content_Types].xml", ct.replace(/<Override\b[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/, ""));
}

// ---------------------------------------------------------------- DOCX

export interface DocxTable { index: number; rows: string[][] }
export interface DocxParagraph { index: number; text: string }

const TBL_RE = /<w:tbl>([\s\S]*?)<\/w:tbl>/g;
const TR_RE = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
const TC_RE = /<w:tc>([\s\S]*?)<\/w:tc>|<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
const P_RE = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>|<w:p\b[^>]*\/>/g;
const paraText = (p: string) => [...p.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => unescapeXml(m[1]!)).join("");
const cellText = (c: string) => [...c.matchAll(P_RE)].map((m) => paraText(m[1] ?? "")).join("\n").trim();

export function readDocx(pkg: Pkg): { tables: DocxTable[]; paragraphs: DocxParagraph[] } {
  const xml = text(pkg, "word/document.xml");
  if (!xml) throw new Error("not a DOCX document");
  const tables: DocxTable[] = [];
  let ti = 0;
  for (const t of xml.matchAll(TBL_RE)) {
    tables.push({ index: ti++, rows: [...t[1]!.matchAll(TR_RE)].map((r) => [...r[1]!.matchAll(TC_RE)].map((c) => cellText(c[1] ?? c[2] ?? ""))) });
  }
  // Paragraphs outside tables.
  const outside = xml.replace(TBL_RE, "");
  const paragraphs: DocxParagraph[] = [];
  let pi = 0;
  for (const p of outside.matchAll(P_RE)) paragraphs.push({ index: pi++, text: paraText(p[1] ?? "").trim() });
  return { tables, paragraphs };
}

function cellWithText(cellXml: string, value: string): string {
  // Keep tcPr, the first paragraph's pPr and the first run's rPr; replace the paragraphs with the answer lines.
  const tcPr = /<w:tcPr>[\s\S]*?<\/w:tcPr>/.exec(cellXml)?.[0] ?? "";
  const firstP = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/.exec(cellXml)?.[1] ?? "";
  const pPr = /<w:pPr>[\s\S]*?<\/w:pPr>/.exec(firstP)?.[0] ?? "";
  const rPr = /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(firstP.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, ""))?.[0] ?? "";
  const lines = value.split(/\r?\n/);
  return `${tcPr}${lines.map((l) => `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(l)}</w:t></w:r></w:p>`).join("")}`;
}

/** Sets cell text (table index, row, col), keeping the cell's and the paragraph's formatting. */
export function writeDocxCells(pkg: Pkg, writes: Array<{ table: number; row: number; col: number; value: string; append?: boolean }>) {
  let xml = text(pkg, "word/document.xml")!;
  let ti = 0;
  xml = xml.replace(TBL_RE, (tbl, inner: string) => {
    const mine = writes.filter((w) => w.table === ti);
    ti++;
    if (!mine.length) return tbl;
    let ri = 0;
    const newInner = inner.replace(TR_RE, (tr: string, trInner: string) => {
      const rowWrites = mine.filter((w) => w.row === ri);
      ri++;
      if (!rowWrites.length) return tr;
      let ci = 0;
      const out = trInner.replace(TC_RE, (tc: string) => {
        const w = rowWrites.find((x) => x.col === ci);
        ci++;
        if (!w) return tc;
        const open = /^<w:tc\b[^>]*>/.exec(tc)![0];
        const body = tc.slice(open.length, -"</w:tc>".length);
        if (w.append) {
          const pPr = /<w:pPr>[\s\S]*?<\/w:pPr>/.exec(body)?.[0] ?? "";
          const add = w.value.split(/\r?\n/).map((l) => `<w:p>${pPr}<w:r><w:t xml:space="preserve">${escapeXml(l)}</w:t></w:r></w:p>`).join("");
          return `${open}${body}${add}</w:tc>`;
        }
        return `${open}${cellWithText(body, w.value)}</w:tc>`;
      });
      return tr.replace(trInner, () => out);
    });
    return tbl.replace(inner, () => newInner);
  });
  setText(pkg, "word/document.xml", xml);
}

/** Inserts a paragraph after body paragraph `index` (outside tables), copying its paragraph properties. */
export function insertDocxParagraphs(pkg: Pkg, inserts: Array<{ after: number; value: string }>) {
  const xml = text(pkg, "word/document.xml")!;
  // Walk paragraphs outside tables by splitting on tables.
  const parts: string[] = [];
  let last = 0;
  for (const t of xml.matchAll(TBL_RE)) { parts.push(xml.slice(last, t.index!)); parts.push(t[0]); last = t.index! + t[0].length; }
  parts.push(xml.slice(last));
  let pi = 0;
  const out = parts.map((seg, i) => {
    if (i % 2 === 1) return seg; // a table
    return seg.replace(P_RE, (p: string, inner?: string) => {
      const ins = inserts.filter((x) => x.after === pi);
      pi++;
      if (!ins.length) return p;
      const pPr = /<w:pPr>[\s\S]*?<\/w:pPr>/.exec(inner ?? "")?.[0]?.replace(/<w:numPr>[\s\S]*?<\/w:numPr>/, "") ?? "";
      return p + ins.map((x) => x.value.split(/\r?\n/).map((l) => `<w:p>${pPr}<w:r><w:t xml:space="preserve">${escapeXml(l)}</w:t></w:r></w:p>`).join("")).join("");
    });
  }).join("");
  setText(pkg, "word/document.xml", out);
}

// ---------------------------------------------------------------- CSV

export function parseCsv(src: string): { rows: string[][]; delimiter: string; eol: string } {
  const s = src.replace(/^﻿/, "");
  const firstLine = s.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : (firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",");
  const eol = s.includes("\r\n") ? "\r\n" : "\n";
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"' && cell === "") q = true;
    else if (c === delimiter) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return { rows, delimiter, eol };
}
export function writeCsv(rows: string[][], delimiter = ",", eol = "\n"): string {
  const esc = (v: string) => (/[",\r\n;\t]/.test(v) || v.startsWith(" ") ? `"${v.replace(/"/g, '""')}"` : v);
  return rows.map((r) => r.map((v) => esc(v ?? "")).join(delimiter)).join(eol) + eol;
}
