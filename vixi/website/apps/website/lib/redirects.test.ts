import { describe, expect, it } from "vitest";
import config from "../next.config";

describe("site redirects (QA-136)", () => {
  it("/login and /<locale>/login go to the sign-in page", async () => {
    const r = (await config.redirects?.()) ?? [];
    const has = (source: string, destination: string) => r.some((x) => x.source === source && x.destination === destination);
    expect(has("/login", "/signin")).toBe(true);
    expect(r.some((x) => x.source.endsWith("/login") && x.source.includes(":locale") && x.destination === "/:locale/signin")).toBe(true);
  });
});
