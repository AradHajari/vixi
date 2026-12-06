import { describe, expect, it } from "vitest";
import { reconnectSub } from "./connect-reason";

const COPY = { expired: "Your sign-in expired", browser: "Chrome isn't connected right now. Open Chrome, or press Reconnect.", computer: "Your Mac isn't connected right now." };
describe("Reconnect card text", () => {
  it("a browser extension shows its real reason", () => {
    expect(reconnectSub("extension", "chrome", "Chrome on Mac is paired, but its Vixi extension is offline right now.", COPY))
      .toBe("Chrome on Mac is paired, but its Vixi extension is offline right now.");
  });
  it("a browser with no reason says it is not connected, never that the sign-in expired", () => {
    expect(reconnectSub("extension", "chrome", undefined, COPY)).toBe(COPY.browser);
    expect(reconnectSub("extension", "safari", "   ", COPY)).toBe(COPY.browser);
  });
  it("a paired computer shows its reason, else the computer line", () => {
    expect(reconnectSub("node_pair", "mac", "Your Mac is offline.", COPY)).toBe("Your Mac is offline.");
    expect(reconnectSub("node_pair", "mac", null, COPY)).toBe(COPY.computer);
  });
  it("an OAuth account that needs attention always says its sign-in expired, even with a model reason", () => {
    expect(reconnectSub("oauth", "google", "Let me reconnect Gmail so I can read the mail", COPY)).toBe(COPY.expired);
    expect(reconnectSub("paste_token", "notion", "token rejected", COPY)).toBe(COPY.expired);
  });
  it("an unknown connection (list not loaded) uses the id: chrome/safari keep the reason, others expire", () => {
    expect(reconnectSub(undefined, "chrome", "offline", COPY)).toBe("offline");
    expect(reconnectSub(undefined, "chrome", undefined, COPY)).toBe(COPY.browser);
    expect(reconnectSub(undefined, "github", "offline", COPY)).toBe(COPY.expired);
  });
});
