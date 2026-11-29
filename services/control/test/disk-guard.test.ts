// Disk guard (security audit 2026-11-11 Gateways #4): an awake volume over the limit is put to sleep with one alert.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { alerts, instances } from "../src/db/schema";
import { diskGuardOnce } from "../src/services/disk-guard";
import { CHANNEL_PREFIX } from "../src/lib/events";
import { makeApp, signup } from "./helpers";

describe("disk guard", () => {
  it("sleeps an instance over USER_DISK_LIMIT_BYTES, alerts once; low worker disk alerts", async () => {
    const t = await makeApp({ env: { USER_DISK_LIMIT_BYTES: String(2 ** 30), WORKER_DISK_MIN_FREE_BYTES: String(10 * 2 ** 30) } });
    try {
      const big = await signup(t); const small = await signup(t);
      const row = async (u: string) => (await t.ctx.db.select().from(instances).where(eq(instances.userId, u)))[0]!;
      await t.ctx.orchestrator.provision(big.auth.user.id); await t.ctx.orchestrator.provision(small.auth.user.id);
      await t.ctx.db.update(instances).set({ status: "running" });
      const b = await row(big.auth.user.id), s = await row(small.auth.user.id);
      expect([b.status, s.status]).toEqual(["running", "running"]);
      t.driver.usage.set(b.volumeName, 2 * 2 ** 30);
      t.driver.usage.set(s.volumeName, 2 ** 20);
      t.driver.fsFreeBytes = 5 * 2 ** 30;
      const r = await diskGuardOnce(t.ctx);
      expect(r!.slept).toEqual([b.id]);
      expect(["draining", "asleep"]).toContain((await row(big.auth.user.id)).status);
      expect((await row(small.auth.user.id)).status).toBe("running");
      await diskGuardOnce(t.ctx);
      expect(await t.ctx.db.select().from(alerts).where(eq(alerts.kind, "instance.disk_quota"))).toHaveLength(1);
      expect(await t.ctx.db.select().from(alerts).where(eq(alerts.kind, "worker.disk_low"))).toHaveLength(1);
    } finally { await t.close(); }
  });

  it("with nothing awake, runs its swarm job at most hourly (item 40: fewer one-shot services)", async () => {
    const t = await makeApp();
    try {
      await t.ctx.redis.del(`${CHANNEL_PREFIX}:disk-guard:idle-check`);
      let jobs = 0;
      const orig = t.driver.volumeUsage.bind(t.driver);
      t.driver.volumeUsage = async (n: string[]) => { jobs++; return orig(n); };
      await diskGuardOnce(t.ctx);
      await diskGuardOnce(t.ctx);
      await diskGuardOnce(t.ctx);
      expect(jobs).toBe(1);
    } finally { await t.ctx.redis.del(`${CHANNEL_PREFIX}:disk-guard:idle-check`); await t.close(); }
  });
});
