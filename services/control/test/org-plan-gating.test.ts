// Vixi AI for Work plan gating: SSO + SCIM, DLP and audit export start at Business; Team includes 3 AI teammates.
import type { OrgCurrent } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { orgs } from "../src/db/schema";
import { makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp({}); });
afterAll(async () => { await t?.close(); });

describe("org plan gating", () => {
  it("Team: SSO, SCIM, DLP and audit export answer 403 upgrade_required, and the 4th teammate too; Business lifts them", async () => {
    const owner = await signup(t);
    const org = (await t.app.inject({ method: "POST", url: "/v1/orgs", headers: owner.headers, payload: { name: "Gate Co" } })).json() as OrgCurrent;
    const call = (method: "PUT" | "POST", url: string, payload: object) => t.app.inject({ method, url, headers: owner.headers, payload });
    const gated = async () => [
      await call("PUT", "/v1/orgs/current/sso", { kind: "oidc", enforce: false, config: {} }),
      await call("POST", "/v1/orgs/current/sso/scim-token", {}),
      await call("PUT", "/v1/orgs/current/dlp", { enabled: true }),
      await call("POST", "/v1/audit/exports", { kind: "webhook", config: {} }),
    ];
    for (const r of await gated()) expect(r.json().error, r.body).toMatchObject({ code: "upgrade_required" });
    for (let i = 1; i <= 3; i++) expect((await call("POST", "/v1/agents", { name: `A${i}`, job: "Do the thing" })).statusCode).toBe(201);
    const fourth = await call("POST", "/v1/agents", { name: "A4", job: "Do the thing" });
    expect(fourth.statusCode).toBe(403);
    expect(fourth.json().error).toMatchObject({ code: "upgrade_required" });

    await t.ctx.db.update(orgs).set({ plan: "business" }).where(eq(orgs.id, org.org.id));
    for (const r of await gated()) expect(r.json().error?.code, r.body).not.toBe("upgrade_required");
    expect((await call("POST", "/v1/agents", { name: "A4", job: "Do the thing" })).statusCode).toBe(201);
  });
});
