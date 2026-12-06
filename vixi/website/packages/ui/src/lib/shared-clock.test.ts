import { describe, expect, it } from "vitest";
import { alignToClock, installSharedClock } from "./shared-clock";

const anim = (iterations: number) => ({ startTime: 123 as number | null, effect: { getTiming: () => ({ iterations }) } as unknown as AnimationEffect });

describe("shared clock", () => {
  it("puts an endless sheen, breathe and spin on the page clock", () => {
    for (const n of ["vx-sheen", "vx-breathe", "vx-spin"]) { const a = anim(Infinity); expect(alignToClock(a, n)).toBe(true); expect(a.startTime).toBe(0); }
  });
  it("leaves one-shot, bounded and unrelated animations alone", () => {
    const once = anim(1); expect(alignToClock(once, "vx-sheen")).toBe(false); expect(once.startTime).toBe(123);
    const other = anim(Infinity); expect(alignToClock(other, "vixi-float")).toBe(false); expect(other.startTime).toBe(123);
    expect(alignToClock(anim(Infinity), undefined)).toBe(false);
  });
  it("aligns on animationstart and installs once", () => {
    const listeners: Array<(e: Event) => void> = [];
    const doc = { addEventListener: (_: string, f: (e: Event) => void) => listeners.push(f), removeEventListener: () => undefined } as unknown as Document;
    const off = installSharedClock(doc); installSharedClock(doc);
    expect(listeners).toHaveLength(1);
    const a = Object.assign(anim(Infinity), { animationName: "vx-sheen" });
    listeners[0]!({ animationName: "vx-sheen", target: { getAnimations: () => [a] } } as unknown as Event);
    expect(a.startTime).toBe(0);
    off();
  });
});
