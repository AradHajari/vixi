import { eq } from "drizzle-orm";
import pino from "pino";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { instance, modelKey, subscription } from "@/db/schema/app";
import { user } from "@/db/schema/auth";
import { parseAgentsOrigin } from "@/lib/agent-url";
import { ensureInstanceRow } from "@/lib/instances";
import { readModelKey } from "@/lib/model-keys";
import { applyContainerEvent, reconcileAll } from "@/provisioner/reconcile";
import { LABEL, type SpecSettings } from "@/provisioner/spec";
import { syncUser, type SyncDeps } from "@/provisioner/sync";
import { FakeRuntime, installFakes, resetDb, signUpVerified, type FakeKeys, type Harness } from "./helpers";

const settings: SpecSettings = {
  image: "vixi/agent:test",
  network: "vixi-agents",
  memoryMb: 1024,
  cpus: 1,
  pidsLimit: 512,
  port: 9120,
  entrypoint: "websecure",
  sablierUrl: "http://sablier:10000",
  sessionDuration: "30m",
  baseUrl: "https://app.vixi.test",
  agentsOrigin: parseAgentsOrigin("https://agents.vixi.test"),
  litellmUrl: "http://litellm:4000",
  trustedProxyCidr: "172.30.0.0/24",
  extraHosts: [],
};

let h: Harness;
let runtime: FakeRuntime;
let keys: FakeKeys;
let deps: SyncDeps;
let sessions: string[];
let forgotten: string[];

beforeEach(async () => {
  await resetDb();
  h = installFakes();
  runtime = new FakeRuntime();
  keys = h.keys;
  sessions = [];
  forgotten = [];
  deps = {
    db: getDb(),
    runtime,
    keys,
    settings,
    planOverrides: {},
    log: pino({ level: "silent" }),
    registerSession: async (name) => {
      sessions.push(name);
    },
    forgetBackups: async (slug) => {
      forgotten.push(slug);
    },
  };
});

async function newUser(email: string) {
  const { userId } = await signUpVerified(h, email);
  const { row } = await ensureInstanceRow(userId, "free");
  return { userId, row };
}

async function setPlan(userId: string, plan: "plus" | "pro" | null) {
  await getDb().delete(subscription).where(eq(subscription.userId, userId));
  if (plan) {
    await getDb()
      .insert(subscription)
      .values({ id: `sub_${userId}`, userId, stripeCustomerId: "cus", plan, interval: "month", status: "active", priceId: "p", stripeEventCreated: 1 });
  }
}

