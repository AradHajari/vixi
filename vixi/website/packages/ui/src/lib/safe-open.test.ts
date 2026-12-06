import { describe, expect, it } from "vitest";
import { safeOpenUrl } from "./safe-open";

describe("safeOpenUrl (window.open allow-list)", () => {
  it("allows http, https and mailto only", () => {
    expect(safeOpenUrl("https://tavix.dev/x")).toBe("https://tavix.dev/x");
    expect(safeOpenUrl("http://tavix.dev/x")).toBe("http://tavix.dev/x");
    expect(safeOpenUrl("mailto:a@b.co")).toBe("mailto:a@b.co");
    for (const bad of ["javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "smb://x/y", "vnc://x", "blob:https://x/1", "tavix://auth/callback", ""]) expect(safeOpenUrl(bad)).toBeNull();
    expect(safeOpenUrl("/app?x=1", "https://app.tavix.dev")).toBe("https://app.tavix.dev/app?x=1");
  });
});
