// PDF pages → images (grading, bulk split) with pdfium, the feedback PDF with Typst, and the printable assignment template
// (written directly). pdfium is wasm (@hyzyla/pdfium, MIT; pdfium itself is BSD/Apache-2.0); Typst is a native module with
// its own text shaping, right-to-left text and font fallback (Apache-2.0). Both load on first use. The fonts come from the
// image (Dockerfile) or the developer's system.
import { existsSync } from "node:fs";
import { deflateSync } from "node:zlib";
import type { AssignmentQuestion } from "@hermes/protocol";
import sharp from "sharp";
import { htmlToTypst } from "./html-typst";

let lib: Promise<import("@hyzyla/pdfium").PDFiumLibrary> | null = null;
const pdfium = () => (lib ??= import("@hyzyla/pdfium").then((m) => m.PDFiumLibrary.init()).catch((err) => { lib = null; throw err; }));

export interface RenderedPage { image: Buffer; mime: "image/jpeg"; w: number; h: number }
export interface PdfRenderer {
  pageCount(pdf: Buffer): Promise<number>;
  /** 150 dpi, longest side capped at maxPx (contract §6: 1600). */
  render(pdf: Buffer, o?: { dpi?: number; maxPx?: number; pages?: number[] }): Promise<RenderedPage[]>;
}

export const isPdf = (b: Buffer) => b.subarray(0, 5).toString("latin1") === "%PDF-";

export class PdfiumRenderer implements PdfRenderer {
  async pageCount(pdf: Buffer) {
    const doc = await (await pdfium()).loadDocument(pdf);
    try { return doc.getPageCount(); } finally { doc.destroy(); }
  }
  async render(pdf: Buffer, o: { dpi?: number; maxPx?: number; pages?: number[] } = {}) {
    const doc = await (await pdfium()).loadDocument(pdf);
    const out: RenderedPage[] = [];
    try {
      const n = doc.getPageCount();
      const which = o.pages ?? Array.from({ length: n }, (_, i) => i);
      for (const i of which) {
        if (i < 0 || i >= n) continue;
        const page = doc.getPage(i);
        const { originalWidth, originalHeight } = page.getOriginalSize();
        let scale = (o.dpi ?? 150) / 72;
        const longest = Math.max(originalWidth, originalHeight) * scale;
        const cap = o.maxPx ?? 1600;
        if (longest > cap) scale *= cap / longest;
        // Form fields too: a filled-in worksheet keeps its answers in them.
        const r = await page.render({ scale, renderFormFields: true, render: toJpeg });
        out.push({ image: Buffer.from(r.data), mime: "image/jpeg", w: r.width, h: r.height });
      }
    } finally {
      doc.destroy();
    }
    return out;
  }
}
const toJpeg = (b: { data: Uint8Array; width: number; height: number }) =>
  sharp(b.data, { raw: { width: b.width, height: b.height, channels: 4 } }).flatten({ background: "#fff" }).jpeg({ quality: 85 }).toBuffer();

// ── HTML → PDF (feedback exports) ─────────────────────────────────────────────
const FONT_DIRS = ["/usr/share/fonts", "/usr/local/share/fonts", "/System/Library/Fonts", "/Library/Fonts"];
/** Typst reads files only under this path; nothing is there except the formula images mapped into it. */
const TYPST_ROOT = "/vixi-feedback-pdf";
type Typst = import("@myriaddreamin/typst-ts-node-compiler").NodeCompiler;
let typst: Promise<Typst> | null = null;
/** One compiler, because it reads every font when it is made. */
const compiler = () => (typst ??= import("@myriaddreamin/typst-ts-node-compiler").then(({ NodeCompiler }) =>
  NodeCompiler.create({ workspace: TYPST_ROOT, fontArgs: [{ fontPaths: FONT_DIRS.filter((d) => existsSync(d)) }] })).catch((err) => { typst = null; throw err; }));

/** Lays out each feedback page (html-typst.ts) on US Letter and joins them, every document starting on a new page. */
export async function htmlToPdf(docs: string[]): Promise<Buffer> {
  const c = await compiler();
  // From here on nothing awaits, so two exports never mix their images.
  try {
    let n = 0;
    const image = (png: Buffer) => { const path = `/f${n++}.png`; c.mapShadow(TYPST_ROOT + path, png); return path; };
    const main = [
      `#set page(width: ${PAGE_W}pt, height: ${PAGE_H}pt, margin: ${MARGIN}pt)`,
      `#set text(size: 11pt, fill: rgb("#16181d"), font: ("Noto Sans", "Noto Sans CJK SC", "Helvetica Neue", "Arial"), fallback: true)`,
      "#set par(leading: 0.6em)",
      "#set block(spacing: 0.8em)",
      ...docs.map((html, i) => `${i ? "#pagebreak()\n" : ""}#${htmlToTypst(html, image, PAGE_W - 2 * MARGIN)}`),
    ].join("\n");
    const r = c.compile({ mainFileContent: main });
    if (!r.result) throw new Error(`feedback PDF: ${JSON.stringify(r.takeDiagnostics()?.shortDiagnostics ?? []).slice(0, 500)}`);
    return Buffer.from(c.pdf(r.result));
  } finally {
    c.resetShadow();
    c.evictCache(10);
  }
}

