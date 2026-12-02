import { beforeEach, describe, expect, it, vi } from "vitest";

let scheme: "dark" | "light" = "light";
vi.mock("react-native", () => ({
  Appearance: { getColorScheme: () => scheme },
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
  Platform: { OS: "ios", select: (o: Record<string, unknown>) => o.ios ?? o.default },
  StyleSheet: { hairlineWidth: 0.5 },
  useColorScheme: () => scheme,
}));
vi.mock("react", () => ({ useEffect() {}, useRef: (v: unknown) => ({ current: v }), useState: (v: unknown) => [v, () => {}] }));

describe("live theme", () => {
  beforeEach(() => { vi.resetModules(); scheme = "light"; });

  it("applyScheme swaps the palette in place and reports whether it changed", async () => {
    const t = await import("./theme");
    expect(t.isDark).toBe(false);
    const ref = t.colors;
    expect(t.colors.bg).toBe("#F2F2F5");
    expect(t.applyScheme(false)).toBe(false);
    expect(t.applyScheme(true)).toBe(true);
    expect(t.isDark).toBe(true);
    expect(t.colors).toBe(ref);
    expect(t.colors.bg).toBe("#000000");
    expect(t.type.body.color).toBe(t.colors.text);
    expect(t.type.body.color).toBe("#F5F5F7");
  });

  it("themed styles rebuild after a scheme change and not before", async () => {
    const t = await import("./theme");
    let builds = 0;
    const styles = t.themed(() => { builds++; return { box: { backgroundColor: t.colors.bg } }; });
    expect(styles.box.backgroundColor).toBe("#F2F2F5");
    expect(styles.box).toBe(styles.box);
    expect(builds).toBe(1);
    t.applyScheme(true);
    expect(styles.box.backgroundColor).toBe("#000000");
    expect(Object.keys(styles)).toEqual(["box"]);
    expect(builds).toBe(2);
  });

  it("starts dark when the system is dark", async () => {
    scheme = "dark";
    const t = await import("./theme");
    expect(t.isDark).toBe(true);
    expect(t.colors.bg).toBe("#000000");
  });

  it("mirrors the design system scales (packages/ui/src/styles/system.css)", async () => {
    const t = await import("./theme");
    expect([t.radius.xs, t.radius.sm, t.radius.md, t.radius.field, t.radius.lg, t.radius.xl, t.radius.composer, t.radius.sheet, t.radius.full]).toEqual([8, 10, 12, 14, 20, 24, 28, 28, 999]);
    expect([t.radius.xxl, t.radius.bubble, t.radius.tail]).toEqual([28, 24, 8]);
    expect([t.motionScale.pressScale, t.motionScale.pressScaleRound]).toEqual([0.96, 0.9]);
    expect([t.height.sm, t.height.chip, t.height.md, t.height.lg]).toEqual([28, 32, 36, 44]);
    expect(Object.values(t.size)).toEqual([12, 13, 14, 15, 16, 20, 24, 28]);
    expect([t.motionScale.t1, t.motionScale.t2, t.motionScale.t3, t.motionScale.t4]).toEqual([120, 200, 320, 480]);
    expect(t.motionScale.out).toEqual([0.2, 0.8, 0.2, 1]);
    expect(t.motionScale.in).toEqual([0.4, 0, 1, 1]);
    expect(t.space(4)).toBe(16);
    // every text style sits on the size scale
    const sizes = new Set<number>(Object.values(t.size));
    for (const s of Object.values(t.type)) expect(sizes.has(s.fontSize)).toBe(true);
  });

  it("mirrors the web colours in both themes (packages/ui/src/styles/globals.css)", async () => {
    const t = await import("./theme");
    expect([t.colors.bg, t.colors.surface, t.colors.text, t.colors.textDim, t.colors.fill, t.colors.accent, t.colors.border, t.colors.float])
      .toEqual(["#F2F2F5", "#FFFFFF", "#0B0B10", "#6E6E73", "#0B0B10", "#5B4FF5", "#E6E6EB", "#FFFFFF"]);
    expect([t.colors.success, t.colors.warning, t.colors.danger, t.colors.bubble, t.colors.paper]).toEqual(["#1DB46F", "#F5A524", "#E5484D", "#5B4FF5", "#FFFFFF"]);
    t.applyScheme(true);
    expect([t.colors.bg, t.colors.surface, t.colors.text, t.colors.textDim, t.colors.fill, t.colors.accent, t.colors.border, t.colors.float])
      .toEqual(["#000000", "#0B0B0F", "#F5F5F7", "#A1A1AA", "#D9D9DE", "#9D90FF", "#33333E", "#1C1C23"]);
    expect([t.colors.success, t.colors.warning, t.colors.danger, t.colors.bubble]).toEqual(["#3DD68C", "#F5B84A", "#FF6369", "#28205E"]);
    // depth: light has a soft shadow at level 1, dark only the hairline
    expect(t.depth.e1.shadowOpacity).toBe(0);
    expect(t.depth.e2.borderColor).toBe("#FFFFFF1a");
  });
});