describe("provisioner sync", () => {
  it("provisions: key, token, volume, container, start, Sablier session; then is a no-op", async () => {
    const { userId, row } = await newUser("p1@example.com");
    const r = await syncUser(userId, deps);
    expect(r).toMatchObject({ action: "converged", created: true, started: true, keyRotated: true });

    const c = runtime.containers.get(row.containerName);
    expect(c?.state).toBe("running");
    expect(runtime.volumes.has(row.volumeName)).toBe(true);
    const key = await readModelKey(getDb(), userId);
    expect(c?.spec.env.VIXI_MODEL_API_KEY).toBe(key);
    expect(keys.keys.get(key ?? "")).toMatchObject({ dailyUsd: 0.5, models: ["claude-haiku-5-5"] });
    expect(c?.spec.env.VIXI_OWNER_SUB).toBe(userId);
    expect(c?.spec.env.VIXI_INSTANCE_TOKEN).toMatch(/^vxi_/);
    expect(sessions).toEqual([row.containerName]);
    const [after] = await getDb().select().from(instance).where(eq(instance.id, row.id));
    expect(after?.status).toBe("running");
    expect(after?.instanceTokenHash).toHaveLength(64);

    runtime.log.length = 0;
    keys.calls.length = 0;
    const again = await syncUser(userId, deps);
    expect(again).toMatchObject({ action: "converged", created: false, recreated: false, started: false, keyRotated: false });
    expect(runtime.log).toEqual([]);
    expect(keys.calls).toEqual([]);
  });

  it("applies a plan change: key budget updated, container recreated, volume kept", async () => {
    const { userId, row } = await newUser("p2@example.com");
    await syncUser(userId, deps);
    const key = await readModelKey(getDb(), userId);
    const oldHash = runtime.containers.get(row.containerName)?.labels[LABEL.configHash];

    await setPlan(userId, "plus");
    const r = await syncUser(userId, deps);
    expect(r).toMatchObject({ action: "converged", recreated: true, keyRotated: false });
    expect(await readModelKey(getDb(), userId)).toBe(key);
    expect(keys.keys.get(key ?? "")).toMatchObject({ plan: "plus", dailyUsd: 5, models: ["claude-sonnet-5-5", "claude-haiku-5-5"] });
    const c = runtime.containers.get(row.containerName);
    expect(c?.labels[LABEL.configHash]).not.toBe(oldHash);
    expect(c?.spec.env.VIXI_DEFAULT_MODEL).toBe("claude-sonnet-5-5");
    expect(runtime.log).not.toContain(`volume:remove:${row.volumeName}`);
    const [after] = await getDb().select().from(instance).where(eq(instance.id, row.id));
    expect(after?.plan).toBe("plus");
  });

  it("keeps a Pro agent awake (no Sablier labels) and lets it sleep again after downgrade", async () => {
    const { userId, row } = await newUser("p3@example.com");
    await setPlan(userId, "pro");
    await getDb().update(instance).set({ keepAwake: true }).where(eq(instance.id, row.id));
    await syncUser(userId, deps);
    expect(runtime.containers.get(row.containerName)?.labels["sablier.enable"]).toBeUndefined();
    expect(sessions).toEqual([]);

    await setPlan(userId, null);
    await syncUser(userId, deps);
    expect(runtime.containers.get(row.containerName)?.labels["sablier.enable"]).toBe("true");
  });

  it("issues a new model key when LiteLLM lost the old one", async () => {
    const { userId, row } = await newUser("p4@example.com");
    await syncUser(userId, deps);
    const old = await readModelKey(getDb(), userId);
    keys.keys.clear();
    const r = await syncUser(userId, deps);
    expect(r).toMatchObject({ keyRotated: true, recreated: true });
    const fresh = await readModelKey(getDb(), userId);
    expect(fresh).not.toBe(old);
    expect(runtime.containers.get(row.containerName)?.spec.env.VIXI_MODEL_API_KEY).toBe(fresh);
  });

  it("starts a stopped container only when it should be up", async () => {
    const { userId, row } = await newUser("p5@example.com");
    await syncUser(userId, deps);
    const c = runtime.containers.get(row.containerName);
    if (c) c.state = "stopped";
    await getDb().update(instance).set({ status: "sleeping" }).where(eq(instance.id, row.id));
    const r = await syncUser(userId, deps);
    // Sleeping by Sablier: leave it asleep.
    expect(r).toMatchObject({ started: false });
    expect(c?.state).toBe("stopped");
  });

  it("records a failure and keeps the row for a retry", async () => {
    const { userId, row } = await newUser("p6@example.com");
    runtime.create = async () => {
      throw new Error("docker is down");
    };
    await expect(syncUser(userId, deps)).rejects.toThrow("docker is down");
    const [after] = await getDb().select().from(instance).where(eq(instance.id, row.id));
    expect(after).toMatchObject({ status: "error", lastError: "docker is down" });
  });

  it("tears everything down on deletion: container, volume, key, backups, row", async () => {
    const { userId, row } = await newUser("p7@example.com");
    await syncUser(userId, deps);
    await getDb().delete(user).where(eq(user.id, userId));
    const r = await syncUser(userId, deps);
    expect(r).toEqual({ action: "deleted" });
    expect(runtime.containers.size).toBe(0);
    expect(runtime.volumes.size).toBe(0);
    expect(keys.keys.size).toBe(0);
    expect(forgotten).toEqual([row.slug]);
    expect(await getDb().select().from(instance)).toHaveLength(0);
    expect(await getDb().select().from(modelKey)).toHaveLength(0);
    // Deleting again is harmless.
    expect(await syncUser(userId, deps)).toMatchObject({ action: "none" });
  });
});

describe("reconcile", () => {
  it("queues every instance, refreshes status and removes orphans but keeps their volumes", async () => {
    const a = await newUser("r1@example.com");
    const b = await newUser("r2@example.com");
    await syncUser(a.userId, deps);
    await syncUser(b.userId, deps);
    const ca = runtime.containers.get(a.row.containerName);
    if (ca) ca.state = "stopped";
    // A container left behind by a crash mid-delete.
    runtime.containers.set("vixi-agent-orphan", {
      id: "x",
      name: "vixi-agent-orphan",
      state: "running",
      labels: { [LABEL.managed]: "true", [LABEL.slug]: "orphan" },
      spec: runtime.containers.get(b.row.containerName)?.spec ?? (undefined as never),
    });
    runtime.volumes.set("vixi-agent-orphan-data", {});
    const queued: string[] = [];
    const report = await reconcileAll({ db: getDb(), runtime, log: pino({ level: "silent" }), enqueue: async (u) => void queued.push(u) });
    expect(report).toEqual({ instances: 2, orphansRemoved: ["vixi-agent-orphan"], statusUpdated: 1 });
    expect(queued.sort()).toEqual([a.userId, b.userId].sort());
    expect(runtime.volumes.has("vixi-agent-orphan-data")).toBe(true);
    const [ra] = await getDb().select().from(instance).where(eq(instance.id, a.row.id));
    expect(ra?.status).toBe("sleeping");
  });

  it("applies container events only to running/sleeping rows", async () => {
    const { userId, row } = await newUser("r3@example.com");
    await applyContainerEvent(getDb(), row.containerName, "start");
    let [r] = await getDb().select().from(instance).where(eq(instance.id, row.id));
    expect(r?.status).toBe("provisioning");
    await syncUser(userId, deps);
    await applyContainerEvent(getDb(), row.containerName, "die");
    [r] = await getDb().select().from(instance).where(eq(instance.id, row.id));
    expect(r?.status).toBe("sleeping");
    await applyContainerEvent(getDb(), row.containerName, "start");
    [r] = await getDb().select().from(instance).where(eq(instance.id, row.id));
    expect(r?.status).toBe("running");
  });
});
