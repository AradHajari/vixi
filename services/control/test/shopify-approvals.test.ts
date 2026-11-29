// Shopify approvals: the pending card, approve/deny/expire/cancel, and the mode x risk x client matrix at the tool level.
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { audit, shopifyApprovals, shopifyChanges } from "../src/db/schema";
import { userChannel } from "../src/lib/events";
import { APPROVAL_TIMEOUT_MS, setApprovalTiming } from "../src/services/shopify/approvals";
import { CLAUDE, CODEX, expireApprovalsFast, type Fx, HERMES, livelyApprovals, PRODUCT_DELETE, PRODUCT_UPDATE, sc, shopFixture, TAGS_ADD, waitFor } from "./shopify-fixtures";
import { listen, signup } from "./helpers";

let fx: Fx;
beforeAll(async () => { fx = await shopFixture(); }, 240_000);
afterAll(async () => { setApprovalTiming(null); await fx.close(); });
afterEach(async () => {
  setApprovalTiming(null);
  // never leave a waiting card behind for the next test to pick up
  for (const c of await pending()) await fx.api("POST", `/v1/shopify/approvals/${c.id}/decide`, { approve: false });
});

const pending = async () => (await fx.api("GET", "/v1/shopify/approvals?status=pending")).json() as Array<{ id: string; title: string; status: string; risk: string; reason: string; details: string[]; client: { kind: string; label: string }; shop: string; storeId: string; expiresAt: string }>;
const productTitle = () => String(fx.mock.store.get("products", fx.firstProduct().id)!.title);

