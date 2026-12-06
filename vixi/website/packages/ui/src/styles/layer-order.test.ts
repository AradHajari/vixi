import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/*
  Guards the cascade-layer order. A stylesheet that can load before globals.css and opens a layer first must pin
  Tailwind v4's full order. Leaving out `properties` ranks it above utilities, and in WebKit without margin-trim its
  `*{--tw-translate-x:0;…}` fallback cancels every translate/shadow/ring utility (BUG-ACC-21: phone drawer drawn open).
*/
const ORDER = "@layer properties, theme, base, components, utilities;";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const dirs = ["packages/ui/src", "apps/website/components"];

function cssFiles(dir: string): string[] {
  const abs = join(root, dir);
  return (readdirSync(abs, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".css"))
    .map((f) => join(abs, f));
}

// globals.css imports Tailwind, which emits the order itself.
const files = dirs.flatMap(cssFiles).filter((f) => !f.endsWith("/styles/globals.css"));

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("css layer order", () => {
  it("finds the stylesheets", () => {
    const names = files.map((f) => relative(root, f));
    expect(names).toContain("packages/ui/src/components/app/app.css");
    expect(names).toContain("packages/ui/src/components/work-app/work.css");
    expect(names).toContain("apps/website/components/pages/pages.css");
  });

  it.each(files.map((f) => [relative(root, f), f]))("%s pins Tailwind's full layer order before its first layer block", (_, file) => {
    const css = strip(readFileSync(file, "utf8"));
    const block = css.search(/@layer\s+[\w-]+\s*\{/);
    const statements = [...css.matchAll(/@layer\s+[^;{]*;/g)].map((m) => m[0].replace(/\s+/g, " "));
    for (const s of statements) expect(s).toBe(ORDER);
    if (block === -1) return;
    const pin = css.indexOf(ORDER);
    expect(pin, "missing layer-order statement").toBeGreaterThanOrEqual(0);
    expect(pin, "layer-order statement must come before the first @layer block").toBeLessThan(block);
  });
});
