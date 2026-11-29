import { isOAuthUrl } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import { OAUTH_PROVIDERS } from "../src/services/connections";

describe("OAuth host allow-list", () => {
  it("covers every provider authUrl so the mobile shell opens each sign-in in the in-app browser", () => {
    const missing = Object.entries(OAUTH_PROVIDERS).filter(([, p]) => !isOAuthUrl(p.authUrl)).map(([id, p]) => `${id} ${new URL(p.authUrl).host}`);
    expect(missing).toEqual([]);
  });
});
