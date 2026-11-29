import { describe, expect, it } from "vitest";
import { CardSlots, cardShown, holdsFor, type ShownEl, type ShownEnv } from "./answer-timer-seen";

/** A stand-in DOM: elements with a parent, a box, `inert` / `visibility` / `opacity`, and a page that paints a stack. */
class El implements ShownEl {
  isConnected = true;
  inert = false;
  visibility = "visible";
  opacity = "1";
  kids: El[] = [];
  constructor(public name: string, public box = { left: 0, top: 0, right: 400, bottom: 120 }, public parentElement: El | null = null) {
    parentElement?.kids.push(this);
  }
  attrs: Record<string, string> = {};
  getAttribute(n: string) { return this.attrs[n] ?? null; }
  closest(sel: string) { for (let p: El | null = this; p; p = p.parentElement) if (sel === "[inert]" && p.inert) return p; return null; }
  contains(o: unknown): boolean { return o === this || this.kids.some((k) => k.contains(o)); }
  getBoundingClientRect() { return this.box; }
  checkVisibility() {
    for (let p: El | null = this; p; p = p.parentElement) if (p.visibility === "hidden" || p.opacity === "0") return false;
    return true;
  }
}
/** Hit-testing like a browser: the topmost painted element at the point, skipping inert and hidden ones. */
function page(layers: El[], visible = true): ShownEnv {
  const hittable = (e: El) => { for (let p: El | null = e; p; p = p.parentElement) if (p.inert || p.visibility === "hidden") return false; return true; };
  const inBox = (e: El, x: number, y: number) => x >= e.box.left && x <= e.box.right && y >= e.box.top && y <= e.box.bottom;
  const all = (e: El): El[] => [...e.kids.flatMap(all), e];   // deepest first
  return {
    visible, width: 390, height: 844,
    hit: (x, y) => { for (const top of [...layers].reverse()) for (const e of all(top)) if (hittable(e) && inBox(e, x, y)) return e; return null; },
  };
}
const holds = (slots: CardSlots<El>, env: ShownEnv) => holdsFor(slots.list(), {
  visible: env.visible, now: 10_000, lastActivity: 9_000, activeEl: null, kindOf: () => undefined, shown: (s) => cardShown(s.el, env),
});

