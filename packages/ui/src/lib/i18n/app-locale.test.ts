import { describe, expect, it } from "vitest";
import { localeFromSearch } from "./app-locale";

describe("localeFromSearch", () => {
  it("reads a supported lang", () => {
    expect(localeFromSearch("?lang=ar")).toBe("ar");
    expect(localeFromSearch(new URLSearchParams("x=1&lang=pt"))).toBe("pt-BR");
    expect(localeFromSearch("lang=zh-hk")).toBe("zh-TW");
  });
  it("ignores missing or unsupported values", () => {
    expect(localeFromSearch("")).toBeNull();
    expect(localeFromSearch(null)).toBeNull();
    expect(localeFromSearch("?lang=ur")).toBeNull();
    expect(localeFromSearch("?lang=")).toBeNull();
  });
});
