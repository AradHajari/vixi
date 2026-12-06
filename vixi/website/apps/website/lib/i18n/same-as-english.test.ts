import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Page copy must be translated: no value in a locale file may be word-for-word the English value (the "Devices -> Add a
 * computer" bug shipped English inside fr/ar/nl/tr/de/ru/pl downloads). Scoped to the marketing pages' own namespaces;
 * names, code and example data go in messages/_same-as-en.json with a reason (same file scripts/i18n-check.mjs reads).
 */
const dir = join(__dirname, "../../messages");
const PAGES = ["downloads", "trust", "status", "pricing", "privacy", "terms", "help", "docs", "deleteAccount", "brandPage", "footer", "nav"];
const read = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8")) as Record<string, unknown>;
const en = read("en.json");
const allow = Object.entries((read("_same-as-en.json").keys ?? {}) as Record<string, { locales?: string[] | "*" } | "*">);
const globRe = (g: string) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^.]*").replace(/\u0000/g, ".*")}$`);
/** Loanwords and spec labels that read the same in these languages (a reason per line). */
const LOCAL_ALLOW = [
  /^nav\.download\.desktop\.label$/, // "Mac & Windows": platform names only
  /^pricing\.work\.addons\.(title|name|rows\.\d+\.name)$/, // "Add-ons", "Premium power seat": established loanwords in nl/de/id
  /^brandPage\.(logo\.min|type\.display)\./, // "Symbol · 16 px": design-spec labels
  /^status\.board\.checks\.edge\.service$/, // "Edge (realtime + chat)": technical service name
  /^downloads\.phone\.androidTitle$/, // "Android beta"
  /^trust\.protect\.groups\.\d+\.items\.\d+\.title$/, // "Legal hold": legal term of art
  /^nav\.enterprise\.selfhost\.label$/, // "Self-hosting": used as-is in it
  /^nav\.docs\.group$/, // "Open source": established loanword in fr/nl/pl/it
];
const allowed = (key: string, locale: string) => allow.some(([g, v]) => globRe(g).test(key) && (!v || typeof v === "string" || !v.locales || v.locales === "*" || v.locales.includes(locale)));

function flat(v: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (typeof v === "string") out[p] = v;
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) flat(x, p ? `${p}.${k}` : k, out);
  return out;
}
/** Words left once tags, {args}, URLs, code, acronyms and numbers (the same in every language) are removed. */
const words = (s: string) => s.replace(/Vixi AI( for (Work|Chrome|Safari))?/g, " ").replace(/<\/?[a-zA-Z][\w-]*\s*\/?>/g, " ").replace(/\{[^}]*\}/g, " ").replace(/`[^`]*`/g, " ").replace(/\bhttps?:\/\/\S+/g, " ")
  .replace(/\b[\w-]+(\.[\w-]+)*\.(dev|com|ai|io|org|net|app|co)\b/g, " ").replace(/(?<![\p{L}])[A-Z]{2,6}(?![\p{L}])/gu, " ")
  .split(/[^\p{L}]+/u).filter((w) => w.length > 1);

describe("marketing copy is translated", () => {
  const enFlat = flat(en);
  const locales = ["fr", "ar", "nl", "tr", "de", "ru", "pl", "es", "it", "pt-BR", "sv", "id", "vi", "uk", "ja", "ko", "zh-CN", "zh-TW", "hi", "th", "he", "fa"];
  for (const locale of locales) {
    it(`${locale}: no page string equals the English`, () => {
      const flatLocale = flat(read(`${locale}.json`));
      const same = Object.keys(enFlat).filter((k) => PAGES.some((p) => k === p || k.startsWith(`${p}.`)) && flatLocale[k] === enFlat[k] && words(enFlat[k]).length >= 2 && !LOCAL_ALLOW.some((r) => r.test(k)) && !allowed(k, locale));
      if (process.env.DUMP) console.log(locale, JSON.stringify(same.map((k) => [k, enFlat[k]])));
      expect(same).toEqual([]);
    });
  }
  it("the Downloads server-login hint names the Devices page in the reader's language", () => {
    for (const l of ["fr", "ar", "nl", "tr", "de", "ru", "pl", "es", "it", "ja"]) expect(flat(read(`${l}.json`))["downloads.computer.login"]).not.toContain("Add a computer");
    expect(flat(read("ar.json"))["downloads.computer.login"]).toContain("←");
  });
});