describe("approval card and decision", () => {
  it("shows a pending card, executes only after approval, and records who decided", async () => {
    await fx.setMode("storefront");
    livelyApprovals();
    const p = fx.firstProduct();
    const before = productTitle();
    const sub = await listen([userChannel(fx.userId)]);
    try {
      const run = fx.mutate(PRODUCT_UPDATE, { product: { id: p.id, title: "Approved title" } }, { reason: "Make the title clearer for shoppers" });
      const card = await waitFor(async () => (await pending())[0]);
      expect(card).toMatchObject({ status: "pending", risk: "normal", reason: "Make the title clearer for shoppers", client: { kind: "hermes", label: "Hermes" }, shop: fx.mock.shop, storeId: fx.store.id });
      expect(card.title).toMatch(/product/i);
      expect(card.details.length).toBeGreaterThan(0);
      expect(Date.parse(card.expiresAt) - fx.t.clock.now()).toBe(60_000); // livelyApprovals() shortens the wait; the default is below
      expect(APPROVAL_TIMEOUT_MS).toBe(280_000);
      const ev = await sub.waitFor((m) => m.message.includes('"kind":"shopify_approval"') && m.message.includes(card.id));
      expect(JSON.parse(ev.message).body).toMatchObject({ id: card.id, status: "pending" });
      // Nothing happened on the store yet, and the mutation has not been sent.
      expect(productTitle()).toBe(before);
      expect(fx.mock.calls.filter((c) => c.mutation)).toHaveLength(0);

      const d = await fx.api("POST", `/v1/shopify/approvals/${card.id}/decide`, { approve: true });
      expect(d.statusCode).toBe(200);
      expect(d.json()).toMatchObject({ id: card.id, status: "approved" });
      expect(d.json().decidedAt).toBeTruthy();
      const r = await run;
      expect(r.isError).toBeUndefined();
      expect(sc(r)).toMatchObject({ ok: true, approval: "approved", change_status: "completed" });
      expect(productTitle()).toBe("Approved title");
      expect(fx.mock.calls.filter((c) => c.mutation)).toHaveLength(1);
      await sub.waitFor((m) => m.message.includes('"kind":"shopify_approval"') && m.message.includes('"status":"approved"'));

      const [change] = await fx.t.ctx.db.select().from(shopifyChanges).where(eq(shopifyChanges.approvalId, card.id));
      expect(change).toMatchObject({ approval: "approved", status: "completed", clientKind: "hermes", reason: "Make the title clearer for shoppers" });
      const [row] = await fx.t.ctx.db.select().from(shopifyApprovals).where(eq(shopifyApprovals.id, card.id));
      expect(row!.decidedBy).toBe(`user:${fx.user.auth.device.id}`);
      const audits = await fx.t.ctx.db.select().from(audit).where(eq(audit.action, "shopify.approval.approve"));
      expect(audits.at(-1)).toMatchObject({ actor: `user:${fx.user.auth.device.id}`, target: card.id });
      expect((await pending()).length).toBe(0);
      expect((await fx.api("GET", "/v1/shopify/approvals")).json().some((a: { id: string }) => a.id === card.id)).toBe(true);
    } finally { sub.close(); }
  });

  it("denies: nothing changes, the denial is final and recorded", async () => {
    await fx.setMode("all_mutations");
    livelyApprovals();
    const p = fx.firstProduct();
    const before = productTitle();
    const callsBefore = fx.mock.calls.length;
    const run = fx.mutate(PRODUCT_UPDATE, { product: { id: p.id, title: "Never applied" } }, { reason: "Try a new title" });
    const card = await waitFor(async () => (await pending())[0]);
    const d = await fx.api("POST", `/v1/shopify/approvals/${card.id}/decide`, { approve: false });
    expect(d.json().status).toBe("denied");
    const r = await run;
    expect(r.isError).toBe(true);
    expect(sc(r).error.code).toBe("APPROVAL_DENIED");
    expect(sc(r).error.message).toMatch(/do not retry|Nothing was changed/i);
    expect(productTitle()).toBe(before);
    expect(fx.mock.calls.slice(callsBefore).filter((c) => c.mutation)).toHaveLength(0);
    const [change] = await fx.t.ctx.db.select().from(shopifyChanges).where(eq(shopifyChanges.approvalId, card.id));
    expect(change).toMatchObject({ status: "denied", approval: "denied" });
    expect((await fx.api("GET", `/v1/shopify/changes?storeId=${fx.store.id}`)).json().changes.find((c: { id: string }) => c.id === change!.id)).toMatchObject({ status: "denied", approval: "denied" });
    const a = await fx.t.ctx.db.select().from(audit).where(eq(audit.action, "shopify.approval.deny"));
    expect(a.length).toBeGreaterThan(0);
  });

  it("expires when nobody answers: APPROVAL_TIMEOUT, card expired, late decision refused", async () => {
    await fx.setMode("all_mutations");
    expireApprovalsFast(fx.t, 3_000);
    const p = fx.firstProduct();
    const before = productTitle();
    const r = await fx.mutate(PRODUCT_UPDATE, { product: { id: p.id, title: "Too late" } });
    expect(sc(r).error.code).toBe("APPROVAL_TIMEOUT");
    expect(productTitle()).toBe(before);
    const all = (await fx.api("GET", "/v1/shopify/approvals?status=expired")).json();
    expect(all.length).toBeGreaterThan(0);
    const late = await fx.api("POST", `/v1/shopify/approvals/${all[0].id}/decide`, { approve: true });
    expect(late.statusCode).toBe(409);
    const [change] = await fx.t.ctx.db.select().from(shopifyChanges).where(eq(shopifyChanges.approvalId, all[0].id));
    expect(change).toMatchObject({ status: "rejected", approval: "timeout" });
  });

  it("a card past its deadline cannot be approved even if the waiter has not noticed", async () => {
    await fx.setMode("all_mutations");
    livelyApprovals();
    const p = fx.firstProduct();
    const run = fx.mutate(PRODUCT_UPDATE, { product: { id: p.id, title: "Late approve" } });
    const card = await waitFor(async () => (await pending())[0]);
    fx.t.clock.advance(281_000);
    const d = await fx.api("POST", `/v1/shopify/approvals/${card.id}/decide`, { approve: true });
    expect(d.statusCode).toBe(409);
    expect(d.json().error.message).toMatch(/expired/);
    expect(sc(await run).error.code).toBe("APPROVAL_TIMEOUT");
  });

  it("is cancelled when the store is disconnected while waiting", { timeout: 180_000 }, async () => {
    const f2 = await shopFixture();
    try {
      await f2.setMode("all_mutations");
      livelyApprovals();
      const run = f2.mutate(PRODUCT_UPDATE, { product: { id: f2.firstProduct().id, title: "Orphan" } });
      await waitFor(async () => ((await f2.api("GET", "/v1/shopify/approvals?status=pending")).json() as unknown[])[0]);
      expect((await f2.api("DELETE", `/v1/shopify/stores/${f2.store.id}`)).statusCode).toBe(204);
      const r = await run;
      expect(sc(r).error.code).toBe("APPROVAL_UNAVAILABLE");
      expect(f2.mock.calls.filter((c) => c.mutation)).toHaveLength(0);
      expect(((await f2.api("GET", "/v1/shopify/approvals?status=cancelled")).json() as unknown[]).length).toBe(1);
    } finally { await f2.close(); }
  });

  it("decide validates the body, the id, the owner and double decisions", async () => {
    await fx.setMode("all_mutations");
    livelyApprovals();
    const run = fx.mutate(PRODUCT_UPDATE, { product: { id: fx.firstProduct().id, title: "Twice" } });
    const card = await waitFor(async () => (await pending())[0]);
    expect((await fx.api("POST", `/v1/shopify/approvals/${card.id}/decide`, { approve: "yes" })).statusCode).toBe(400);
    expect((await fx.api("POST", `/v1/shopify/approvals/${card.id}/decide`, {})).statusCode).toBe(400);
    expect((await fx.api("POST", `/v1/shopify/approvals/not-a-uuid/decide`, { approve: true })).statusCode).toBe(404);
    const stranger = await signup(fx.t);
    expect((await fx.t.app.inject({ method: "POST", url: `/v1/shopify/approvals/${card.id}/decide`, headers: stranger.headers, payload: { approve: true } })).statusCode).toBe(404);
    expect((await fx.t.app.inject({ method: "GET", url: "/v1/shopify/approvals?status=pending", headers: stranger.headers })).json()).toEqual([]);
    expect((await fx.api("GET", "/v1/shopify/approvals?status=bogus")).statusCode).toBe(400);
    expect((await fx.t.app.inject({ method: "POST", url: `/v1/shopify/approvals/${card.id}/decide`, payload: { approve: true } })).statusCode).toBe(401);
    expect((await fx.api("POST", `/v1/shopify/approvals/${card.id}/decide`, { approve: true })).statusCode).toBe(200);
    expect((await fx.api("POST", `/v1/shopify/approvals/${card.id}/decide`, { approve: false })).statusCode).toBe(409);
    await run;
  });

  it("labels the card with the coding agent that asks", async () => {
    await fx.setMode("all_mutations");
    livelyApprovals();
    const run = fx.mutate(PRODUCT_UPDATE, { product: { id: fx.firstProduct().id, title: "From Claude" } }, {}, CLAUDE);
    const card = await waitFor(async () => (await pending())[0]);
    expect(card.client).toEqual({ kind: "claude_code", label: "Claude Code" });
    await fx.api("POST", `/v1/shopify/approvals/${card.id}/decide`, { approve: false });
    expect(sc(await run).error.code).toBe("APPROVAL_DENIED");
  });
});