// ── template PDF ───────────────────────────────────────────────────────────────
const PAGE_W = 612, PAGE_H = 792, MARGIN = 54; // US Letter, 0.75 in margins
/** Name box on page 1, as fractions of the page (also what bulk split OCRs). */
export const NAME_BOX: [number, number, number, number] = [MARGIN / PAGE_W, 60 / PAGE_H, 0.55, 40 / PAGE_H];

const pdfText = (s: string) => s.replace(/[^\x20-\x7e]/g, "?").replace(/([\\()])/g, "\\$1");
/** Markdown/LaTeX → plain text for print (the template is a writing surface, not a rendered page). */
export const plain = (md: string) => md.replace(/\$\$?([^$]+)\$\$?/g, "$1").replace(/[*_`#>]/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim();
function wrap(s: string, maxChars: number): string[] {
  const out: string[] = [];
  for (const para of s.split(/\n+/)) {
    let line = "";
    for (const w of para.split(/\s+/)) {
      if ((line + " " + w).trim().length > maxChars) { if (line) out.push(line); line = w; } else line = (line + " " + w).trim();
    }
    if (line) out.push(line);
  }
  return out;
}

/**
 * Builds a printable worksheet: title, a name box (NAME_BOX), and for each question its prompt and an answer area.
 * Returns the PDF and each question's region (page 1-based, box as page fractions) for grading.
 */
export async function buildTemplatePdf(title: string, questions: AssignmentQuestion[]): Promise<{ pdf: Buffer; regions: Record<string, { page: number; box: [number, number, number, number] }> }> {
  const pages: string[] = [];
  const regions: Record<string, { page: number; box: [number, number, number, number] }> = {};
  let ops: string[] = [];
  let y = PAGE_H - MARGIN;
  const text = (x: number, yy: number, s: string, size = 11, f = "F1") => ops.push(`BT /${f} ${size} Tf ${x} ${yy} Td (${pdfText(s)}) Tj ET`);
  const rect = (x: number, yy: number, w: number, h: number) => ops.push(`0.6 G 0.8 w ${x} ${yy} ${w} ${h} re S 0 G`);
  const newPage = () => { pages.push(ops.join("\n")); ops = []; y = PAGE_H - MARGIN; };

  text(MARGIN, PAGE_H - 44, title.slice(0, 80), 16, "F2"); // baseline 44 pt from the top: clear of NAME_BOX (60 pt)
  const [nx, ny, nw, nh] = NAME_BOX;
  rect(nx * PAGE_W, PAGE_H - (ny + nh) * PAGE_H, nw * PAGE_W, nh * PAGE_H);
  text(nx * PAGE_W + 6, PAGE_H - ny * PAGE_H - 12, "Name", 8);
  y = PAGE_H - (ny + nh) * PAGE_H - 24;

  for (const q of questions) {
    const lines = wrap(`${q.label}. ${plain(q.prompt_md)}  (${q.points} pt${q.points === 1 ? "" : "s"})`, 95);
    const boxH = Math.max(90, Math.min(300, 60 + q.points * 30));
    if (y - lines.length * 14 - boxH - 10 < MARGIN) newPage();
    for (const l of lines) { text(MARGIN, y, l, 11); y -= 14; }
    y -= 4;
    const top = y;
    rect(MARGIN, top - boxH, PAGE_W - 2 * MARGIN, boxH);
    regions[q.id] = { page: pages.length + 1, box: [MARGIN / PAGE_W, (PAGE_H - top) / PAGE_H, (PAGE_W - 2 * MARGIN) / PAGE_W, boxH / PAGE_H] };
    y = top - boxH - 18;
  }
  newPage();
  const full = pages.map((content, i) => {
    const footer = `BT /F1 8 Tf ${MARGIN} 30 Td (${pdfText(`${title.slice(0, 60)}  -  page ${i + 1} of ${pages.length}`)}) Tj ET`;
    return `${content}\n${footer}`;
  });
  return { pdf: writePdf(full), regions };
}

/** A PDF of these page content streams, with Helvetica as F1 and Helvetica-Bold as F2 (built into every PDF reader). */
function writePdf(contents: string[]): Buffer {
  const font = (name: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
  const pageId = (i: number) => 5 + i * 2;
  const objects: Buffer[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${contents.length} /Kids [${contents.map((_, i) => `${pageId(i)} 0 R`).join(" ")}] >>`,
    font("Helvetica"), font("Helvetica-Bold"),
  ].map((o) => Buffer.from(o, "latin1"));
  contents.forEach((c, i) => {
    const z = deflateSync(Buffer.from(c, "latin1"));
    objects.push(
      Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId(i) + 1} 0 R >>`, "latin1"),
      Buffer.concat([Buffer.from(`<< /Length ${z.length} /Filter /FlateDecode >>\nstream\n`), z, Buffer.from("\nendstream")]),
    );
  });
  const parts = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  let at = parts[0]!.length;
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(at);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from("\nendobj\n")]);
    parts.push(b);
    at += b.length;
  });
  const size = objects.length + 1;
  parts.push(Buffer.from(`xref\n0 ${size}\n0000000000 65535 f \n${offsets.map((x) => `${String(x).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return Buffer.concat(parts);
}
