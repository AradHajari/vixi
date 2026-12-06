// Draws PDF pages for the viewer. Owns every canvas: a tiny placeholder per page (drawn first, ~160 px wide, kept for the
// whole document) and crisp renders in a pixel-budgeted LRU (so scrolling back is instant and memory is bounded). A crisp
// render happens on an off-DOM canvas and is swapped into the page slot in one step, so a page never blinks blank.
// At most two renders run at once, nearest the reader first; crisp work pauses while the reader is flinging.
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import { CostLru } from "./layout";

const LOW_W = 160;
const MAX_RUNNING = 2;

export interface SlotHooks {
  /** Placeholder drawn (or cached). */
  onLow?: () => void;
  /** Crisp canvas in the slot. */
  onCrisp?: () => void;
  onError?: () => void;
}

interface Job { n: number; key: string; pxW: number; slot: HTMLElement; hooks: SlotHooks; stage: "low" | "crisp"; task?: RenderTask; dead?: boolean; busy?: boolean }

export class PageRenderer {
  private pages = new Map<number, Promise<PDFPageProxy>>();
  private low = new Map<number, HTMLCanvasElement>();
  private crisp: CostLru<HTMLCanvasElement>;
  private jobs = new Map<string, Job>();
  private running = 0;
  private rank = new Map<number, number>();
  private paused = false;
  private destroyed = false;
  /** Page size in PDF points, reported once per page. */
  onSize: (n: number, w: number, h: number) => void = () => {};

  constructor(private doc: PDFDocumentProxy, private maxPx: number, budgetPx: number, private dpr: () => number) {
    this.crisp = new CostLru(budgetPx, (c) => { c.width = 0; c.height = 0; });
  }

  private page(n: number): Promise<PDFPageProxy> {
    let p = this.pages.get(n);
    if (!p) {
      p = this.doc.getPage(n);
      this.pages.set(n, p);
      if (this.pages.size > 24) { // bound what PDF.js keeps per page
        const [old] = this.pages;
        if (old && old[0] !== n) { this.pages.delete(old[0]); void old[1].then((pg) => pg.cleanup()).catch(() => {}); }
      }
    }
    return p;
  }

  /** Reader position: pages nearest the front are drawn first (`order` is a list of page indexes, 0-based, best first). */
  setOrder(order: number[]) {
    this.rank = new Map(order.map((n, i) => [n + 1, i]));
    this.pump();
  }

  setPaused(p: boolean) { const was = this.paused; this.paused = p; if (was && !p) this.pump(); }

  /** Zoom or resize changed the pixel width: crisp renders of other widths are useless. */
  dropCrispExcept(pxW: number) {
    for (const k of this.crisp.keys()) if (!k.endsWith(`@${pxW}`)) this.crisp.delete(k);
  }

  /** Puts page `n` in `slot` as soon as possible and keeps improving it; returns the cancel function. */
  mount(n: number, pxW: number, slot: HTMLElement, hooks: SlotHooks): () => void {
    const key = `${n}@${pxW}`;
    const hit = this.crisp.get(key);
    if (hit) { this.put(slot, hit); hooks.onCrisp?.(); return () => this.unmount(slot); }
    const low = this.low.get(n);
    if (low) { this.put(slot, low); hooks.onLow?.(); }
    const job: Job = { n, key, pxW, slot, hooks, stage: low ? "crisp" : "low" };
    const prev = this.jobs.get(key);
    if (prev) { prev.dead = true; prev.task?.cancel(); }
    this.jobs.set(key, job);
    this.pump();
    return () => { job.dead = true; job.task?.cancel(); if (this.jobs.get(key) === job) this.jobs.delete(key); this.unmount(slot); };
  }

  retry(n: number, pxW: number, slot: HTMLElement, hooks: SlotHooks): () => void {
    this.pages.delete(n);
    return this.mount(n, pxW, slot, hooks);
  }

  private put(slot: HTMLElement, c: HTMLCanvasElement) {
    if (slot.firstChild !== c || slot.childNodes.length !== 1) slot.replaceChildren(c);
  }
  private unmount(slot: HTMLElement) { slot.replaceChildren(); }

  private pick(): Job | null {
    let best: Job | null = null;
    for (const j of this.jobs.values()) {
      if (j.dead || j.task || j.busy) continue;
      if (j.stage === "crisp" && this.paused) continue;
      const better = !best
        || (j.stage === "low" && best.stage === "crisp")
        || (j.stage === best.stage && (this.rank.get(j.n) ?? 1e9) < (this.rank.get(best.n) ?? 1e9));
      if (better) best = j;
    }
    return best;
  }

  private pump() {
    while (!this.destroyed && this.running < MAX_RUNNING) {
      const j = this.pick();
      if (!j) return;
      j.busy = true;
      this.running++;
      void this.run(j).finally(() => { this.running--; j.busy = false; this.pump(); });
    }
  }

  private async run(j: Job): Promise<void> {
    try {
      const page = await this.page(j.n);
      if (j.dead || this.destroyed) return;
      const base = page.getViewport({ scale: 1 });
      this.onSize(j.n, base.width, base.height);
      if (j.stage === "low") {
        const c = document.createElement("canvas");
        const vp = page.getViewport({ scale: LOW_W / base.width });
        c.width = Math.max(1, Math.floor(vp.width)); c.height = Math.max(1, Math.floor(vp.height));
        const t = page.render({ canvas: c, viewport: vp });
        j.task = t;
        await t.promise;
        j.task = undefined;
        if (this.destroyed) { c.width = 0; return; }
        this.low.set(j.n, c);
        if (j.dead) return;
        this.put(j.slot, c);
        j.hooks.onLow?.();
        j.stage = "crisp";
        return; // pump() picks the crisp stage (still queued) in priority order
      }
      const vp1 = page.getViewport({ scale: j.pxW / base.width });
      let d = Math.min(this.dpr(), 2);
      if (vp1.width * vp1.height * d * d > this.maxPx) d = Math.sqrt(this.maxPx / (vp1.width * vp1.height));
      const vp = page.getViewport({ scale: (j.pxW / base.width) * d });
      const c = document.createElement("canvas");
      c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      const t = page.render({ canvas: c, viewport: vp });
      j.task = t;
      await t.promise;
      j.task = undefined;
      if (this.destroyed) { c.width = 0; return; }
      this.crisp.set(j.key, c, c.width * c.height);
      this.jobs.delete(j.key);
      if (j.dead) return;
      this.put(j.slot, c);
      j.hooks.onCrisp?.();
    } catch (e) {
      j.task = undefined;
      const cancelled = (e as { name?: string } | null)?.name === "RenderingCancelledException";
      if (!cancelled && !j.dead && !this.destroyed) { this.jobs.delete(j.key); j.hooks.onError?.(); }
    }
  }

  /** The page's text, for the lazy selectable layer. */
  async textPage(n: number): Promise<PDFPageProxy> { return this.page(n); }

  destroy() {
    this.destroyed = true;
    for (const j of this.jobs.values()) { j.dead = true; j.task?.cancel(); }
    this.jobs.clear();
    this.crisp.clear();
    for (const c of this.low.values()) { c.width = 0; c.height = 0; }
    this.low.clear();
    this.pages.clear();
  }
}
