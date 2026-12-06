import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const script = join(__dirname, "../../scripts/i18n-app.mjs");
const tmp = mkdtempSync(join(tmpdir(), "i18n-app-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function usage(src: string): { code: number; out: string } {
  const f = join(tmp, `c${Math.random().toString(36).slice(2)}.tsx`);
  writeFileSync(f, src);
  try { return { code: 0, out: execFileSync(process.execPath, [script, "usage", f], { encoding: "utf8" }) }; }
  catch (e) { const x = e as { status: number; stdout: string }; return { code: x.status, out: x.stdout }; }
}

describe("i18n-app.mjs usage (QA item 57)", () => {
  it("passes on all of packages/ui/src (no false positives)", () => {
    const r = usage("export {};\n");
    expect(r.code).toBe(0);
    const all = (() => { try { return execFileSync(process.execPath, [script, "usage"], { encoding: "utf8" }); } catch (e) { return (e as { stdout: string }).stdout; } })();
    expect(all).toContain("All literal keys exist.");
  });
  it("sees keys merged after a stale _parts copy, skips rebound names and comments, still catches a typo", () => {
    expect(usage(`const t = useT("app.usage.allowance");\nt("title"); t("resetsDaily");\n`).code).toBe(0);
    expect(usage(`const t = useT("app.billing.cardPicker");\nfunction X() { const { t } = usePlanCopy(); return t("interval.month"); }\n`).code).toBe(0);
    expect(usage(`/**\n *   const t = useT("nav");        t("nopeKey")\n */\n`).code).toBe(0);
    // A comment closed earlier on the line does not hide the call after it.
    expect(usage(`const t = useT("app.usage.allowance");\n{/* note */} t("titel");\n`).code).toBe(1);
    expect(usage(`const t = useT("app.usage.allowance");\nfoo(); /* t("titel") */\n`).code).toBe(0);
    const bad = usage(`const t = useT("app.usage.allowance");\nt("titel");\n`);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("missing app.usage.allowance.titel");
  });
});
