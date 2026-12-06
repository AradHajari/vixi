import { afterEach, describe, expect, it } from "vitest";
import { relativeFromNow } from "./dates";

const real = Intl.RelativeTimeFormat;
afterEach(() => { (Intl as { RelativeTimeFormat?: unknown }).RelativeTimeFormat = real; });

describe("relativeFromNow", () => {
  it("works without Intl.RelativeTimeFormat (Hermes)", () => {
    (Intl as { RelativeTimeFormat?: unknown }).RelativeTimeFormat = undefined;
    const now = Date.UTC(2026, 10, 4, 12);
    expect(relativeFromNow(now + 3 * 3600_000, now)).toBe("in 3 h");
    expect(relativeFromNow(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(relativeFromNow(now + 2 * 86400_000, now)).toBe("in 2 days");
  });
  it("uses Intl when present", () => {
    expect(relativeFromNow(Date.UTC(2026, 10, 4, 15), Date.UTC(2026, 10, 4, 12), "en")).toMatch(/3/);
  });
});
