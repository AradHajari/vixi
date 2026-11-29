import { describe, expect, it } from "vitest";

import { friendlyFirstName } from "./format";
describe("friendlyFirstName", () => {
  it("uses a real first name", () => expect(friendlyFirstName("Alex Rivera", "a@b.c")).toBe("Alex"));
  it("tidies a separated email handle", () => expect(friendlyFirstName("jane.doe42", "jane.doe42@x.com")).toBe("Jane"));
  it("drops a bare handle", () => expect(friendlyFirstName("alexsample", "alexsample@gmail.com")).toBe(""));
  it("handles empty", () => expect(friendlyFirstName("", null)).toBe(""));
});

describe("plainPreview of a continued chat (context UX-2)", () => {
  it("shows the person's words, never the [VIXI CONTINUE] block", async () => {
    const { continueMessage } = await import("@hermes/client");
    const { plainPreview } = await import("./format");
    const text = continueMessage({ title: "Lisbon", summary: "## Goal\nTrip", recent: ["Day 1"], ask: "Now plan it all" });
    expect(plainPreview(text)).toBe("Now plan it all");
    expect(plainPreview(text.slice(0, 120))).toBe("Continued from an earlier chat"); // the server's preview is cut short
  });
});
