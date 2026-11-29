// Regression guard (QA 2026-10-29 IOS-13: Settings rendered blank after a content-size change). Settings is now a short hub of
// sub-pages, each behind an error boundary, and the navigator is re-keyed ONLY by a palette change (never by font scale).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");

describe("settings structure", () => {
  it("hub links to every sub-page and the sub-page route knows them", () => {
    const hub = src("app/(tabs)/settings.tsx");
    const route = src("app/settings/[section].tsx");
    for (const s of ["account", "appearance", "notifications", "approvals", "credentials", "devices", "danger"]) {
      expect(hub).toContain(`go("${s}")`);
      expect(route).toContain(`${s}: {`);
    }
    expect(route).toContain("SectionBoundary");
  });
  it("Sign out is neutral and Delete account is a red row", () => {
    expect(src("app/(tabs)/settings.tsx")).not.toMatch(/title="Sign out"[^\n]*danger/);
    expect(src("components/settings/sections.tsx")).toMatch(/title="Delete account"[^\n]*danger/);
  });
  it("root layout re-keys only on the palette and resets the boundary with it", () => {
    const l = src("app/_layout.tsx");
    expect(l).toContain("<Stack key={themeKey}");
    expect(l).toContain("resetKey={themeKey}");
    expect(l).not.toMatch(/fontScale|PixelRatio/);
  });
  it("mobile copy never points at Settings -> Auto mode", () => {
    const shown = src("components/settings/sections.tsx").split("\n").filter((l) => !l.includes(".replace(")).join("\n");
    expect(shown).not.toMatch(/Settings (→|->) Auto/);
  });
});
