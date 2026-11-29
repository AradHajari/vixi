import { DriverNotFound, type OwnedService, type OwnedVolume, type DriverStatus, type InstanceDriver, type InstanceSpec } from "./types";

/** `failed`: swarm gave up restarting the task (RestartPolicy.MaxAttempts reached). */
interface FakeService { spec: InstanceSpec; replicas: number; env: Record<string, string>; logs: string[]; failed?: boolean }

/** In-memory driver for tests. Records every call. */
export class FakeDriver implements InstanceDriver {
  readonly name = "fake";
  services = new Map<string, FakeService>();
  calls: Array<{ op: string; service: string }> = [];
  failNext: string | null = null;
  /** Tests set this to simulate a worker whose RAM is already reserved (possibly by another environment). */
  fakeCapacity: { totalBytes: number; reservedBytes: number; holders?: Array<{ instanceId: string; state: string; bytes: number }> } | null = null;
  async capacity() { return this.fakeCapacity; }

  /** The docker proxy is down (a deploy): every create/start/stop throws `fetch failed` while this is > 0, counting down. */
  proxyDownCalls = 0;
  private maybeFail(op: string) {
    if (this.proxyDownCalls > 0) {
      this.proxyDownCalls--;
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:2375"), { code: "ECONNREFUSED" }) });
    }
    if (this.failNext === op) {
      this.failNext = null;
      throw new Error(`fake ${op} failure`);
    }
  }

  async create(spec: InstanceSpec) {
    this.calls.push({ op: "create", service: spec.serviceName });
    this.maybeFail("create");
    const existing = this.services.get(spec.serviceName);
    if (existing) { existing.env = { ...existing.env, ...spec.env }; existing.replicas = 1; existing.failed = false; return; }
    this.volumes.set(spec.volumeName, { labelled: true });
    this.services.set(spec.serviceName, { spec, replicas: 1, env: { ...spec.env }, logs: [`created ${spec.serviceName}`] });
  }
  async start(serviceName: string, env: Record<string, string>, image?: string) {
    this.calls.push({ op: "start", service: serviceName });
    this.maybeFail("start");
    const s = this.services.get(serviceName);
    if (!s) throw new DriverNotFound(serviceName);
    s.env = { ...s.env, ...env };
    if (image) s.spec = { ...s.spec, image };
    s.replicas = 1;
    s.logs.push("started");
  }
  async stop(serviceName: string) {
    this.calls.push({ op: "stop", service: serviceName });
    this.maybeFail("stop");
    const s = this.services.get(serviceName);
    if (!s) throw new DriverNotFound(serviceName);
    s.replicas = 0;
    s.logs.push("stopped");
  }
  async destroy(serviceName: string) {
    this.calls.push({ op: "destroy", service: serviceName });
    this.services.delete(serviceName);
  }
  /** Services some other environment created (tests): never listed as owned. */
  foreign = new Set<string>();
  /** Tests set this to make listOwned report services as old enough to sweep; otherwise updatedAt is the creation time. */
  createdAt = new Map<string, number>();
  async listOwned(): Promise<OwnedService[]> {
    return [...this.services].filter(([n]) => !this.foreign.has(n)).map(([name, s]) => ({
      name, instanceId: s.spec.instanceId, userId: s.spec.userId, volume: s.spec.volumeName, replicas: s.replicas, updatedAt: this.createdAt.get(name) ?? 0,
    }));
  }
  /** Data volumes on the fake worker: made with the service, kept when it is destroyed (like Docker), gone after removeVolume. */
  volumes = new Map<string, { labelled: boolean }>();
  /** Volumes labelled as another environment's (tests): never listed. */
  foreignVolumes = new Set<string>();
  /** Tests set this to make removeVolume fail the way a still-mounted volume does. */
  volumeBusy = new Set<string>();
  async removeVolume(volumeName: string) {
    this.calls.push({ op: "removeVolume", service: volumeName });
    if (this.volumeBusy.has(volumeName)) throw new Error(`could not remove volume ${volumeName}: volume is in use`);
    this.volumes.delete(volumeName);
  }
  async listOwnedVolumes(): Promise<OwnedVolume[]> {
    return [...this.volumes].filter(([n]) => !this.foreignVolumes.has(n)).map(([name, v]) => ({ name, labelled: v.labelled }));
  }
  /** Tests set per-volume usage (bytes) and the worker's free space. */
  usage = new Map<string, number>();
  fsFreeBytes = 100 * 2 ** 30;
  async volumeUsage(names: string[]) {
    return { bytes: Object.fromEntries(names.filter((n) => this.usage.has(n)).map((n) => [n, this.usage.get(n)!])), fsTotalBytes: 150 * 2 ** 30, fsFreeBytes: this.fsFreeBytes };
  }
  async envShape(serviceName: string) {
    const svc = this.services.get(serviceName);
    return svc ? { lengths: Object.fromEntries(Object.entries(svc.env).map(([k, v]) => [k, v.length])), duplicates: [] } : null;
  }

  async status(serviceName: string): Promise<DriverStatus> {
    const s = this.services.get(serviceName);
    if (!s) return { state: "missing", node: null, image: null };
    if (s.failed && s.replicas > 0) return { state: "failed", node: null, image: s.spec.image };
    return { state: s.replicas > 0 ? "running" : "stopped", node: s.replicas > 0 ? "fake-worker" : null, image: s.spec.image };
  }
  async logs(serviceName: string, tail: number) {
    const s = this.services.get(serviceName);
    if (!s) throw new DriverNotFound(serviceName);
    return s.logs.slice(-tail);
  }
}
