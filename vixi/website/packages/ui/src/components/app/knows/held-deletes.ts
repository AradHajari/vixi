// A deleted fact is held, not deleted, while its Undo is on offer: the list hides it and the server still has it, so
// Undo gives back the untouched original (its source, date and marks). The real delete goes out when the offer ends.
import type { MemNode } from "@hermes/client";

export interface HeldDelete { path: string; text: string }
export const heldKey = (path: string, text: string) => `${path}\n${text}`;

/** The tree without the held facts; every count on the way up drops with them. */
export function withoutHeld(tree: MemNode[], held: readonly HeldDelete[]): MemNode[] {
  if (!held.length) return tree;
  const keys = new Set(held.map((h) => heldKey(h.path, h.text)));
  const strip = (n: MemNode): MemNode => {
    const facts = n.facts.filter((f) => !keys.has(heldKey(n.path, f.text)));
    const children = n.children.map(strip);
    const gone = n.facts.length - facts.length + n.children.reduce((sum, c, i) => sum + c.count - children[i]!.count, 0);
    return gone ? { ...n, facts, children, count: Math.max(0, n.count - gone) } : n;
  };
  return tree.map(strip);
}

export interface HeldDeletesOpts {
  /** The real delete. `leaving`: the page is going away, so the request must outlive it. */
  send: (d: HeldDelete, opts: { leaving: boolean }) => Promise<unknown>;
  /** The held list changed. `settled`: that delete was answered (or failed: the fact is still there). */
  changed: (list: HeldDelete[], settled?: { item: HeldDelete; error?: unknown }) => void;
  /** The offer for this fact is over: take its Undo off the screen. */
  closing?: (key: string) => void;
  /** Undo is under the pointer or the keyboard right now: the offer is not over yet. */
  waiting?: () => boolean;
  ms?: number;
  /** Time the Undo takes to leave the screen; a press during it still counts. */
  grace?: number;
}

/** The held deletes and their timers. */
export class HeldDeletes {
  private items = new Map<string, HeldDelete & { timer: ReturnType<typeof setTimeout> }>();
  constructor(private o: HeldDeletesOpts) {}

  list(): HeldDelete[] { return [...this.items.values()].map(({ path, text }) => ({ path, text })); }

  hold(d: HeldDelete): string {
    const key = heldKey(d.path, d.text);
    const old = this.items.get(key);
    if (old) clearTimeout(old.timer);
    this.items.set(key, { ...d, timer: this.arm(key, this.o.ms ?? 8000) });
    this.o.changed(this.list());
    return key;
  }

  private arm(key: string, ms: number): ReturnType<typeof setTimeout> {
    return setTimeout(() => {
      const it = this.items.get(key);
      if (!it) return;
      if (this.o.waiting?.()) { it.timer = this.arm(key, 400); return; }
      this.o.closing?.(key);
      it.timer = setTimeout(() => void this.commit(key), this.o.grace ?? 250);
    }, ms);
  }

  /** Undo: nothing was sent, so there is nothing to put back. False when the delete already went out. */
  undo(key: string): boolean {
    const it = this.items.get(key);
    if (!it) return false;
    clearTimeout(it.timer);
    this.items.delete(key);
    this.o.changed(this.list());
    return true;
  }

  /** Sends the real delete, once. The fact stays hidden until the answer; a failure shows it again. */
  private async commit(key: string, leaving = false): Promise<void> {
    const it = this.items.get(key);
    if (!it) return;
    clearTimeout(it.timer);
    this.items.delete(key);
    const item = { path: it.path, text: it.text };
    try { await this.o.send(item, { leaving }); this.o.changed(this.list(), { item }); }
    catch (error) { this.o.changed(this.list(), { item, error }); }
  }

  /** The page is left or hidden: every held delete goes out now, so none is lost. */
  flush(): void {
    for (const key of [...this.items.keys()]) { this.o.closing?.(key); void this.commit(key, true); }
  }
}
