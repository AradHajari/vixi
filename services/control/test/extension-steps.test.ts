// S9: the Chrome Web Store item is live (2026-11-21, version 0.8.2), so the install steps clients render (the phone's
// Connect panel, the agent's Connect card) give the listing, not "coming soon" or a search hint, and the link is the same
// one the web Connect dialog uses (packages/ui lib/downloads.ts).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHROME_STORE_URL, EXTENSION_STEPS } from "../src/routes/connections";

describe("extension install steps", () => {
  it("Chrome: the Web Store listing first, the unpacked zip only as the fallback", () => {
    const [first, second] = EXTENSION_STEPS.chrome;
    expect(first).toContain(CHROME_STORE_URL);
    expect(first).toContain("Chrome Web Store");
    expect(second).toContain("<site>/downloads");
    expect(second).toContain("Load unpacked");
    expect(EXTENSION_STEPS.chrome.join(" ")).not.toMatch(/coming soon|in review/i);
  });
  it("the link is the one in packages/ui (one listing, two places)", () => {
    const ui = readFileSync(new URL("../../../packages/ui/src/lib/downloads.ts", import.meta.url), "utf8");
    expect(ui).toContain(`CHROME_STORE_URL = "${CHROME_STORE_URL}"`);
  });
  it("Safari steps are unchanged", () => {
    expect(EXTENSION_STEPS.safari).toHaveLength(4);
  });
});
