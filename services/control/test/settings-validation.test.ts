// TST-authweb-004 / TST-ACCT-007: PATCH /v1/settings rejects unsafe spend caps, bogus currencies and past keep-awake times.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

describe("PATCH /v1/settings validation", () => {
  it.each([
    [{ spendCapPerTxn: 600 }], [{ spendCapMonthly: 1e308 }], [{ currency: "ZZZ" }], [{ currency: "ca1" }],
    [{ spendCapPerTxn: 10.123 }], [{ keepAwakeUntil: "2020-01-01T00:00:00.000Z" }],
  ])("rejects %j", async (body) => {
    const s = await signup(t);
    const r = await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: s.headers, payload: body });
    expect(r.statusCode).toBe(400);
  });
  it("accepts sane values, including null keepAwake", async () => {
    const s = await signup(t);
    const r = await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: s.headers, payload: { spendCapMonthly: 1000, spendCapPerTxn: 250.5, currency: "eur", keepAwakeUntil: null } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ spendCapMonthly: 1000, spendCapPerTxn: 250.5 });
  });
});
