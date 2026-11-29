// Orphan swarm services (QA-175): the sweep removes only services this environment owns and has no row for; account deletion
// and a mid-flight wake cannot leave a service behind; a deleted account cannot get a new instance row.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alerts, instances, users } from "../src/db/schema";
import { sweepPurgeVolumes } from "../src/services/account-deletion";
import { shortUserId } from "../src/services/orchestrator";
import { sweepOrphanServices, sweepOrphanVolumes } from "../src/services/orphan-sweep";
import { makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });
const spec = (n: string, over: Record<string, unknown> = {}) => ({ userId: "00000000-0000-4000-8000-000000000001", instanceId: "00000000-0000-4000-8000-0000000000aa", serviceName: `hermes-u-${n.repeat(12)}`, volumeName: `hermes-user-${n.repeat(12)}`, image: "x", env: {}, ...over });

describe("sweepOrphanServices", () => {
  it("removes a rowless owned service, keeps services with a row and ones the environment does not own", async () => {
    const s = await signup(t);
    await t.ctx.orchestrator.wake(s.auth.user.id);
    const row = (await t.ctx.orchestrator.get(s.auth.user.id))!;
    expect(t.driver.services.has(row.serviceName)).toBe(true);
    await t.driver.create(spec("a")); // owned, no row
    await t.driver.create(spec("b")); // other environment's service, no row here
    t.driver.foreign.add(spec("b").serviceName);
    await t.driver.create(spec("c", { instanceId: row.id })); // different name, instance id of a live row

    const removed = await sweepOrphanServices(t.ctx);
    expect(removed).toEqual([spec("a").serviceName]);
    expect(t.driver.services.has(spec("a").serviceName)).toBe(false);
    expect(t.driver.services.has(spec("b").serviceName)).toBe(true);
    expect(t.driver.services.has(spec("c").serviceName)).toBe(true);
    expect(t.driver.services.has(row.serviceName)).toBe(true);
  });

  it("leaves fresh services alone (a start in flight) and a driver that cannot list owned services does nothing", async () => {
    await t.driver.create(spec("d"));
    t.driver.createdAt.set(spec("d").serviceName, t.ctx.clock.now() - 60_000);
    expect(await sweepOrphanServices(t.ctx)).toEqual([]);
    expect(t.driver.services.has(spec("d").serviceName)).toBe(true);
    const list = t.driver.listOwned;
    (t.driver as { listOwned?: unknown }).listOwned = async () => null;
    try { await t.driver.destroy(spec("d").serviceName); await t.driver.create(spec("e")); expect(await sweepOrphanServices(t.ctx)).toEqual([]); expect(t.driver.services.has(spec("e").serviceName)).toBe(true); }
    finally { t.driver.listOwned = list; await t.driver.destroy(spec("e").serviceName); }
  });

  it("queues the data volume for purge only when the account is gone or a tombstone", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    await t.driver.create(spec("f", { userId: uid, instanceId: "00000000-0000-4000-8000-0000000000f1" }));
    await sweepOrphanServices(t.ctx); // live account: service removed, volume kept
    expect(t.driver.services.has(spec("f").serviceName)).toBe(false);
    expect((await t.ctx.db.select().from(alerts)).some((a) => (a.meta as { volume?: string } | null)?.volume === spec("f").volumeName)).toBe(false);

    await t.ctx.db.update(users).set({ email: `deleted-${uid}@deleted.invalid` }).where(eq(users.id, uid));
    await t.driver.create(spec("f", { userId: uid, instanceId: "00000000-0000-4000-8000-0000000000f1" }));
    await sweepOrphanServices(t.ctx);
    expect((await t.ctx.db.select().from(alerts)).some((a) => a.kind === "account_deletion.purge_volume" && (a.meta as { volume?: string } | null)?.volume === spec("f").volumeName)).toBe(true);
  });
});

