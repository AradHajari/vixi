import { describe, expect, it } from "vitest";
import { APP_LANGUAGES, PAYMENT_LOCALES, PAYMENT_STRINGS, paymentLocale, pt, type PaymentStringKey } from "./payment-strings";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("payment strings", () => {
  const keys = Object.keys(PAYMENT_STRINGS.en) as PaymentStringKey[];
  it("covers the web app's 23 languages", () => {
    expect(PAYMENT_LOCALES).toHaveLength(23);
    expect(Object.keys(PAYMENT_STRINGS).sort()).toEqual([...PAYMENT_LOCALES].sort());
  });
  it.each(PAYMENT_LOCALES.filter((l) => l !== "en"))("%s has every key with the same placeholders, translated", (l) => {
    const t = PAYMENT_STRINGS[l];
    expect(Object.keys(t).sort()).toEqual([...keys].sort());
    for (const k of keys) {
      expect(t[k].trim(), `${l} ${k}`).not.toBe("");
      expect(placeholders(t[k]), `${l} ${k}`).toEqual(placeholders(PAYMENT_STRINGS.en[k]));
    }
    expect(t.holdRaise).not.toBe(PAYMENT_STRINGS.en.holdRaise);
  });
  it("never names an old brand", () => {
    for (const l of PAYMENT_LOCALES) for (const v of Object.values(PAYMENT_STRINGS[l])) expect(v).not.toMatch(/Hermes|Tavix|Tuti/);
  });
  it("speaks the app's language: English until the rest of the app is translated (no mixed-language card)", () => {
    expect(APP_LANGUAGES).toEqual(["en"]);
    expect(pt("changeLimits")).toBe("Change limits");
  });
  it("maps device languages and fills placeholders", () => {
    expect(paymentLocale("fr-CA")).toBe("fr");
    expect(paymentLocale("pt-PT")).toBe("pt-BR");
    expect(paymentLocale("zh-Hant-HK")).toBe("zh-TW");
    expect(paymentLocale("zh_CN")).toBe("zh-CN");
    expect(paymentLocale("xx")).toBe("en");
    expect(paymentLocale(undefined)).toBe("en");
    expect(pt("holdRaise", { amount: "$10.00" }, "en")).toBe("Hold to raise limit and pay $10.00");
    expect(pt("raisePrompt", { per: "$10.00", amount: "$10.00", merchant: "QA Store" }, "de")).toBe("Limit auf $10.00 erhöhen und $10.00 an QA Store zahlen");
  });
});
