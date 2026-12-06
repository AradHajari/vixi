import { describe, expect, it } from "vitest";
import { installOrigin } from "./install-origin";

describe("installOrigin (TST-SWP-028)", () => {
  it("prefers the configured canonical URL", () => {
    expect(installOrigin({ webUrl: "https://www-staging.tavix.dev/", host: "evil.test", proto: "https" })).toBe("https://www-staging.tavix.dev");
  });
  it("trusts only our own hosts and localhost when nothing is configured", () => {
    expect(installOrigin({ webUrl: null, host: "tavix.dev", proto: "https" })).toBe("https://tavix.dev");
    expect(installOrigin({ webUrl: null, host: "www-staging.tavix.dev", proto: "https" })).toBe("https://www-staging.tavix.dev");
    expect(installOrigin({ webUrl: null, host: "localhost:3000", proto: "http" })).toBe("http://localhost:3000");
  });
  it("a spoofed Host falls back to the production site", () => {
    for (const host of ["evil.test", "tavix.dev.evil.test", "evil.test/tavix.dev", "tavix.dev@evil.test", "", null]) {
      expect(installOrigin({ webUrl: null, host, proto: "https" }), String(host)).toBe("https://tavix.dev");
    }
  });
});
