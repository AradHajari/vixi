import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = join(__dirname, "../../scripts/i18n-check.mjs");

type LocaleReport = { missing: string[]; extra: string[]; type: string[]; placeholders: string[]; untranslated: string[]; error: string | null };
type Report = { keys: number; errors: number; stale: string[]; unstamped: string[]; allowStale: string[]; locales: Record<string, LocaleReport> };

function run(args: string[], env: Record<string, string> = {}): { out: string; code: number } {
  try {
    return { out: execFileSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, ...env } }), code: 0 };
  } catch (e) {
    const x = e as { stdout: string; status: number };
    return { out: x.stdout, code: x.status };
  }
}

describe("scripts/i18n-check.mjs", () => {
  it("every locale has exactly en.json's keys, translated, with matching placeholders, from the current English", { timeout: 30_000 }, () => {
    const report = JSON.parse(run(["--json"]).out) as Report;
    expect(report.keys).toBeGreaterThan(100);
    expect(Object.keys(report.locales)).toHaveLength(22);
    for (const [locale, r] of Object.entries(report.locales)) {
      expect(r.error, locale).toBeNull();
      expect(r.missing, `${locale} missing`).toEqual([]);
      expect(r.extra, `${locale} extra`).toEqual([]);
      expect(r.type, `${locale} type`).toEqual([]);
      expect(r.placeholders, `${locale} placeholders`).toEqual([]);
      expect(r.untranslated, `${locale} untranslated (English copied into a non-Latin locale)`).toEqual([]);
    }
    expect(report.stale, "stale: English changed after translation").toEqual([]);
    expect(report.unstamped, "unstamped: English not yet translated everywhere").toEqual([]);
    expect(report.allowStale, "_same-as-en.json entries that allow nothing").toEqual([]);
    expect(report.errors).toBe(0);
  });

  describe("untranslated and stale rules (fixture catalog)", () => {
    let dir = "";
    afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

    const en = {
      a: { title: "Connect this computer", count: "{index} / {total}", facts: "{count, plural, one {# fact} other {# facts}}", demo: { vendor: "Staples" } },
    };
    function fixture(ja: unknown, de: unknown, opts: { allow?: unknown; glossary?: unknown } = {}) {
      dir = mkdtempSync(join(tmpdir(), "i18n-check-"));
      writeFileSync(join(dir, "en.json"), JSON.stringify(en));
      writeFileSync(join(dir, "ja.json"), JSON.stringify(ja));
      writeFileSync(join(dir, "de.json"), JSON.stringify(de));
      if (opts.allow) writeFileSync(join(dir, "_same-as-en.json"), JSON.stringify({ keys: opts.allow }));
      if (opts.glossary) writeFileSync(join(dir, "_glossary.json"), JSON.stringify(opts.glossary));
      return (args: string[] = ["--json"]) => run(args, { I18N_MESSAGES_DIR: dir });
    }
    const jaGood = { a: { title: "このコンピュータを接続", count: "{index} / {total}", facts: "{count, plural, other {#件}}", demo: { vendor: "ステープルズ" } } };
    const deGood = { a: { title: "Diesen Computer verbinden", count: "{index} / {total}", facts: "{count, plural, one {# Fakt} other {# Fakten}}", demo: { vendor: "Staples" } } };

    it("flags English copied into ja but not the same copy in de; placeholder-only strings pass", () => {
      const check = fixture({ a: { ...jaGood.a, title: en.a.title } }, { a: { ...deGood.a, title: en.a.title } });
      const r = JSON.parse(check().out) as Report;
      expect(r.locales.ja!.untranslated).toEqual(["a.title"]);
      expect(r.locales.de!.untranslated).toEqual([]);
    });

    it("flags a plural copied verbatim into ja", () => {
      const check = fixture({ a: { ...jaGood.a, facts: en.a.facts } }, deGood);
      expect((JSON.parse(check().out) as Report).locales.ja!.untranslated).toEqual(["a.facts"]);
    });

    it("an allow-listed glob suppresses the report, and an entry that allows nothing is reported", () => {
      const check = fixture({ a: { ...jaGood.a, demo: { vendor: "Staples" } } }, deGood, {
        allow: { "a.demo.*": { locales: "*", why: "vendor names" }, "a.gone.**": { locales: ["ja"], why: "nothing" } },
      });
      const r = JSON.parse(check().out) as Report;
      expect(r.locales.ja!.untranslated).toEqual([]);
      expect(r.allowStale).toEqual(["a.gone.**"]);
    });

    it("unstamped until stamped; changing the English after stamping makes the key stale", () => {
      const check = fixture(jaGood, deGood);
      expect((JSON.parse(check().out) as Report).unstamped).toHaveLength(4);
      expect(check(["--stamp", "--all"]).code).toBe(0);
      let r = JSON.parse(check().out) as Report;
      expect(r.unstamped).toEqual([]);
      expect(r.stale).toEqual([]);
      expect(r.errors).toBe(0);
      writeFileSync(join(dir, "en.json"), JSON.stringify({ a: { ...en.a, title: "Connect this Mac" } }));
      r = JSON.parse(check().out) as Report;
      expect(r.stale).toHaveLength(1);
      expect(r.stale[0]).toMatch(/^a\.title: "Connect this Mac"/);
    });

    it("a brand term that disappears is a warning, except on the glossary's notBrand keys", () => {
      const glossary = { doNotTranslate: ["computer"], notBrand: { _rule: "…", "a.title": ["computer"] } };
      const de = { a: { ...deGood.a, title: "Diesen Rechner verbinden" } };
      const brand = (g: unknown) => (JSON.parse(fixture(jaGood, de, { glossary: g })().out) as { locales: Record<string, { brand: string[] }> }).locales.de!.brand;
      expect(brand({ doNotTranslate: ["computer"] })).toEqual(["a.title: \"computer\""]);
      expect(brand(glossary)).toEqual([]);
    });

    it("--stamp refuses a key that is untranslated in ja", () => {
      const check = fixture({ a: { ...jaGood.a, title: en.a.title } }, deGood);
      const { out, code } = check(["--stamp", "a"]);
      expect(code).toBe(1);
      expect(out).toMatch(/a\.title \(ja\)/);
      const hashes = JSON.parse(readFileSync(join(dir, "_en-hashes.json"), "utf8")).hashes as Record<string, string>;
      expect(hashes["a.title"]).toBeUndefined();
      expect(hashes["a.count"]).toMatch(/^[0-9a-f]{8}$/);
    });
  });
});
