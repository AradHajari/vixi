import { describe, expect, it } from "vitest";
import { isApplePlatform, shortcutLabel } from "./shortcut-label";

describe("shortcut labels", () => {
  it("writes New chat as ⌘⇧O on a Mac and Ctrl+Shift+O on Windows and Linux", () => {
    expect(shortcutLabel("o", { shift: true, mac: true })).toBe("⌘⇧O");
    expect(shortcutLabel("o", { shift: true, mac: false })).toBe("Ctrl+Shift+O");
    expect(shortcutLabel("k", { mac: false })).toBe("Ctrl+K");
  });
  it("detects Apple platforms", () => {
    expect(isApplePlatform({ platform: "MacIntel", userAgent: "" })).toBe(true);
    expect(isApplePlatform({ platform: "Win32", userAgent: "" })).toBe(false);
    expect(isApplePlatform({ platform: "Linux x86_64", userAgent: "" })).toBe(false);
    expect(isApplePlatform({ platform: "", userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)" })).toBe(true);
  });
});
