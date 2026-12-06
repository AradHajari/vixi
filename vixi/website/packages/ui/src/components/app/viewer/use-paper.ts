"use client";
// The text of an open PDF, read once in the background (page by page, so the viewer never waits): per-page plain text for
// search, structured lines for the paper card, and the outline. All of it from the PDF.js document the viewer already loaded.
import { useEffect, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { analyzePaper, flattenOutline, linesOf, type Line, type Paper, type PaperOutlineItem } from "./paper";

export interface PaperText { texts: string[]; paper: Paper | null; outline: PaperOutlineItem[]; done: boolean }
const EMPTY: PaperText = { texts: [], paper: null, outline: [], done: false };
/** A 1,000-page book is not a paper: past this the text is read for search only, in the first pages. */
const MAX_PAGES = 400;

export function usePaperText(doc: PDFDocumentProxy | null): PaperText {
  const [state, setState] = useState<PaperText>(EMPTY);
  useEffect(() => {
    if (!doc) { setState(EMPTY); return; }
    let live = true;
    (async () => {
      const outline = await flattenOutline(await doc.getOutline().catch(() => null), async (dest) => {
        const d = typeof dest === "string" ? await doc.getDestination(dest) : dest;
        const ref = Array.isArray(d) ? d[0] : null;
        if (ref == null) return null;
        return typeof ref === "number" ? ref + 1 : (await doc.getPageIndex(ref)) + 1;
      });
      if (!live) return;
      const pages: Line[][] = [], texts: string[] = [];
      const n = Math.min(doc.numPages, MAX_PAGES);
      for (let i = 1; i <= n && live; i++) {
        const page = await doc.getPage(i);
        const tc = await page.getTextContent();
        const runs = (tc.items as Array<{ str?: string; transform?: number[]; width?: number }>)
          .filter((x) => typeof x.str === "string" && x.transform)
          .map((x) => ({ str: x.str!, size: Math.hypot(x.transform![2]!, x.transform![3]!), x: x.transform![4]!, w: x.width, y: -x.transform![5]! }));
        const lines = linesOf(runs, i);
        pages.push(lines);
        texts.push(lines.map((l) => l.text).join("\n"));
        page.cleanup();
        if (i === 1 || i % 8 === 0) setState({ texts: [...texts], paper: null, outline, done: false });
        if (i % 4 === 0) await new Promise((r) => setTimeout(r, 0)); // let scrolling breathe
      }
      if (!live) return;
      setState({ texts, paper: analyzePaper(pages, outline), outline, done: true });
    })().catch(() => { if (live) setState((s) => ({ ...s, done: true })); });
    return () => { live = false; };
  }, [doc]);
  return state;
}
