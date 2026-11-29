// The PDF code behind Education: page images, the worksheet template and the feedback PDF.
import { writeFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { feedbackPageHtml } from "../src/services/edu/batches";
import { mdToHtml } from "../src/services/edu/export";
import { buildTemplatePdf, htmlToPdf, NAME_BOX, PdfiumRenderer } from "../src/services/edu/pdf";

const r = new PdfiumRenderer();
/** The text a reader can select in the PDF. */
async function textOf(pdf: Buffer) {
  const doc = await (await (await import("@hyzyla/pdfium")).PDFiumLibrary.init()).loadDocument(pdf);
  try { return [...doc.pages()].map((p) => p.getText()).join("\n"); } finally { doc.destroy(); }
}
const save = (name: string, b: Buffer) => { if (process.env.PDF_SAMPLE_DIR) writeFileSync(`${process.env.PDF_SAMPLE_DIR}/${name}`, b); };
const doc = (html: string, studentName = "Ana Núñez") => feedbackPageHtml({ title: "t", studentName, total: "8 / 10", md: "", rows: [], html }, "Algebra quiz 2");

describe("page images", () => {
  it("renders colours in the right order on white, scaled and capped", async () => {
    const { pdf } = await buildTemplatePdf("T", []);
    const [full] = await r.render(pdf, { dpi: 72 });
    expect([full!.w, full!.h]).toEqual([612, 792]);
    const [capped] = await r.render(pdf, { dpi: 600 });
    expect(Math.max(capped!.w, capped!.h)).toBe(1600);
    const red = await htmlToPdf(['<p><a href="https://x.io">x</a></p>']);
    expect(red.subarray(0, 5).toString()).toBe("%PDF-");
    const px = await sharp(full!.image).extract({ left: 600, top: 780, width: 1, height: 1 }).raw().toBuffer();
    expect([...px].every((v) => v > 250)).toBe(true);
    // A PDF that paints the page red.
    const body = "1 0 0 rg 0 0 100 100 re f";
    const raw = `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]/Contents 4 0 R>>endobj 4 0 obj<</Length ${body.length}>>stream\n${body}\nendstream endobj\ntrailer<</Root 1 0 R>>`;
    const [c] = await r.render(Buffer.from(raw), { dpi: 72 });
    const [R, G, B] = await sharp(c!.image).extract({ left: 50, top: 50, width: 1, height: 1 }).raw().toBuffer();
    expect(R).toBeGreaterThan(240); expect(G).toBeLessThan(20); expect(B).toBeLessThan(20);
  });
});

describe("worksheet template", () => {
  it("has the title, name box, every question and a region on each question's page", async () => {
    const qs = Array.from({ length: 6 }, (_, i) => ({ id: `q${i}`, label: String(i + 1), prompt_md: `Question (${i + 1}) \\ text. `.repeat(12), points: 5 }));
    const { pdf, regions } = await buildTemplatePdf("Unit (3) test", qs as any);
    save("template.pdf", pdf);
    const pages = await r.pageCount(pdf);
    expect(pages).toBeGreaterThan(1);
    expect(Object.values(regions).every((x) => x.page >= 1 && x.page <= pages)).toBe(true);
    const text = await textOf(pdf);
    expect(text).toContain("Unit (3) test");
    expect(text).toContain("Question (6) \\ text.");
    expect(text).toContain(`page 1 of ${pages}`);
    // The name box's left edge is drawn where NAME_BOX says it is.
    const [p1] = await r.render(pdf, { pages: [0] });
    save("template.jpg", p1!.image);
    const strip = await sharp(p1!.image).greyscale().extract({ left: Math.round(NAME_BOX[0] * p1!.w) - 3, top: Math.round((NAME_BOX[1] + NAME_BOX[3] / 2) * p1!.h), width: 7, height: 1 }).raw().toBuffer();
    expect(Math.min(...strip)).toBeLessThan(220);
  });
});

describe("feedback PDF", () => {
  it("keeps every piece of content, in every script, and starts each student on a new page", async () => {
    const q = (n: number, html: string) => `<section class="q"><h3><span>Q${n}.</span> <span class="pts">4 / 5</span></h3>${html}</section>`;
    const html = `<p><strong>Total:</strong> 8 / 10</p>`
      + q(1, `${mdToHtml("Solve $x^2-5x+6=0$ and **show** your *work*:\n\n$$x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}$$")}<ul><li>Sign error (-1)</li><li>Clear steps (+1)</li></ul>${mdToHtml("It costs $5 and $10. See [the notes](https://example.com/n).\n\n1. first\n2. second\n\n> quoted\n\nUse `f(x)`:\n\n```\ny = 1\n```")}`)
      + q(2, mdToHtml("Scripts: Ελληνικά, Привет, שלום עולם, سلام دنیا, हिन्दी, ไทย, 中文 日本語 한국어."));
    const pdf = await htmlToPdf([await doc(html), await doc("<p>Second student</p>", "李雷")]);
    save("feedback.pdf", pdf);
    expect(await r.pageCount(pdf)).toBe(2);
    const pages = await r.render(pdf);
    pages.forEach((p, i) => save(`feedback-${i + 1}.jpg`, p.image));
    const text = await textOf(pdf);
    for (const s of ["Ana Núñez", "Algebra quiz 2", "Total:", "Q1.", "4 / 5", "show", "Sign error (-1)", "Clear steps (+1)", "costs $5 and $10", "the notes", "second", "quoted", "f(x)", "y = 1", "Привет", "Made with Vixi AI", "Second student", "李雷", "中文"]) expect(text).toContain(s);
  });

  it("treats what people wrote as text, never as Typst code", async () => {
    const evil = '#read("/etc/passwd") "; panic("x") \\" #{ 1 + 1 } $a$ <b>bold</b> [x] @ref // c /* d */ \\u{41}';
    const text = (await textOf(await htmlToPdf([await doc(mdToHtml(evil), evil)]))).replace(/\s+/g, " ");
    for (const s of ['#read("/etc/passwd")', 'panic("x")', "#{ 1 + 1 }", "<b>bold</b>", "// c /* d */", "\\u{41}"]) expect(text).toContain(s);
    expect(text).not.toContain("root:");
  });

  it("flows long feedback over several pages and survives odd markup", async () => {
    const long = await htmlToPdf([await doc(`<section class="q">${"<p>A long line of feedback that has to wrap and break across pages.</p>".repeat(80)}</section>`)]);
    expect(await r.pageCount(long)).toBeGreaterThan(1);
    expect(await textOf(await htmlToPdf(["<p>a < b</p></div><ul></ul><blink>kept</blink>", ""]))).toMatch(/a < b[\s\S]*kept/);
  });
});
