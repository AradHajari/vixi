// The macOS app loads the web app in a WKWebView without setHost: webHost() must still know it is an installed app,
// so browser-only features (passkey sign-in, web push) stay hidden there.
import { afterEach, describe, expect, it, vi } from "vitest";
import { isMacApp, webHost } from "./host";

afterEach(() => { vi.unstubAllGlobals(); });

describe("webHost", () => {
  it("is a web host in a browser tab", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15" });
    expect(isMacApp()).toBe(false);
    expect(webHost().kind).toBe("web");
  });

  it("is a desktop host in the retired macOS app (user agent), and the dead vixiNotify bridge no longer counts", () => {
    vi.stubGlobal("window", { webkit: { messageHandlers: { vixiNotify: { postMessage: async () => true } } } });
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15" });
    expect(webHost().kind).toBe("web");
    expect(webHost().notify).toBeUndefined();
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 TavixMac/0.6.0" });
    expect(isMacApp()).toBe(true);
    expect(webHost().kind).toBe("desktop");
  });
});
