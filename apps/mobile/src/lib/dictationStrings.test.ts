import { errorHint, micHint, permissionHint } from "../../../../modules/voice/src/dictation";
import { describe, expect, it } from "vitest";
import { DICTATION_KEYS, DICTATION_LOCALES, DICTATION_STRINGS, dt, normalizeDictationLocale } from "./dictationStrings";

describe("dictation strings", () => {
  it("has 23 locales", () => { expect(DICTATION_LOCALES).toHaveLength(23); });
  it.each(DICTATION_LOCALES)("%s has every key, non-empty", (l) => {
    for (const k of DICTATION_KEYS) expect(DICTATION_STRINGS[l][k]?.trim().length, `${l}.${k}`).toBeGreaterThan(0);
  });
  it.each(DICTATION_LOCALES)("%s keeps the brand and {vars} of English", (l) => {
    for (const k of DICTATION_KEYS) {
      const vars = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
      expect(vars(DICTATION_STRINGS[l][k])).toBe(vars(DICTATION_STRINGS.en[k]));
      if (DICTATION_STRINGS.en[k].includes("Vixi AI")) expect(DICTATION_STRINGS[l][k]).toContain("Vixi AI");
      expect(DICTATION_STRINGS[l][k]).not.toMatch(/Tavix|Tuti|Hermes/);
    }
  });
  it("English fallback texts match the @hermes/voice hints", () => {
    const hints = [micHint("simulator"), micHint("no-input"), micHint("probe-failed"), permissionHint("blocked"), permissionHint("restricted"),
      errorHint("no-speech"), errorHint("audio-capture"), errorHint("network"), errorHint("language-not-supported"), errorHint("service-not-allowed"), errorHint("x")];
    for (const h of hints) expect(DICTATION_STRINGS.en[h!.key as (typeof DICTATION_KEYS)[number]]).toBe(h!.message);
  });
  it("normalises device locales and falls back to English", () => {
    expect(normalizeDictationLocale("pt_PT")).toBe("pt-BR");
    expect(normalizeDictationLocale("zh-Hant-TW")).toBe("zh-TW");
    expect(normalizeDictationLocale("xx")).toBeNull();
    expect(dt("dictate", undefined, "xx" as never)).toBe("Dictate");
    expect(dt("dictate", undefined, "fr")).toBe("Dicter");
  });
});
