import { describe, expect, it } from "vitest";
import { passwordChecks, sectionHash, settingsSectionOf, settingsHashTarget } from "./settings-hash";

describe("settings hash", () => {
  it("keeps emailed row targets", () => {
    expect(settingsHashTarget("#password")).toBe("password");
    expect(settingsHashTarget("#data")).toBe("data");
    expect(settingsHashTarget("#x")).toBeNull();
  });
  it("maps sections and legacy anchors to a section", () => {
    expect(settingsSectionOf("#appearance")).toBe("appearance");
    expect(settingsSectionOf("#review")).toBe("approvals");
    expect(settingsSectionOf("#spend")).toBe("spending");
    expect(settingsSectionOf("#data")).toBe("account");
    expect(settingsSectionOf("#danger")).toBe("danger");
    // Report a problem lives in "Privacy and help" (id `privacy`); its old anchors, `#devices` included, must open it (QA #37).
    expect(settingsSectionOf("#privacy")).toBe("privacy");
    expect(settingsSectionOf("#devices")).toBe("privacy");
    expect(settingsSectionOf("#report-problem")).toBe("privacy");
    // A sandbox/"no folder allowed" denial in chat deep-links straight to the folder list, not just the section.
    expect(settingsSectionOf("#this-computer-folders")).toBe("privacy");
    expect(settingsSectionOf("")).toBeNull();
    expect(settingsSectionOf("#nope")).toBeNull();
    expect(sectionHash("privacy")).toBe("#privacy");
    expect(sectionHash(null)).toBe("");
  });
  it("checks passwords", () => {
    expect(passwordChecks("abc")).toMatchObject({ length: false, ok: false });
    expect(passwordChecks("abcdefgh")).toMatchObject({ length: true, mix: false, ok: false });
    expect(passwordChecks("abcdefg1")).toMatchObject({ ok: true });
  });
});