describe("mode x risk x client matrix", () => {
  // Asking is observed without a human: an unanswered card times out at once, anything else executes.
  const cases: Array<{ doc: string; vars: () => Record<string, unknown>; kind: "internal" | "storefront" | "high" }> = [
    { doc: TAGS_ADD, kind: "internal", vars: () => ({ id: fx.firstProduct().id, tags: ["matrix"] }) },
    { doc: PRODUCT_UPDATE, kind: "storefront", vars: () => ({ product: { id: fx.firstProduct().id, vendor: `V${Math.random()}` } }) },
    { doc: PRODUCT_DELETE, kind: "high", vars: () => ({ input: { id: fx.mock.store.list("products").at(-1)!.id } }) },
  ];
  const ask = (mode: string, confirmHigh: boolean, kind: string, external: boolean) =>
    mode === "all_mutations" ? true : mode === "storefront" ? kind !== "internal" : kind === "high" && (confirmHigh || external);

  for (const mode of ["all_mutations", "storefront", "full_auto"] as const) {
    for (const confirmHigh of [false, true]) {
      for (const c of cases) {
        for (const client of [HERMES, CODEX]) {
          const external = client.kind !== "hermes";
          it(`${mode}${confirmHigh ? " +confirmHigh" : ""} / ${c.kind} / ${client.kind}: ${ask(mode, confirmHigh, c.kind, external) ? "asks" : "runs"}`, async () => {
            await fx.setMode(mode, confirmHigh);
            expireApprovalsFast(fx.t, 2_000);
            const r = await fx.mutate(c.doc, c.vars(), {}, client);
            if (ask(mode, confirmHigh, c.kind, external)) {
              expect(sc(r).error?.code).toBe("APPROVAL_TIMEOUT");
            } else {
              expect(sc(r).error).toBeUndefined();
              expect(sc(r)).toMatchObject({ ok: true, approval: "not_required" });
            }
          });
        }
      }
    }
  }
});
