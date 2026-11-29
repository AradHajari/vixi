import { describe, expect, it } from "vitest";
import { LEARN_STRINGS, lt, resolveLocale } from "./strings";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("learn strings (graphs and charts)", () => {
  it("has the 23 app locales with the same keys and placeholders as English", () => {
    expect(Object.keys(LEARN_STRINGS)).toHaveLength(23);
    const en = LEARN_STRINGS.en!;
    for (const [loc, table] of Object.entries(LEARN_STRINGS)) {
      expect(Object.keys(table).sort(), loc).toEqual(Object.keys(en).sort());
      for (const k of Object.keys(en) as (keyof typeof en)[]) expect(placeholders(table[k]), `${loc}.${k}`).toEqual(placeholders(en[k]));
    }
  });
  it("translates (few strings left in English)", () => {
    const en = LEARN_STRINGS.en!;
    for (const [loc, table] of Object.entries(LEARN_STRINGS)) {
      if (loc === "en") continue;
      const same = (Object.keys(en) as (keyof typeof en)[]).filter((k) => table[k] === en[k]);
      expect(same.length, `${loc}: ${same.join(", ")}`).toBeLessThanOrEqual(2);
    }
  });
  it("maps device locales and fills placeholders", () => {
    expect(resolveLocale("pt-PT")).toBe("pt-BR");
    expect(resolveLocale("zh-Hant-HK")).toBe("zh-TW");
    expect(resolveLocale("zh-Hans-CN")).toBe("zh-CN");
    expect(resolveLocale("de_AT")).toBe("de");
    expect(resolveLocale("nb-NO")).toBe("en");
    expect(lt("graphError", { error: "x" }, "en")).toBe("Couldn’t draw this graph. x");
    expect(lt("chartSeries", { n: 2 }, "fr")).toBe("Série 2");
  });
});
