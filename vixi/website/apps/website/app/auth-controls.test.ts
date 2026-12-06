import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The sign-in/sign-up pages get the frozen marketing stylesheet, not system.css; (auth)/auth-controls.css carries what
// @vixi/ui's auth form needs from it. These checks keep that file wired in, in step with its sources, and complete.
const root = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const AUTH = "apps/website/app/[locale]/(auth)";
const controls = read(`${AUTH}/auth-controls.css`);
const sources = read("packages/ui/src/styles/system.css") + read("packages/ui/src/components/app/pages.css");
const marketing = read("packages/ui/src/styles/tokens.css") + "\n" + read("apps/website/app/marketing-globals.css");
const used = (css: string) => new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]!));
const defined = (css: string) => new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]!));
// Set inline by the components (--n, --i) or by Tailwind's theme layer (--ease-*, --font-*).
const external = new Set(["--n", "--i", "--ease-out", "--ease-in", "--font-display", "--font-mono"]);

describe("auth route styles", () => {
  it("the (auth) layout imports auth-controls.css", () => {
    expect(read(`${AUTH}/layout.tsx`)).toMatch(/import "\.\/auth-controls\.css";/);
  });

  it("defines the controls the auth form uses (segmented control, block buttons, or-rule, field text)", () => {
    for (const sel of [".seg {", ".seg-thumb {", ".seg-opt {", ".btn-lg {", ".btn-block {", ".rule-or {", ".field-help {", ".field-error {", ".link {"]) {
      expect(controls, sel).toContain(sel);
    }
  });

  it("every copied rule matches its line in system.css / pages.css", () => {
    const rules = controls.split("\n").map((l) => l.trim()).filter((l) => /^\.[a-z-]+[^{]*\{.*\}$/.test(l));
    expect(rules.length).toBeGreaterThan(8);
    for (const r of rules) expect(sources, r).toContain(r);
  });

  it("every token the controls and auth.css read is defined on the auth pages", () => {
    const have = new Set([...defined(marketing), ...defined(controls), ...external]);
    const need = new Set([...used(controls), ...used(read("packages/ui/src/components/auth.css"))]);
    expect([...need].filter((v) => !have.has(v))).toEqual([]);
  });
});