describe("a helper's ask counts as seen only where a screen really shows it (answer-timer-seen)", () => {
  it("a card in the main thread, on screen and on top, is seen", () => {
    const thread = new El("thread", { left: 0, top: 0, right: 390, bottom: 700 });
    const card = new El("card", { left: 16, top: 400, right: 374, bottom: 560 }, thread);
    const slots = new CardSlots<El>();
    slots.add("ask-1", card, true, true);
    expect(holds(slots, page([thread]))).toEqual({ seen: ["ask-1"], reading: [] });
  });

  it("the hidden main thread behind an open helper chat sends no seen ping (inert + visibility:hidden, geometry kept)", () => {
    const thread = new El("thread", { left: 0, top: 0, right: 390, bottom: 700 });
    const card = new El("card", { left: 16, top: 400, right: 374, bottom: 560 }, thread);
    thread.inert = true; thread.visibility = "hidden";   // motion.ts hideRoot
    const slots = new CardSlots<El>();
    slots.add("ask-1", card, true, true);   // the IntersectionObserver still says "on screen"
    expect(holds(slots, page([thread])).seen).toEqual([]);
    // Even one of the two marks alone is enough.
    thread.visibility = "visible";
    expect(holds(slots, page([thread])).seen).toEqual([]);
    thread.inert = false; thread.visibility = "hidden";
    expect(holds(slots, page([thread])).seen).toEqual([]);
  });

  it("a card covered by the helper layer (drawn over it, the thread not yet hidden) sends no ping", () => {
    const thread = new El("thread", { left: 0, top: 0, right: 390, bottom: 700 });
    const card = new El("card", { left: 16, top: 400, right: 374, bottom: 560 }, thread);
    const layer = new El("member-layer", { left: 0, top: 0, right: 390, bottom: 844 });
    const slots = new CardSlots<El>();
    slots.add("ask-1", card, true, true);
    expect(holds(slots, page([thread, layer])).seen).toEqual([]);
    // Half pushed in (a phone push mid-way): the uncovered strip is enough to count.
    layer.box = { left: 200, top: 0, right: 390, bottom: 844 };
    expect(holds(slots, page([thread, layer])).seen).toEqual(["ask-1"]);
  });

  it("two renders of the same ask: only the visible one pings, and it keeps its registration when the hidden copy unmounts", () => {
    const thread = new El("thread", { left: 0, top: 0, right: 390, bottom: 700 });
    const hidden = new El("main-card", { left: 16, top: 400, right: 374, bottom: 560 }, thread);
    thread.inert = true; thread.visibility = "hidden";
    const dock = new El("pinned", { left: 0, top: 700, right: 390, bottom: 844 });
    const pinned = new El("pinned-card", { left: 16, top: 704, right: 374, bottom: 840 }, dock);
    const slots = new CardSlots<El>();
    const a = slots.add("ask-1", pinned, true, true);
    const b = slots.add("ask-1", hidden, true, true);
    expect(holds(slots, page([thread, dock]))).toEqual({ seen: ["ask-1"], reading: [] });   // once, from the pinned copy
    slots.remove(b);   // the hidden copy unmounts
    expect(slots.list()).toEqual([a]);
    expect(holds(slots, page([thread, dock])).seen).toEqual(["ask-1"]);
    slots.remove(a);
    expect(holds(slots, page([thread, dock])).seen).toEqual([]);
  });

  it("only the hidden copy left (the other asks folded into “N more need you”) → no ping", () => {
    const thread = new El("thread", { left: 0, top: 0, right: 390, bottom: 700 });
    const card = new El("card-c", { left: 16, top: 400, right: 374, bottom: 560 }, thread);
    thread.inert = true; thread.visibility = "hidden";
    const slots = new CardSlots<El>();
    slots.add("ask-c", card, true, true);
    expect(holds(slots, page([thread]))).toEqual({ seen: [], reading: [] });
  });

  it("a hidden tab (or an app in the background) sends nothing at all", () => {
    const thread = new El("thread", { left: 0, top: 0, right: 390, bottom: 700 });
    const card = new El("card", { left: 16, top: 400, right: 374, bottom: 560 }, thread);
    const slots = new CardSlots<El>();
    slots.add("ask-1", card, true, true);
    slots.add("root-1", new El("root-card", { left: 16, top: 100, right: 374, bottom: 200 }, thread), false, true);
    expect(holds(slots, page([thread], false))).toEqual({ seen: [], reading: [] });
    expect(cardShown(card, page([thread], false))).toBe(false);
  });

  it("scrolled out of view, transparent, disconnected or without an element: not shown", () => {
    const thread = new El("thread", { left: 0, top: 0, right: 390, bottom: 844 });
    const card = new El("card", { left: 16, top: 900, right: 374, bottom: 1000 }, thread);
    const env = page([thread]);
    expect(cardShown(card, env)).toBe(false);
    card.box = { left: 16, top: 400, right: 374, bottom: 560 };
    expect(cardShown(card, env)).toBe(true);
    thread.opacity = "0";   // the zoom fade's last frame
    expect(cardShown(card, env)).toBe(false);
    thread.opacity = "1"; card.isConnected = false;
    expect(cardShown(card, env)).toBe(false);
    expect(cardShown(null, env)).toBe(false);
  });

  it("the root's own approval behind an open helper chat is not 'being read' (its clock is not paused)", () => {
    const thread = new El("thread", { left: 0, top: 0, right: 390, bottom: 700 });
    const card = new El("root-card", { left: 16, top: 400, right: 374, bottom: 560 }, thread);
    const slots = new CardSlots<El>();
    slots.add("root-1", card, false, true);
    expect(holds(slots, page([thread])).reading).toEqual(["root-1"]);   // visible + recent activity
    thread.inert = true; thread.visibility = "hidden";
    expect(holds(slots, page([thread])).reading).toEqual([]);
  });

  it("a helper's ask the person is answering (reason typed, answer in flight, focus inside) is held: its clock stops", () => {
    const thread = new El("thread", { left: 0, top: 0, right: 390, bottom: 700 });
    const card = new El("card", { left: 16, top: 400, right: 374, bottom: 560 }, thread);
    const input = new El("reason", { left: 20, top: 420, right: 300, bottom: 450 }, card);
    const slots = new CardSlots<El>();
    slots.add("ask-1", card, true, true);
    const env = page([thread]);
    const at = (activeEl: unknown) => holdsFor(slots.list(), { visible: true, now: 10_000, lastActivity: 0, activeEl, kindOf: () => undefined, shown: (s) => cardShown(s.el, env) });
    expect(at(null)).toEqual({ seen: ["ask-1"], reading: [] });            // nobody touching it: counts down
    expect(at(input)).toEqual({ seen: ["ask-1"], reading: ["ask-1"] });    // reason field focused: held
    card.attrs["data-answering"] = "1";
    expect(at(null)).toEqual({ seen: ["ask-1"], reading: ["ask-1"] });     // reason typed / Deny sent: held even when blurred
  });

  it("is a helper by any copy's registration", () => {
    const slots = new CardSlots<El>();
    const el = new El("x");
    slots.add("ask-1", el, false, true);
    expect(slots.isHelper("ask-1")).toBe(false);
    const h = slots.add("ask-1", new El("y"), true, true);
    expect(slots.isHelper("ask-1")).toBe(true);
    slots.remove(h);
    expect(slots.isHelper("ask-1")).toBe(false);
    expect(slots.watches(el)).toBe(true);
  });
});