describe("sweepOrphanVolumes (MEM-H2 / QA-173)", () => {
  const vol = (uid: string) => `hermes-user-${shortUserId(uid)}`;
  const tombstone = (uid: string) => t.ctx.db.update(users).set({ email: `deleted-${uid}@deleted.invalid` }).where(eq(users.id, uid));
  const queuedFor = async (v: string) => (await t.ctx.db.select().from(alerts)).filter((a) => a.kind === "account_deletion.purge_volume" && (a.meta as { volume?: string } | null)?.volume === v);

  it("queues a volume left by a deleted account and the janitor removes it; never one with an instance row, a live account or another environment's label", async () => {
    const gone = await signup(t), live = await signup(t), rowless = await signup(t), other = await signup(t);
    t.driver.volumes.clear(); // volumes of the services the tests above made
    for (const u of [gone, rowless, other]) { // signup made each an instance row and a service: gone, as after a deletion
      await t.driver.destroy(`hermes-u-${shortUserId(u.auth.user.id)}`);
      await t.ctx.db.delete(instances).where(eq(instances.userId, u.auth.user.id));
    }
    await tombstone(gone.auth.user.id);
    t.driver.volumes.set(vol(gone.auth.user.id), { labelled: false });      // left by an earlier deletion, label unreadable: the tombstone proves it
    await t.ctx.orchestrator.wake(live.auth.user.id);
    t.driver.volumes.set(vol(live.auth.user.id), { labelled: true });       // instance row + volume: never
    t.driver.volumes.set(vol(rowless.auth.user.id), { labelled: true });    // live account whose row is not there (yet): never
    await tombstone(other.auth.user.id);
    t.driver.volumes.set(vol(other.auth.user.id), { labelled: true });
    t.driver.foreignVolumes.add(vol(other.auth.user.id));                   // labelled for the other environment on the shared worker
    t.driver.volumes.set("hermes-user-0123456789ab", { labelled: true });   // ours by label, no account at all
    t.driver.volumes.set("hermes-user-ba9876543210", { labelled: false });  // nobody here knows it, label unreadable: not provably ours

    const queued = await sweepOrphanVolumes(t.ctx);
    expect(queued.sort()).toEqual([vol(gone.auth.user.id), "hermes-user-0123456789ab"].sort());
    expect(await sweepOrphanVolumes(t.ctx)).toEqual([]); // queued once

    t.clock.advance(121_000);
    await sweepPurgeVolumes(t.ctx);
    expect(t.driver.volumes.has(vol(gone.auth.user.id))).toBe(false);
    expect(t.driver.volumes.has("hermes-user-0123456789ab")).toBe(false);
    expect((await queuedFor(vol(gone.auth.user.id))).every((a) => a.resolvedAt)).toBe(true);
    for (const keep of [vol(live.auth.user.id), vol(rowless.auth.user.id), vol(other.auth.user.id), "hermes-user-ba9876543210"]) {
      expect(t.driver.volumes.has(keep), keep).toBe(true);
      expect(await queuedFor(keep)).toHaveLength(0);
    }
    // Where the worker's Docker socket is unreachable the emptied volume object stays: it is not queued again at once...
    t.driver.volumes.set(vol(gone.auth.user.id), { labelled: false });
    expect(await sweepOrphanVolumes(t.ctx)).toEqual([]);
    // ...but a day after the purge it gets one retry (removeVolume can reach the socket now), and only one.
    for (const a of await queuedFor(vol(gone.auth.user.id))) await t.ctx.db.update(alerts).set({ resolvedAt: new Date(t.clock.now() - 2 * 86_400_000) }).where(eq(alerts.id, a.id));
    expect(await sweepOrphanVolumes(t.ctx)).toEqual([vol(gone.auth.user.id)]);
    expect((await queuedFor(vol(gone.auth.user.id))).filter((a) => !a.resolvedAt)[0]!.meta).toMatchObject({ retry: true });
    expect(await sweepOrphanVolumes(t.ctx)).toEqual([]);
    for (const a of await queuedFor(vol(gone.auth.user.id))) await t.ctx.db.update(alerts).set({ resolvedAt: new Date(t.clock.now() - 2 * 86_400_000) }).where(eq(alerts.id, a.id));
    expect(await sweepOrphanVolumes(t.ctx)).toEqual([]);
  });

  it("does nothing when the driver cannot list volumes", async () => {
    const list = t.driver.listOwnedVolumes;
    (t.driver as { listOwnedVolumes?: unknown }).listOwnedVolumes = async () => null;
    try { t.driver.volumes.set("hermes-user-00000000dead", { labelled: true }); expect(await sweepOrphanVolumes(t.ctx)).toEqual([]); }
    finally { t.driver.listOwnedVolumes = list; t.driver.volumes.delete("hermes-user-00000000dead"); }
  });
});

describe("deleted accounts leave nothing running", () => {
  it("ensure refuses to create an instance for a tombstoned account", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    await t.ctx.db.delete(instances).where(eq(instances.userId, uid));
    await t.ctx.db.update(users).set({ email: `deleted-${uid}@deleted.invalid` }).where(eq(users.id, uid));
    await expect(t.ctx.orchestrator.ensure(uid)).rejects.toThrow(/deleted/i);
    expect(await t.ctx.orchestrator.get(uid)).toBeUndefined();
  });

  it("a wake whose row vanishes during the driver call removes the service it just created", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    await t.ctx.orchestrator.wake(uid);
    const row = (await t.ctx.orchestrator.get(uid))!;
    await t.ctx.orchestrator.sleep(uid, { force: true, wait: true }).catch(() => undefined);
    await t.driver.destroy(row.serviceName); // deletion's own destroy happened first
    const realCreate = t.driver.create.bind(t.driver);
    t.driver.create = async (sp) => { await realCreate(sp); await t.ctx.db.delete(instances).where(eq(instances.userId, uid)); }; // the cascade lands mid-wake
    try { await expect(t.ctx.orchestrator.wake(uid)).rejects.toThrow(/deleted/i); } finally { t.driver.create = realCreate; }
    expect(t.driver.services.has(row.serviceName)).toBe(false);
  });
});
