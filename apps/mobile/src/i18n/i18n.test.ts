import { describe, expect, it } from "vitest";
import catalog from "./catalog.json";
import { normalizeLocale, setLocale, tr } from "./index";

describe("app translations", () => {
  it("normalises device languages", () => {
    expect(normalizeLocale("ar-AE")).toBe("ar");
    expect(normalizeLocale("de_AT")).toBe("de");
    expect(normalizeLocale("zh-Hant-TW")).toBe("zh-TW");
    expect(normalizeLocale("pt-PT")).toBe("pt-BR");
    expect(normalizeLocale("xx")).toBeNull();
  });
  it("translates known strings and falls back to English", () => {
    setLocale("de");
    expect(tr("Sign out")).toBe("Abmelden");
    expect(tr("Some string nobody translated")).toBe("Some string nobody translated");
    setLocale("ar");
    expect(tr("Sign out")).toBe("تسجيل الخروج");
    setLocale("en");
    expect(tr("Sign out")).toBe("Sign out");
  });
  it("covers the sign-in screen in Arabic and German", () => {
    for (const l of ["ar", "de"] as const) for (const s of ["Sign in", "Create account", "Email code", "Forgot password?", "Continue with Google", "Email", "Password"]) {
      expect((catalog as Record<string, Record<string, string>>)[l]![s], `${l}: ${s}`).toBeTruthy();
    }
  });
});
