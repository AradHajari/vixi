import { describe, expect, it, vi } from "vitest";

vi.mock("@hermes/phonekit", () => ({ PhoneKitNative: null }));
vi.mock("./hermes", () => ({ hermes: { config: async () => ({ webUrl: "https://app.tavix.dev" }) } }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import { handoffUrl } from "./handoff";

describe("handoffUrl", () => {
  it("builds the web chat URL", () => {
    expect(handoffUrl("https://app.tavix.dev", "abc")).toBe("https://app.tavix.dev/app?s=abc");
    expect(handoffUrl("https://app.tavix.dev/", "a b&c")).toBe("https://app.tavix.dev/app?s=a%20b%26c");
  });
  it("refuses unusable input", () => {
    expect(handoffUrl(null, "abc")).toBeNull();
    expect(handoffUrl("https://app.tavix.dev", null)).toBeNull();
    expect(handoffUrl("https://app.tavix.dev", "new")).toBeNull();
    expect(handoffUrl("http://10.0.2.2:3000", "abc")).toBeNull();
    expect(handoffUrl("not a url", "abc")).toBeNull();
  });
});
