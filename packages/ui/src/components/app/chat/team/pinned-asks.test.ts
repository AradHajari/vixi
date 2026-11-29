import { afterEach, describe, expect, it } from "vitest";
import { scrollToAsk } from "./pinned-asks";

/** A card copy: where it lives (inert thread, pinned row, layer), laid out or not; records scroll + focus. */
function card(where: "thread" | "pinned" | "layer", o: { inert?: boolean; hidden?: boolean; laidOut?: boolean } = {}) {
  const log: string[] = [];
  const el = {
    where, log, inert: !!o.inert, hidden: !!o.hidden,
    get offsetParent() { return o.laidOut === false ? null : {}; },
    closest(sel: string) {
      if (sel === "[inert]") return el.inert ? el : null;
      if (sel.includes("pinned-asks") && where === "pinned") return el;
      if (sel.includes("member-layer") && where === "layer") return el;
      return null;
    },
    checkVisibility: () => !el.hidden,
    scrollIntoView: () => log.push("scroll"),
    focus: () => log.push("focus"),
  };
  return el;
}
const g = globalThis as unknown as Record<string, unknown>;
function page(cards: ReturnType<typeof card>[]) {
  const frames: Array<() => void> = [];
  g.document = { querySelectorAll: () => cards };
  g.CSS = { escape: (s: string) => s };
  g.requestAnimationFrame = (f: () => void) => { frames.push(f); return frames.length; };
  return { step: () => frames.splice(0).forEach((f) => f()), frames };
}
afterEach(() => { delete g.document; delete g.CSS; delete g.requestAnimationFrame; });

describe("“{n} more need you” lands focus on the ask's card in the main chat (scrollToAsk)", () => {
  it("waits while the main thread is still inert and hidden under the closing helper chat, then focuses it", () => {
    const thread = card("thread", { inert: true, hidden: true });
    const pinned = card("pinned");
    const pg = page([thread, pinned]);
    scrollToAsk("ask-1", true);
    expect(thread.log).toEqual([]);   // not focused into an inert subtree (a no-op that would leave focus on <body>)
    expect(pinned.log).toEqual([]);   // never the pinned copy that is about to unmount
    pg.step();
    expect(thread.log).toEqual([]);
    thread.inert = false; thread.hidden = false;   // the close landed: showRoot lifted inert + hidden
    pg.step();
    expect(thread.log).toEqual(["scroll", "focus"]);
    expect(pg.frames).toHaveLength(0);
  });
  it("skips the copy inside the helper layer and gives up after its tries", () => {
    const inLayer = card("layer");
    const pg = page([inLayer]);
    scrollToAsk("ask-1", true, 2);
    pg.step(); pg.step(); pg.step();
    expect(inLayer.log).toEqual([]);
    expect(pg.frames).toHaveLength(0);
  });
});
