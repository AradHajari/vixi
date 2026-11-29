import { describe, expect, it } from "vitest";
import { providerCaps } from "./provider-caps";

describe("providerCaps (QA-080)", () => {
  it("hides video call and email guests for the Vixi calendar", () => {
    expect(providerCaps("vixi")).toEqual({ addVideo: false, emailGuests: false });
  });
  it("keeps them for Google and Microsoft", () => {
    expect(providerCaps("google")).toEqual({ addVideo: true, emailGuests: true });
    expect(providerCaps("microsoft")).toEqual({ addVideo: true, emailGuests: true });
  });
});
