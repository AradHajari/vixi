import Docker from "dockerode";
import { eq } from "drizzle-orm";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { instance, subscription } from "@/db/schema/app";
import { user } from "@/db/schema/auth";
import { parseAgentsOrigin } from "@/lib/agent-url";
import { ensureInstanceRow } from "@/lib/instances";
import { DockerRuntime } from "@/provisioner/docker";
import { LABEL, type ContainerSpec, type SpecSettings } from "@/provisioner/spec";
import { syncUser, type SyncDeps } from "@/provisioner/sync";
import { installFakes, resetDb, signUpVerified } from "../integration/helpers";

/**
 * The provisioner against a real Docker engine. The agent image is swapped for busybox running
 * `sleep` (the real image is exercised by the end-to-end run); everything else is the production
 * path: volume, container, labels, limits, network, recreate on plan change, teardown.
 */

const docker = new Docker();
const NETWORK = "vixi-test-agents";
const IMAGE = "busybox:1.37";

class SleepingRuntime extends DockerRuntime {
  override async create(spec: ContainerSpec): Promise<void> {
    await super.create({ ...spec, cmd: ["sleep", "600"] });
  }
}

const settings: SpecSettings = {
  image: IMAGE,
  network: NETWORK,
  memoryMb: 256,
  cpus: 0.5,
  pidsLimit: 128,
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

let deps: SyncDeps;
let userId: string;
let containerName: string;
let volumeName: string;

beforeAll(async () => {
  await docker.ping();
  const nets = await docker.listNetworks({ filters: { name: [NETWORK] } });
  if (!nets.some((n) => n.Name === NETWORK)) await docker.createNetwork({ Name: NETWORK, Internal: true });
  await resetDb();
  const h = installFakes();
  deps = { db: getDb(), runtime: new SleepingRuntime(docker), keys: h.keys, settings, planOverrides: {}, log: pino({ level: "silent" }) };
  ({ userId } = await signUpVerified(h, "docker@example.com"));
  const { row } = await ensureInstanceRow(userId, "free");
  containerName = row.containerName;
  volumeName = row.volumeName;
});

afterAll(async () => {
  await docker.getContainer(containerName).remove({ force: true }).catch(() => undefined);
  await docker.getVolume(volumeName).remove().catch(() => undefined);
  await docker.getNetwork(NETWORK).remove().catch(() => undefined);
});

describe("provisioner on real Docker", () => {
  it("creates a limited, unpublished container on the agents network with its own volume", async () => {
    const r = await syncUser(userId, deps);
    expect(r).toMatchObject({ action: "converged", created: true, started: true });
    const info = await docker.getContainer(containerName).inspect();
    expect(info.State.Running).toBe(true);
    expect(info.HostConfig.Memory).toBe(256 * 1024 * 1024);
    expect(info.HostConfig.NanoCpus).toBe(5e8);
    expect(info.HostConfig.PidsLimit).toBe(128);
    expect(info.HostConfig.CapDrop).toEqual(expect.arrayContaining(["NET_RAW", "MKNOD"]));
    expect(info.HostConfig.SecurityOpt).toEqual(["no-new-privileges:true"]);
    expect(info.HostConfig.RestartPolicy?.Name).toBe("unless-stopped");
    expect(Object.keys(info.HostConfig.PortBindings ?? {})).toHaveLength(0);
    expect(Object.keys(info.NetworkSettings.Ports ?? {}).filter((p) => (info.NetworkSettings.Ports?.[p] ?? []).length > 0)).toHaveLength(0);
    expect(Object.keys(info.NetworkSettings.Networks)).toEqual([NETWORK]);
    expect(info.Mounts).toEqual([expect.objectContaining({ Type: "volume", Name: volumeName, Destination: "/opt/data" })]);
    expect(info.Config.Labels[LABEL.managed]).toBe("true");
    expect(info.Config.Labels["sablier.enable"]).toBe("true");
    expect(info.Config.Env).toEqual(expect.arrayContaining([`VIXI_OWNER_SUB=${userId}`]));
    const [row] = await getDb().select().from(instance).where(eq(instance.userId, userId));
    expect(row?.status).toBe("running");
  });

  it("re-running changes nothing", async () => {
    const before = await docker.getContainer(containerName).inspect();
    const r = await syncUser(userId, deps);
    expect(r).toMatchObject({ created: false, recreated: false, started: false });
    expect((await docker.getContainer(containerName).inspect()).Id).toBe(before.Id);
  });

  it("recreates the container on a plan change and keeps the data volume", async () => {
    const before = await docker.getContainer(containerName).inspect();
    const write = await deps.runtime.exec(containerName, ["sh", "-c", "echo kept > /opt/data/marker"], "root");
    expect(write.exitCode).toBe(0);
    await getDb()
      .insert(subscription)
      .values({ id: "sub_d", userId, stripeCustomerId: "cus", plan: "plus", interval: "month", status: "active", priceId: "p", stripeEventCreated: 1 });
    const r = await syncUser(userId, deps);
    expect(r).toMatchObject({ recreated: true });
    const after = await docker.getContainer(containerName).inspect();
    expect(after.Id).not.toBe(before.Id);
    expect(after.Config.Env).toEqual(expect.arrayContaining(["VIXI_PLAN=plus"]));
    const out = await deps.runtime.exec(containerName, ["cat", "/opt/data/marker"], "root");
    expect(out.output.trim()).toBe("kept");
  });

  it("tears down container and volume when the account is deleted", async () => {
    await getDb().delete(user).where(eq(user.id, userId));
    expect(await syncUser(userId, deps)).toEqual({ action: "deleted" });
    await expect(docker.getContainer(containerName).inspect()).rejects.toMatchObject({ statusCode: 404 });
    await expect(docker.getVolume(volumeName).inspect()).rejects.toMatchObject({ statusCode: 404 });
  });
});
