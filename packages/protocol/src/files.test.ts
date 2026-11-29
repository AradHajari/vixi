import { describe, expect, it } from "vitest";
import { fileLinkState } from "./files";

describe("fileLinkState", () => {
  const link = { id: "l1", expiresAt: "2026-11-05T12:00:00.000Z" };
  const before = Date.parse("2026-11-01T00:00:00Z"), after = Date.parse("2026-11-06T00:00:00Z");
  it("is live while unexpired and in the active list", () => {
    expect(fileLinkState(link, [{ id: "l1" }], before)).toBe("live");
  });
  it("is stopped when control no longer lists it", () => {
    expect(fileLinkState(link, [{ id: "other" }], before)).toBe("stopped");
    expect(fileLinkState(link, [], before)).toBe("stopped");
  });
  it("is expired past its date, whatever the list says", () => {
    expect(fileLinkState(link, [{ id: "l1" }], after)).toBe("expired");
    expect(fileLinkState(link, null, after)).toBe("expired");
  });
  it("falls back to the date alone when the list could not be fetched", () => {
    expect(fileLinkState(link, null, before)).toBe("live");
  });
});
