// BE-12 integration test: effectivePlans() matches effectivePlan() for every user across Stripe subs,
// store sources, QA comps, admins, and free users in at most 3 SQL queries regardless of N.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { subscriptionSources, subscriptions, users } from "../src/db/schema";
import { effectivePlan, effectivePlans, QA_COMP_PROVIDER } from "../src/services/plan";
import { makeApp, signup, type TestApp } from "./helpers";

const HAS_PG = await (async () => {
  try {
    const net = await import("node:net");
    return await new Promise<boolean>((r) => {
      const s = net.connect(55432, "127.0.0.1", () => { s.destroy(); r(true); });
      s.on("error", () => r(false));
    });
  } catch { return false; }
})();

describe.skipIf(!HAS_PG)("BE-12 effectivePlans() batching", () => {
  let t: TestApp;
  beforeAll(async () => { t = await makeApp(); });
  afterAll(async () => { await t?.close(); });

  it("matches effectivePlan() for every user and runs <= 3 SELECT queries for 15 users", async () => {
    const now = t.clock.now();
    const uids: string[] = [];
    for (let i = 0; i < 15; i++) {
      const s = await signup(t, { email: `batch-plan-${i}@example.test` });
      uids.push(s.auth.user.id);
    }

    // 0-2: active Stripe plus/pro/trialing
    await t.ctx.db.insert(subscriptions).values([
      { userId: uids[0]!, processor: "stripe", processorSubscriptionId: "sub_b0", customerId: "cus_b0", plan: "plus", interval: "month", status: "active" },
      { userId: uids[1]!, processor: "stripe", processorSubscriptionId: "sub_b1", customerId: "cus_b1", plan: "pro", interval: "month", status: "trialing" },
      { userId: uids[2]!, processor: "stripe", processorSubscriptionId: "sub_b2", customerId: "cus_b2", plan: "plus", interval: "month", status: "canceled" },
    ]);
    // 3: store IAP pro; 4: QA comp pro; 5: expired QA comp; 6: admin (complimentary pro)
    await t.ctx.db.insert(subscriptionSources).values([
      { userId: uids[3]!, provider: "apple", externalId: "tx_b3", productId: "vixi.pro.monthly", plan: "pro", interval: "month", status: "active", expiresAt: new Date(now + 86_400_000) },
      { userId: uids[4]!, provider: QA_COMP_PROVIDER, externalId: "qa_b4", productId: "qa.pro", plan: "pro", interval: "month", status: "canceled", expiresAt: new Date(now + 86_400_000) },
      { userId: uids[5]!, provider: QA_COMP_PROVIDER, externalId: "qa_b5", productId: "qa.pro", plan: "pro", interval: "month", status: "canceled", expiresAt: new Date(now - 1_000) },
    ]);
    await t.ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, uids[6]!));

    let selectCount = 0;
    const countingDb = {
      select: (...args: Parameters<typeof t.ctx.db.select>) => {
        selectCount++;
        return t.ctx.db.select(...args);
      },
    };

    const batch = await effectivePlans(countingDb as typeof t.ctx.db, uids, now);
    expect(selectCount).toBeLessThanOrEqual(3);
    expect(batch.size).toBe(uids.length);

    for (const uid of uids) {
      const single = await effectivePlan(t.ctx.db, uid, now);
      expect(batch.get(uid)).toBe(single);
    }
    expect(batch.get(uids[0]!)).toBe("plus");
    expect(batch.get(uids[1]!)).toBe("pro");
    expect(batch.get(uids[2]!)).toBe("free");
    expect(batch.get(uids[3]!)).toBe("pro");
    expect(batch.get(uids[4]!)).toBe("pro");
    expect(batch.get(uids[5]!)).toBe("free");
    expect(batch.get(uids[6]!)).toBe("pro");
    expect(batch.get(uids[7]!)).toBe("free");
  });
});
