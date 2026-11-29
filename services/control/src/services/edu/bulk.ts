// Bulk upload of paper work (contract §2.2 bulk + §6 name-box OCR): expand PDFs into page images, split into one
// chunk per student, and propose a roster match (name box OCR or file name, Jaro-Winkler ≥ 0.88, unique).
import type { Ctx } from "../../context";
import type { AssignmentRow } from "./grading";
import { classRoster, matchRoster } from "./grader";
import { canReadBlob, getBlobRow } from "../blob-rows";
import { putRenderedPage } from "./media";
import { invalid, notFound } from "../../lib/errors";

export interface DraftPage { blob: string; w: number; h: number; questionIds: string[] }
export interface DraftEntry { studentId: string | null; studentName: string; pages: DraftPage[]; matchedBy: "name_box" | "filename" | "name" | null; readName?: string | null }
export interface BulkItem { key: string; filename?: string; studentName?: string }

const MAX_PAGES = 600;

/** Each input blob as page images (PDF pages are rendered and stored as new blobs owned by `ownerId`). */
export async function expandBlobs(ctx: Ctx, ownerId: string, items: BulkItem[]): Promise<{ item: BulkItem; pages: DraftPage[] }[]> {
  const out: { item: BulkItem; pages: DraftPage[] }[] = [];
  let total = 0;
  for (const item of items) {
    const row = await getBlobRow(ctx, item.key);
    if (!row || !(await canReadBlob(ctx, ownerId, row))) throw notFound(`Blob not found: ${item.key}`);
    let pages: DraftPage[];
    if (row.mime === "application/pdf") {
      const obj = await ctx.blobs.get(row.key);
      if (!obj) throw notFound(`Blob not found: ${item.key}`);
      const rendered = await ctx.edu.pdf.render(obj.body, { dpi: 150, maxPx: 1600 });
      pages = [];
      for (const p of rendered) {
        const b = await putRenderedPage(ctx, ownerId, p.image, p.w, p.h);
        pages.push({ blob: b.key, w: p.w, h: p.h, questionIds: [] });
      }
    } else if (row.mime.startsWith("image/")) {
      pages = [{ blob: row.key, w: row.width ?? 0, h: row.height ?? 0, questionIds: [] }];
    } else throw invalid(`Not an image or PDF: ${item.key}`);
    total += pages.length;
    if (total > MAX_PAGES) throw invalid(`At most ${MAX_PAGES} pages per upload`);
    out.push({ item, pages });
  }
  return out;
}

const fileStem = (f?: string) => (f ?? "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_\-.]+/g, " ").replace(/\d+/g, " ").trim();

export async function bulkDraft(ctx: Ctx, a: AssignmentRow, teacherId: string, b: { items: BulkItem[]; split: "per_file" | "pages_per_student"; pagesPerStudent?: number; matchBy: "name_box" | "filename" }): Promise<DraftEntry[]> {
  const files = await expandBlobs(ctx, teacherId, b.items);
  let chunks: { item?: BulkItem; pages: DraftPage[] }[];
  if (b.split === "per_file") chunks = files;
  else {
    const n = b.pagesPerStudent ?? 0;
    if (!Number.isInteger(n) || n < 1 || n > 50) throw invalid("pagesPerStudent must be 1..50");
    const all = files.flatMap((f) => f.pages);
    chunks = [];
    for (let i = 0; i < all.length; i += n) chunks.push({ pages: all.slice(i, i + n) });
  }
  // Pages map to questions by the template regions when the page count matches the template.
  const qByPage = new Map<number, string[]>();
  for (const q of a.questions) if (q.region) qByPage.set(q.region.page, [...(qByPage.get(q.region.page) ?? []), q.id]);
  const roster = await classRoster(ctx, a.classId);
  const taken = new Set<string>();
  // Name boxes are read concurrently (one vision call each, up to 2 for a photo), then matched in page order.
  const needsRead = (c: (typeof chunks)[number]) => !c.item?.studentName && !(b.matchBy === "filename" && c.item?.filename) && b.matchBy === "name_box" && !!c.pages[0];
  const reads = new Map<number, string | null>();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(ctx.env.EDU_NAME_READ_CONCURRENCY, chunks.length) }, async () => {
    for (let i = next++; i < chunks.length; i = next++) {
      if (!needsRead(chunks[i]!)) continue;
      const obj = await ctx.blobs.get(chunks[i]!.pages[0]!.blob).catch(() => null);
      reads.set(i, obj && /^image\/(jpeg|png|webp)$/.test(obj.mime) ? await ctx.edu.grader.readName(teacherId, obj.body).catch(() => null) : null);
    }
  }));
  const draft: DraftEntry[] = [];
  for (const [ci, c] of chunks.entries()) {
    const pages = c.pages.map((p, i) => ({ ...p, questionIds: qByPage.get(i + 1) ?? [] }));
    let name: string | null = null, matchedBy: DraftEntry["matchedBy"] = null, read: string | null | undefined;
    if (c.item?.studentName) { name = c.item.studentName; matchedBy = "name"; }
    else if (b.matchBy === "filename" && c.item?.filename) { name = fileStem(c.item.filename); matchedBy = "filename"; }
    else if (needsRead(c)) {
      read = reads.get(ci) ?? null;
      name = read; matchedBy = "name_box";
    }
    let studentId = matchRoster(name, roster.filter((r) => !taken.has(r.id)));
    if (studentId) taken.add(studentId);
    if (!studentId) matchedBy = null;
    const rosterName = studentId ? roster.find((r) => r.id === studentId)!.name : null;
    draft.push({ studentId, studentName: rosterName ?? name ?? "", pages, matchedBy, ...(read !== undefined ? { readName: read } : {}) });
  }
  return draft;
}
