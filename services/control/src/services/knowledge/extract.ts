// Text extraction for uploads and binary source files: PDF (unpdf), DOCX / XLSX (zip + XML via fflate), HTML, MD, TXT,
// CSV. Output is markdown-ish text with `#` headings where the format has them (the chunker keeps them).
import { strFromU8, unzipSync } from "fflate";
import { MAX_UPLOAD_BYTES, type UploadExtension } from "@hermes/protocol";
import { limitedFilter } from "../../lib/zip-limits";

/** Same limit the upload UI enforces (@hermes/protocol MAX_UPLOAD_BYTES). */
export const MAX_EXTRACT_BYTES = MAX_UPLOAD_BYTES;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string): string {
  let s = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, "");
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, l: string, t: string) => `\n\n${"#".repeat(Number(l))} ${t.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()}\n\n`);
  s = s.replace(/<li\b[^>]*>/gi, "\n- ").replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/li>/gi, "").replace(/<\/(p|div|section|article|ul|ol|table|blockquote|pre|header|footer|h[1-6])>/gi, "\n\n")
    .replace(/<\/(td|th)>/gi, " | ").replace(/<\/tr>/gi, "\n").replace(/<[^>]+>/g, "");
  return tidy(decodeEntities(s));
}

function tidy(s: string): string {
  return s.split("\n").map((l) => l.replace(/[ \t ]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const xmlText = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, ""));

export function docxToText(bytes: Uint8Array): string {
  const files = unzipSync(bytes, { filter: limitedFilter((f) => f.name === "word/document.xml") });
  const xml = files["word/document.xml"];
  if (!xml) throw new Error("not a DOCX file");
  const doc = strFromU8(xml);
  const out: string[] = [];
  for (const p of doc.match(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g) ?? []) {
    const style = /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1] ?? "";
    const text = (p.match(/<w:t(?: [^>]*)?>[\s\S]*?<\/w:t>|<w:tab\/>|<w:br\/>/g) ?? [])
      .map((r) => (r === "<w:tab/>" ? "\t" : r === "<w:br/>" ? "\n" : xmlText(r))).join("").trim();
    if (!text) { out.push(""); continue; }
    const h = /^(?:Heading|heading)\s?(\d)$/.exec(style) ?? (style === "Title" ? [, "1"] : null);
    out.push(h ? `\n${"#".repeat(Math.min(6, Number(h[1])))} ${text}\n` : /List/i.test(style) ? `- ${text}` : text);
  }
  return tidy(out.join("\n"));
}

export function xlsxToText(bytes: Uint8Array): string {
  const files = unzipSync(bytes, { filter: limitedFilter((f) => f.name.startsWith("xl/") && f.name.endsWith(".xml")) });
  const read = (n: string) => (files[n] ? strFromU8(files[n]!) : "");
  if (!files["xl/workbook.xml"]) throw new Error("not an XLSX file");
  const shared = (read("xl/sharedStrings.xml").match(/<si>[\s\S]*?<\/si>/g) ?? []).map((si) =>
    (si.match(/<t(?: [^>]*)?>[\s\S]*?<\/t>/g) ?? []).map(xmlText).join(""));
  const rels = new Map<string, string>();
  for (const m of read("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/g)) rels.set(m[1]!, m[2]!);
  for (const m of read("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*\bTarget="([^"]+)"[^>]*\bId="([^"]+)"/g)) rels.set(m[2]!, m[1]!);
  const sheets = [...read("xl/workbook.xml").matchAll(/<sheet\b[^>]*\bname="([^"]*)"[^>]*\br:id="([^"]+)"/g)];
  const out: string[] = [];
  sheets.forEach((m, i) => {
    const target = rels.get(m[2]!)?.replace(/^\/?xl\//, "") ?? `worksheets/sheet${i + 1}.xml`;
    const xml = read(`xl/${target}`);
    out.push(`## ${decodeEntities(m[1]!)}`);
    for (const row of xml.match(/<row\b[\s\S]*?<\/row>/g) ?? []) {
      const cells = (row.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) ?? []).map((c) => {
        const t = /\bt="([^"]+)"/.exec(c)?.[1];
        if (t === "inlineStr") return (c.match(/<t(?: [^>]*)?>[\s\S]*?<\/t>/g) ?? []).map(xmlText).join("");
        const v = /<v>([\s\S]*?)<\/v>/.exec(c)?.[1] ?? "";
        return t === "s" ? shared[Number(v)] ?? "" : decodeEntities(v);
      });
      if (cells.some((c) => c.trim())) out.push(cells.join(" | "));
    }
    out.push("");
  });
  return tidy(out.join("\n"));
}

export async function pdfToText(bytes: Uint8Array): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: false });
  return tidy((Array.isArray(text) ? text : [text]).join("\n\n"));
}

export function csvToText(s: string): string {
  return tidy(s.split(/\r?\n/).map((l) => l.split(",").map((c) => c.replace(/^"|"$/g, "").trim()).join(" | ")).join("\n"));
}

// Typed against the shared list: adding or removing a type on one side fails tsc on the other.
const EXT_MIME: Record<UploadExtension, string> = {
  pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", md: "text/markdown", markdown: "text/markdown",
  txt: "text/plain", html: "text/html", htm: "text/html", csv: "text/csv",
};
export const SUPPORTED_UPLOAD_EXTENSIONS = Object.keys(EXT_MIME);

export function guessMime(name: string, mime?: string | null): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (mime && mime !== "application/octet-stream") return mime.split(";")[0]!.trim().toLowerCase();
  return (EXT_MIME as Record<string, string>)[ext] ?? "application/octet-stream";
}

/** Extracts text by mime type (or file extension). Throws on unsupported types. */
export async function extractText(bytes: Uint8Array, mime: string, name = ""): Promise<string> {
  if (bytes.length > MAX_EXTRACT_BYTES) throw new Error("file too large");
  const m = guessMime(name, mime);
  if (m === "application/pdf") return pdfToText(bytes);
  if (m === EXT_MIME.docx) return docxToText(bytes);
  if (m === EXT_MIME.xlsx) return xlsxToText(bytes);
  const s = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  if (m === "text/html" || m === "application/xhtml+xml") return htmlToText(s);
  if (m === "text/csv") return csvToText(s);
  if (m.startsWith("text/") || m === "application/json") return tidy(s);
  throw new Error(`unsupported file type ${m}`);
}
