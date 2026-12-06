import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// TST-dep-003: /.well-known/security.txt (RFC 9116) was a 404.
describe("security.txt", () => {
  const txt = readFileSync(new URL("../public/.well-known/security.txt", import.meta.url), "utf8");
  it("names a contact and a future expiry", () => {
    expect(txt).toMatch(/^Contact: mailto:security@tavix\.dev$/m);
    const exp = /^Expires: (.+)$/m.exec(txt)?.[1];
    expect(exp && Date.parse(exp)).toBeGreaterThan(Date.now());
  });
});
