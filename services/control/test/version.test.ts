// TST-dep-016 / TST-DEPLOY-001: a deployed control can say which build it is.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeApp, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp({ env: { VERSION: "1.2.3", GIT_SHA: "abc1234-w101530" } }); });
afterAll(async () => { await t?.close(); });

describe("GET /version", () => {
  it("reports the service, version and build commit, uncached and without auth", async () => {
    const r = await t.app.inject({ method: "GET", url: "/version" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ service: "control", version: "1.2.3", commit: "abc1234-w101530" });
    expect(r.headers["cache-control"]).toBe("no-store");
  });
});
