import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Week view at 1280 px with every panel open leaves ~55 px per day: the header's weekday + 28 px number circle overflowed
// into the next column (worse with de/ar weekday names). The header is a size container and stacks below 96 px.
const css = readFileSync(new URL("./calendar.css", import.meta.url), "utf8");
const rule = (sel: string) => new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[2] ?? "";

describe("calendar day header in a narrow column", () => {
  it("is a size container that clips instead of spilling into the next day", () => {
    expect(rule(".cal-dayhead")).toMatch(/container-type: inline-size/);
    expect(rule(".cal-dayhead")).toMatch(/overflow: hidden/);
    expect(rule(".cal-dayhead-btn")).toMatch(/max-width: 100%/);
    expect(rule(".cal-dayhead-dow")).toMatch(/text-overflow: ellipsis/);
    expect(rule(".cal-dayhead-btn:focus-visible")).toMatch(/outline-offset: -\d+px/); // the clip must not cut the focus ring
  });
  it("stacks weekday over number below 96 px, and the stacked header fits the 44 px row", () => {
    const m = /@container \(max-width: (\d+)px\) \{([\s\S]*?)\n\}/.exec(css.slice(css.indexOf(".cal-dayhead[data-today]")));
    expect(Number(m?.[1])).toBeGreaterThanOrEqual(92); // "الخميس" + gap + circle + padding needs ~91 px side by side
    expect(m?.[2]).toMatch(/\.cal-dayhead-btn \{[^}]*flex-direction: column/);
    const num = Number(/\.cal-dayhead-num \{[^}]*height: (\d+)px/.exec(m![2]!)?.[1]);
    expect(num + 11 * 1.25 + 2).toBeLessThanOrEqual(44);
  });
});
