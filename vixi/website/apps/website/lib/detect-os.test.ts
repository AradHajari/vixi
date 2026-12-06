import { describe, expect, it } from "vitest";
import { detectOs } from "./detect-os";

describe("detectOs (QA-133: one OS-aware primary download)", () => {
  it("names the visitor's system from the User-Agent", () => {
    expect(detectOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15")).toBe("mac");
    expect(detectOs("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36")).toBe("windows");
    expect(detectOs("Mozilla/5.0 (X11; Linux x86_64) Firefox/120.0")).toBe("linux");
    expect(detectOs("Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120 Mobile Safari/537.36")).toBe("android");
  });
  it("iPhone and iPad have no app yet, so they get the web app", () => {
    expect(detectOs("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148")).toBe("ios");
    expect(detectOs("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15")).toBe("ios");
  });
  it("anything else, or no header, gets no guess", () => {
    expect(detectOs("curl/8.0")).toBeNull();
    expect(detectOs(null)).toBeNull();
  });
});
