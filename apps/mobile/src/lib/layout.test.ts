import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CONTENT_MAX_WIDTH, contentMaxWidth } from "./layout";

describe("wide layout", () => {
  it("leaves phones alone and caps iPad widths", () => {
    expect(contentMaxWidth(390)).toBeUndefined();
    expect(contentMaxWidth(699)).toBeUndefined();
    expect(contentMaxWidth(820)).toBe(CONTENT_MAX_WIDTH);
    expect(contentMaxWidth(1366)).toBe(CONTENT_MAX_WIDTH);
  });
});

describe("status bar scrim (QA UX-DEV-6c)", () => {
  // The Home result card, Work home and Places scroll under a translucent status bar unless an opaque header owns that area.
  // Since the design-system rebuild every screen has a header bar (TabHeader / ScreenHeader / Work's Header) that pads by
  // the top inset on the page background; the old separate scrim is gone.
  const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");
  it.each(["app/(tabs)/index.tsx", "app/(tabs)/work/index.tsx", "app/places.tsx"])("%s covers the status bar area while scrolling", (f) => {
    const src = read(f);
    expect(src).toMatch(/<(TabHeader|ScreenHeader|Header) /);
    expect(src).toMatch(/useScrolled\(\)/);
  });
  it("the header bar is opaque and pads by the top inset", () => {
    const src = read("components/ScreenHeader.tsx");
    expect(src).toMatch(/header: \{ backgroundColor: colors\.bg/);
    expect(src).toMatch(/paddingTop: insets\.top/);
  });
});
