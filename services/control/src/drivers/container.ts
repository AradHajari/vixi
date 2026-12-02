// ContainerDriver (INSTANCE_DRIVER=container): user instances as plain Docker containers instead of one swarm service each
// (docs/handoffs/subagent-tree/substrate.md R3), and, with HIBERNATE_ENABLED, a gVisor checkpoint on sleep and a restore
// on wake instead of a cold boot (R2). Ops: docs/runbooks/hibernate.md.
//
// Per user, two containers:
//   hermes-u-<id>  the instance: the swarm task's image, env, labels, limits, pids, caps, no-new-privileges, mounts and the
//                  box's default runtime (vixi -> gVisor). Its network is the holder's.
//   hermes-n-<id>  the "netns holder": `sleep infinity` under runc on docker0 (no caps, read-only, no mounts). It runs only
//                  while its instance is awake (or waking): every sleep, hibernating or not, stops it.
// Neither has a Docker restart policy. A restart by Docker would skip the holder restart (the sandbox would come back with
// no address) and the token handover (Config.Env keeps the token of the boot that created the container, revoked at the
// first sleep). So a crash, a dockerd restart or a reboot leaves the instance exited: status() says `stopped`, control
// marks the row asleep, and the next wake boots it cold (fresh holder netns, current env and token).
// Why the holder: Docker cannot restore a container that owns its bridge endpoint (it bind-mounts the netns of a task pid
// that does not exist yet during a restore), and runsc moves eth0's address into the sandbox at create, leaving the
// netns without one. So the holder is restarted before EVERY start (a fresh netns with a docker-assigned address) and the
// instance (cold or restored) picks that address up. Egress: the holder's veth is on docker0, so hermes-egress-fw applies
// unchanged, and egress accounting finds the address on the holder (it carries hermes.managed + hermes.instance).
//
// Wake: an existing container whose spec fingerprint (image, env minus the per-wake token, limits, mounts, labels) matches
// and that holds a snapshot of this HIBERNATE_SNAPSHOT_EPOCH younger than HIBERNATE_MAX_AGE_MS is restored
// (`docker start --checkpoint`), then handed the new instance token (`vixi-hibernate resume`, a root exec). Anything else,
// and ANY failure on that path, is a cold boot: the container is removed and created again with the full env (as swarm
// makes a new task per wake). A snapshot is used once: it is deleted after the restore attempt.
// Sleep (hibernate asked and enabled): `vixi-hibernate prepare` (the sidecar flushes like a stop and pauses its tunnel;
// exit 3 = busy) -> `docker checkpoint create --leave-running=false`. Anything else is the normal 75 s SIGTERM stop.
import { createHash } from "node:crypto";
import { Pool } from "undici";
import { DockerApiError, DockerDriver, HOLDER_RESERVE_BYTES, JOB_IMAGE, NO_SWARM, STOP_GRACE_NS, USER_CAP_ADD, USER_PIDS_LIMIT, demuxDockerLogs, envToMap, mapToEnv, pinImageRef } from "./docker";
import {
  DriverNotFound, type DriverState, type DriverStatus, type HibernateStats, type InstanceDriver, type InstanceSpec, type OwnedService, type OwnedVolume,
  type StartOptions, type StartResult,
} from "./types";

export interface HibernateOptions {
  enabled: boolean;
  /** Snapshots (estimated by the container's memory at checkpoint time) this environment may keep on the box; oldest go first. */
  diskBudgetBytes: number;
  /** A snapshot older than this is not restored (and is pruned). */
  maxAgeMs: number;
  /** HIBERNATE_SNAPSHOT_EPOCH: any change invalidates every snapshot (e.g. after a runsc upgrade). */
  epoch: string;
  /** `vixi-hibernate prepare` (flush incl. backup) may take this long before the sleep falls back to a normal stop. */
  prepareTimeoutMs?: number;
  /** The in-memory snapshot index is rebuilt from the box (one listing + one checkpoint list per exited instance) at most
   *  this often; in between, prune and hibernateStats work from it. Default SNAPSHOT_RESCAN_MS. */
  rescanMs?: number;
}

export interface ContainerDriverOptions {
  socketPath: string;
  memoryBytes: number;
  reserveBytes?: number;
  nanoCpus: number;
  browserVolume?: string;
  devtoolsVolume?: string;
  registryAuthB64?: string;
  apiPrefix?: string;
  envId?: string;
  fetch?: typeof fetch;
  extraHosts?: string[];
  /** Image of the netns holder (busybox `sleep`); default JOB_IMAGE, which the docker policy proxy pins by digest. */
  netnsImage?: string;
  /** Docker network of the netns holder, so of the instance (INSTANCE_NETWORK); default the default bridge. */
  network?: string;
  hibernate?: HibernateOptions;
  /** Swarm worker constraint for the volume jobs (purge, list, usage), which still run as swarm jobs on the box. */
  constraint?: string;
  log?: { info(o: object, msg: string): void; warn(o: object, msg: string): void };
}

export const USER_CTR = /^hermes-u-[0-9a-f]{12}$/;
export const HOLDER_CTR = /^hermes-n-[0-9a-f]{12}$/;
export const holderName = (name: string) => name.replace(/^hermes-u-/, "hermes-n-");
/**
 * Parallel Docker calls: one undici Client is one connection without pipelining, so a 75 s stop, a prepare exec, a
 * checkpoint or a pull would hold up every other instance's status, wake and sleep.
 */
const DOCKER_CONNECTIONS = 16;

/** The root helper in the image (images/hermes-user/rootfs/usr/local/bin/vixi-hibernate). */
export const HIBERNATE_CMD = "/usr/local/bin/vixi-hibernate";
/** vx-<epoch tag>-<unix ms base36>-<estimated MiB>: unique per checkpoint (Docker's content store refuses a reused digest name). */
export const CKPT_RE = /^vx-([0-9a-f]{8})-([0-9a-z]{1,12})-(\d{1,6})$/;
/** Env that may differ between a snapshot and the wake that restores it: the token is handed over by `vixi-hibernate resume`;
 *  HERMES_RESUME_INTERRUPTED only matters to a boot (a restored sandbox was never interrupted). */
export const VOLATILE_ENV = ["HERMES_INSTANCE_TOKEN", "HERMES_RESUME_INTERRUPTED"];
/** Containers made before RestartPolicy "no" restarted on-failure up to this many times; status() still says `failed` for one Docker gave up on. */
export const RESTART_MAX = 5;
const STOP_TIMEOUT_S = STOP_GRACE_NS / 1e9;
/** A holder's memory limit: what capacity() counts per running holder (HOLDER_RESERVE_BYTES, shared with DockerDriver). */
const HOLDER_MEMORY = HOLDER_RESERVE_BYTES;
/** How often the snapshot index is rebuilt from the box at most (HibernateOptions.rescanMs). */
export const SNAPSHOT_RESCAN_MS = 10 * 60_000;

const stable = (v: unknown): string => Array.isArray(v) ? `[${v.map(stable).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`
  : JSON.stringify(v ?? null);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Fingerprint of a create body: what a snapshot was booted with. The per-wake token and `hermes.spec` itself are left out. */
export function specFingerprint(body: { Env?: string[]; Labels?: Record<string, string> } & Record<string, unknown>): string {
  const Env = (body.Env ?? []).filter((e) => !VOLATILE_ENV.some((k) => e.startsWith(`${k}=`))).sort();
  const Labels = { ...(body.Labels ?? {}) };
  delete Labels["hermes.spec"];
  return sha(stable({ ...body, Env, Labels })).slice(0, 16);
}

/** The variables control set on a container (hermes.envkeys), without the image's ENV that inspect mixes in. */
function ownEnv(c: { Config: { Env?: string[]; Labels?: Record<string, string> } }): Record<string, string> {
  const keys = new Set((c.Config.Labels?.["hermes.envkeys"] ?? "").split(",").filter(Boolean));
  return Object.fromEntries(Object.entries(envToMap(c.Config.Env ?? [])).filter(([k]) => keys.has(k)));
}

/** `/images/create` parameters for a reference: `host/repo:tag@sha256:…` pulls by digest. */
export function pullParams(ref: string): { fromImage: string; tag: string } {
  const at = ref.indexOf("@");
  const name = at >= 0 ? ref.slice(0, at) : ref;
  const slash = name.lastIndexOf("/"), colon = name.lastIndexOf(":");
  const hasTag = colon > slash;
  return { fromImage: hasTag ? name.slice(0, colon) : name, tag: at >= 0 ? ref.slice(at + 1) : hasTag ? name.slice(colon + 1) : "latest" };
}

export const epochTag = (epoch: string) => sha(`vixi-hibernate:${epoch}`).slice(0, 8);
export function parseCheckpoint(name: string): { tag: string; at: number; bytes: number } | null {
  const m = CKPT_RE.exec(name);
  return m ? { tag: m[1]!, at: parseInt(m[2]!, 36), bytes: Number(m[3]) * 2 ** 20 } : null;
}

interface Inspect {
  Id: string;
  Name?: string;
  RestartCount?: number;
  State: { Status: string; Running: boolean; Paused?: boolean; Restarting: boolean; ExitCode: number; Error?: string; FinishedAt?: string; StartedAt?: string };
  Config: { Image: string; Env?: string[]; Labels?: Record<string, string> };
  HostConfig?: { NetworkMode?: string };
  Mounts?: Array<{ Name?: string; Source?: string; Destination?: string }>;
}
interface ListItem { Id: string; Names?: string[]; State?: string; Labels?: Record<string, string>; Created?: number; Mounts?: Array<{ Name?: string; Destination?: string }> }
interface Snap { ck: string; p: ReturnType<typeof parseCheckpoint> }

/** p50/p95 over the last 200 samples per key, plus counters: one per control process (reset on restart). */
class Stats {
  wakes = { restore: 0, cold: 0, fallback: {} as Record<string, number> };
  sleeps = { hibernated: 0, stopped: 0, skipped: {} as Record<string, number> };
  private samples = new Map<string, number[]>();
  add(key: string, ms: number) {
    const a = this.samples.get(key) ?? [];
    a.push(ms);
    if (a.length > 200) a.shift();
    this.samples.set(key, a);
  }
  bump(m: Record<string, number>, k: string) { const key = k.replace(/:.*/, ""); m[key] = (m[key] ?? 0) + 1; }
  latency() {
    const out: Record<string, { n: number; p50: number; p95: number }> = {};
    for (const [k, a] of this.samples) {
      const s = [...a].sort((x, y) => x - y);
      const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
      out[k] = { n: s.length, p50: q(0.5), p95: q(0.95) };
    }
    return out;
  }
}

export class ContainerDriver implements InstanceDriver {
  readonly name = "container";
  /** A crashed instance's holder keeps running (and a leftover snapshot stays) until stop(): control calls it. */
  readonly stopAfterExit = true;
  private client: Pool;
  private proxyAuth: string | null = null;
  private pinned = new Map<string, { ref: string; at: number }>();
  /** Stops/hibernations under way (status() says `stopping`; a start waits for them). */
  private pending = new Map<string, Promise<void>>();
  private nodeName: string | null = null;
  private pruning: Promise<{ count: number; estBytes: number }> | null = null;
  /**
   * Snapshot index: this environment's exited instance containers and the checkpoints each holds. Rebuilt from the box at
   * most every rescanMs (loadSnaps); in between, this process records its own checkpoint creates and deletes (setSnaps),
   * so a hibernate's prune and the admin stats cost no per-container Docker calls. Another control process's snapshots
   * show up at the next rescan.
   */
  private snaps = new Map<string, Snap[]>();
  private snapsAt = 0;
  private snapSeq = 0;
  /** Containers whose snapshots this process changed, by change sequence: a rescan that ran meanwhile keeps these. */
  private snapTouched = new Map<string, number>();
  private scanning: Promise<void> | null = null;
  /** Swarm jobs for the volume work (purge, list, usage), and to retire a swarm service a container replaces. */
  private jobs: DockerDriver | null;
  readonly stats = new Stats();
  private readonly tag: string;

  constructor(private o: ContainerDriverOptions) {
    if (/^https?:\/\//.test(o.socketPath)) {
      const u = new URL(o.socketPath);
      const token = decodeURIComponent(u.password || u.username);
      if (token) this.proxyAuth = `Bearer ${token}`;
      this.client = new Pool(u.origin, { connections: DOCKER_CONNECTIONS, headersTimeout: 30_000, bodyTimeout: 60_000 });
    } else this.client = new Pool("http://localhost", { connections: DOCKER_CONNECTIONS, socketPath: o.socketPath, headersTimeout: 30_000, bodyTimeout: 60_000 });
    this.jobs = o.constraint ? new DockerDriver({ socketPath: o.socketPath, constraint: o.constraint, memoryBytes: o.memoryBytes, reserveBytes: o.reserveBytes, nanoCpus: o.nanoCpus,
      registryAuthB64: o.registryAuthB64, apiPrefix: o.apiPrefix, envId: o.envId, fetch: o.fetch }) : null;
    this.tag = epochTag(o.hibernate?.epoch ?? "");
  }

  async close() { await this.client.close(); await this.jobs?.close(); }
  private get hib() { return this.o.hibernate?.enabled ? this.o.hibernate : null; }

  private async call<T = unknown>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, o: { auth?: boolean; timeoutMs?: number } = {}): Promise<{ status: number; json: T | null; raw: Buffer }> {
    const headers: Record<string, string> = {};
    if (this.proxyAuth) headers.authorization = this.proxyAuth;
    if (body !== undefined) headers["content-type"] = "application/json";
    if (o.auth && this.o.registryAuthB64) headers["x-registry-auth"] = this.o.registryAuthB64;
    const res = await this.client.request({
      method, path: (this.o.apiPrefix ?? "") + path, headers, body: body === undefined ? undefined : JSON.stringify(body),
      ...(o.timeoutMs ? { headersTimeout: o.timeoutMs, bodyTimeout: o.timeoutMs } : {}),
    });
    const raw = Buffer.from(await res.body.arrayBuffer());
    let json: T | null = null;
    if ((res.headers["content-type"] ?? "").toString().includes("json") && raw.length) {
      try { json = JSON.parse(raw.toString("utf8")) as T; } catch { /* a stream of JSON lines (image pull) */ }
    }
    if (res.statusCode >= 400) {
      const msg = (json as { message?: string } | null)?.message ?? raw.toString("utf8").slice(0, 300);
      if (res.statusCode === 404) throw new DriverNotFound(msg);
      throw new DockerApiError(res.statusCode, `docker ${method} ${path.split("?")[0]}: ${res.statusCode} ${msg}`);
    }
    return { status: res.statusCode, json, raw };
  }

  async pinImage(image: string) { return pinImageRef(image, this.pinned, this.o.registryAuthB64, this.o.fetch ?? fetch); }

  private async inspect(name: string): Promise<Inspect> { return (await this.call<Inspect>("GET", `/containers/${name}/json`)).json!; }
  private async inspectOrNull(name: string): Promise<Inspect | null> {
    try { return await this.inspect(name); } catch (err) { if (err instanceof DriverNotFound) return null; throw err; }
  }

  // ---- specs ----

  private reserve() { return Math.min(this.o.reserveBytes ?? this.o.memoryBytes, this.o.memoryBytes); }
  private labels(spec: Pick<InstanceSpec, "userId" | "instanceId">): Record<string, string> {
    return { "hermes.managed": "control", "hermes.user": spec.userId, "hermes.instance": spec.instanceId, ...(this.o.envId ? { "hermes.env": this.o.envId } : {}) };
  }
  private sharedMounts() {
    return ([[this.o.browserVolume, "/opt/browser"], [this.o.devtoolsVolume, "/opt/devtools"]] as const)
      .filter(([src]) => !!src).map(([src, target]) => ({ Type: "volume", Source: src!, Target: target, ReadOnly: true }));
  }

  /** The instance container: the swarm task's settings (drivers/docker.ts serviceSpec), as a plain container. */
  userBody(spec: InstanceSpec) {
    const labels = this.labels(spec);
    return {
      Image: spec.image,
      Env: mapToEnv(Object.fromEntries(Object.entries(spec.env).sort(([a], [b]) => a.localeCompare(b)))),
      // Which variables control set (inspect's Config.Env also carries the image's ENV): start() merges only these, so a
      // wake's spec (and its fingerprint) is exactly what create sent, like the swarm driver's env merge.
      Labels: { ...labels, "hermes.reserve": String(this.reserve()), "hermes.envkeys": Object.keys(spec.env).filter((k) => !VOLATILE_ENV.includes(k)).sort().join(",") },
      StopSignal: "SIGTERM",
      StopTimeout: STOP_TIMEOUT_S,
      HostConfig: {
        NetworkMode: `container:${holderName(spec.serviceName)}`,
        Mounts: [{ Type: "volume", Source: spec.volumeName, Target: "/opt/data", VolumeOptions: { Labels: labels } }, ...this.sharedMounts()],
        Memory: this.o.memoryBytes,
        MemoryReservation: this.reserve(),
        NanoCpus: this.o.nanoCpus,
        PidsLimit: USER_PIDS_LIMIT,
        CapDrop: ["ALL"],
        CapAdd: USER_CAP_ADD,
        SecurityOpt: ["no-new-privileges"],
        // Never restarted by Docker (see the top of this file): a crashed instance stays exited and wakes cold.
        RestartPolicy: { Name: "no" },
        // No Runtime: the host's default, like a swarm task (gVisor where the host sets it, deploy/docs/GVISOR.md).
      },
    };
  }

  /** The netns holder: owns the docker0 endpoint the instance joins; `sleep infinity` under runc, nothing else. */
  holderBody(spec: Pick<InstanceSpec, "userId" | "instanceId">) {
    return {
      Image: this.o.netnsImage ?? JOB_IMAGE,
      Entrypoint: ["sleep"],
      Cmd: ["infinity"],
      Labels: { ...this.labels(spec), "hermes.role": "netns" },
      StopSignal: "SIGKILL",
      HostConfig: {
        Runtime: "runc",
        NetworkMode: this.o.network ?? "bridge",
        // Swarm's "ip host" lines (INSTANCE_EXTRA_HOSTS) as Docker's host:ip; a joined container shares the holder's /etc/hosts.
        ...(this.o.extraHosts?.length ? { ExtraHosts: this.o.extraHosts.map((l) => { const [ip, ...hosts] = l.trim().split(/\s+/); return hosts.map((h) => `${h}:${ip}`); }).flat() } : {}),
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges"],
        ReadonlyRootfs: true,
        Memory: HOLDER_MEMORY,
        PidsLimit: 8,
        // Not brought back by a dockerd restart or reboot either: every start of the instance restarts it anyway.
        RestartPolicy: { Name: "no" },
      },
    };
  }

  // ---- images, holder ----

  private async ensureImage(ref: string, auth: boolean) {
    try { await this.call("GET", `/images/${ref}/json`); return; } catch (err) { if (!(err instanceof DriverNotFound)) throw err; }
    const { fromImage, tag } = pullParams(ref);
    const r = await this.call("POST", `/images/create?fromImage=${encodeURIComponent(fromImage)}&tag=${encodeURIComponent(tag)}`, undefined, { auth, timeoutMs: 15 * 60_000 });
    const err = r.raw.toString("utf8").split("\n").map((l) => { try { return JSON.parse(l) as { error?: string }; } catch { return null; } }).find((x) => x?.error);
    if (err) throw new DockerApiError(500, `pull ${ref}: ${err.error}`);
  }

  /** Creates the holder if missing (or made from another spec: then also the instance must be re-created, `replaced`). */
  private async ensureHolder(spec: Pick<InstanceSpec, "userId" | "instanceId" | "serviceName">): Promise<{ replaced: boolean }> {
    const name = holderName(spec.serviceName);
    const body = this.holderBody(spec);
    const fp = specFingerprint(body);
    const h = await this.inspectOrNull(name);
    if (h && h.Config.Labels?.["hermes.spec"] === fp) return { replaced: false };
    if (h) await this.call("DELETE", `/containers/${name}?force=1`).catch((e) => { if (!(e instanceof DriverNotFound)) throw e; });
    await this.ensureImage(body.Image, false);
    await this.call("POST", `/containers/create?name=${name}`, { ...body, Labels: { ...body.Labels, "hermes.spec": fp } });
    return { replaced: !!h };
  }

  /** Fresh netns (with a docker0 address) for the next start. */
  private async restartHolder(serviceName: string) {
    await this.call("POST", `/containers/${holderName(serviceName)}/restart?t=0`);
  }

  // ---- lifecycle ----

  async create(spec: InstanceSpec): Promise<StartResult> {
    await this.pending.get(spec.serviceName);
    if (await this.inspectOrNull(spec.serviceName)) return this.start(spec.serviceName, spec.env, spec.image);
    // The swarm service a container replaces (INSTANCE_DRIVER switched): asleep (the row woke), so its task has exited.
    if (this.jobs) await this.jobs.destroy(spec.serviceName).catch(() => undefined);
    return this.cold({ ...spec, image: await this.pinImage(spec.image) }, null, "new");
  }

  async start(serviceName: string, env: Record<string, string>, image?: string, opts: StartOptions = {}): Promise<StartResult> {
    await this.pending.get(serviceName);
    const c = await this.inspect(serviceName); // DriverNotFound: the orchestrator creates it
    const labels = c.Config.Labels ?? {};
    const spec: InstanceSpec = {
      userId: labels["hermes.user"] ?? "", instanceId: labels["hermes.instance"] ?? "", serviceName,
      volumeName: c.Mounts?.find((m) => m.Destination === "/opt/data")?.Name ?? `hermes-user-${serviceName.slice("hermes-u-".length)}`,
      image: image ? await this.pinImage(image) : c.Config.Image,
      // Like the swarm driver: the new env is merged into the container's (variables control stopped sending stay).
      // Except the process limit, which only runc may have: a server moved to gVisor stops sending it, and docker-proxy
      // refuses it there.
      env: { ...Object.fromEntries(Object.entries(ownEnv(c)).filter(([k]) => k !== "HERMES_NPROC_LIMIT")), ...env },
    };
    let why = opts.cold ? "asked_cold" : this.hib ? "" : "disabled";
    if (!why) {
      const t0 = Date.now();
      const r = await this.restore(spec, c).catch((err: unknown) => `restore_error: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`);
      if (typeof r !== "string") {
        this.stats.wakes.restore++;
        this.stats.add("restore", Date.now() - t0);
        return r;
      }
      why = r;
      if (why !== "no_snapshot") this.o.log?.warn({ service: serviceName, why }, "hibernate: restore not used, cold boot");
    }
    return this.cold(spec, c, why);
  }

  /** Restores the newest usable snapshot; a string says why not (the caller boots cold, which removes the container). */
  private async restore(spec: InstanceSpec, c: Inspect): Promise<StartResult | string> {
    if (c.State.Running || c.State.Restarting) return "running";
    const fp = specFingerprint(this.userBody(spec));
    if (c.Config.Labels?.["hermes.spec"] !== fp) return "spec_changed";
    const cks = (await this.checkpointNames(spec.serviceName)).map((n) => ({ n, p: parseCheckpoint(n) }));
    const usable = cks.filter((x) => x.p && x.p.tag === this.tag).sort((a, b) => b.p!.at - a.p!.at);
    if (!usable.length) return cks.length ? "epoch_changed" : "no_snapshot";
    const ck = usable[0]!;
    if (Date.now() - ck.p!.at > this.hib!.maxAgeMs) return "expired";
    // A snapshot is the state the container stopped in only if it was taken after the container's last start. One left
    // behind (its single-use delete failed) by a restore whose sandbox then ran on and crashed is older: restoring it would
    // rewind the sandbox under newer volume state. (The snapshot is named before the 1-2 s checkpoint, and a restore of it
    // comes after: 1 s of slack covers clock differences.)
    if (Date.parse(c.State.StartedAt ?? "") > ck.p!.at + 1000) return "stale";
    const h = await this.inspectOrNull(holderName(spec.serviceName));
    if (!h || h.Config.Labels?.["hermes.spec"] !== specFingerprint(this.holderBody(spec))) return "holder_changed";
    const t0 = Date.now();
    // runsc takes the address out of the netns it joins: only a holder (re)started after the sandbox exited is fresh.
    const fresh = h.State.Running && !!h.State.StartedAt && !!c.State.FinishedAt && Date.parse(h.State.StartedAt) > Date.parse(c.State.FinishedAt);
    try {
      if (!fresh) await this.restartHolder(spec.serviceName);
      await this.call("POST", `/containers/${spec.serviceName}/start?checkpoint=${ck.n}`, undefined, { timeoutMs: 120_000 });
    } catch (err) {
      return `restore_failed: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`;
    } finally {
      // Single use: the sandbox has moved on (or the snapshot is bad). The cold path removes the container anyway.
      if (await this.deleteCheckpoint(spec.serviceName, ck.n)) this.dropSnap(spec.serviceName, ck.n);
    }
    const startMs = Date.now() - t0;
    // The restored sidecar still holds the token revoked at sleep: hand it the one this wake minted (root exec).
    const token = spec.env.HERMES_INSTANCE_TOKEN ?? "";
    const rk = await this.execIn(spec.serviceName, [HIBERNATE_CMD, "resume"], [`HERMES_INSTANCE_TOKEN=${token}`], 20_000)
      .catch((err: unknown) => ({ exitCode: -1, output: String(err) }));
    if (rk.exitCode !== 0) return `rekey_failed: exit ${rk.exitCode} ${rk.output.slice(-120)}`;
    this.stats.add("restore_start", startMs);
    return { mode: "restore", restoreMs: Date.now() - t0 };
  }

  /** A boot: (re)create the container with the full env, on a fresh holder netns. */
  private async cold(spec: InstanceSpec, existing: Inspect | null, why: string): Promise<StartResult> {
    const t0 = Date.now();
    if (existing) await this.call("DELETE", `/containers/${spec.serviceName}?force=1`).catch((e) => { if (!(e instanceof DriverNotFound)) throw e; });
    this.setSnaps(spec.serviceName, null); // its snapshots went with it
    const body = this.userBody(spec);
    await Promise.all([this.ensureImage(spec.image, true), this.ensureHolder(spec)]);
    await this.restartHolder(spec.serviceName).catch(async (err: unknown) => {
      // `docker compose down` removed the holder's network, and Docker keeps its id: the same name later is another network.
      if (!/network \S+ not found/i.test(String(err))) throw err;
      await this.call("DELETE", `/containers/${holderName(spec.serviceName)}?force=1`).catch((e) => { if (!(e instanceof DriverNotFound)) throw e; });
      await this.ensureHolder(spec);
      await this.restartHolder(spec.serviceName);
    });
    await this.call("POST", `/containers/create?name=${spec.serviceName}`, { ...body, Labels: { ...body.Labels, "hermes.spec": specFingerprint(body) } });
    await this.call("POST", `/containers/${spec.serviceName}/start`);
    this.stats.wakes.cold++;
    if (why) this.stats.bump(this.stats.wakes.fallback, why);
    this.stats.add("cold_start", Date.now() - t0);
    return { mode: "cold", ...(why ? { fallback: why } : {}) };
  }

  private async execIn(name: string, cmd: string[], env: string[], timeoutMs: number): Promise<{ exitCode: number; output: string }> {
    const ex = await this.call<{ Id: string }>("POST", `/containers/${name}/exec`, { AttachStdout: true, AttachStderr: true, Tty: false, User: "root", Cmd: cmd, Env: env });
    const id = ex.json!.Id;
    const r = await this.call("POST", `/exec/${id}/start`, { Detach: false, Tty: false }, { timeoutMs });
    const info = await this.call<{ ExitCode: number | null; Running?: boolean }>("GET", `/exec/${id}/json`);
    return { exitCode: info.json?.ExitCode ?? -1, output: demuxDockerLogs(r.raw).join("\n").slice(-600) };
  }

  private async checkpointNames(name: string): Promise<string[]> {
    const r = await this.call<Array<{ Name: string }>>("GET", `/containers/${name}/checkpoints`);
    return (r.json ?? []).map((c) => c.Name);
  }

  /** true = the checkpoint is gone (deleted, or it or its container did not exist); false = it may still be there. */
  private deleteCheckpoint(name: string, ck: string): Promise<boolean> {
    return this.call("DELETE", `/containers/${name}/checkpoints/${ck}`).then(() => true, (e) => e instanceof DriverNotFound);
  }

  // ---- snapshot index ----

  /** What this process just left on the box for a container: these checkpoints (none/null = no entry). */
  private setSnaps(name: string, cks: string[] | null) {
    this.snapTouched.set(name, ++this.snapSeq);
    if (cks?.length) this.snaps.set(name, cks.map((ck) => ({ ck, p: parseCheckpoint(ck) })));
    else this.snaps.delete(name);
  }
  private dropSnap(name: string, ck: string) {
    this.setSnaps(name, (this.snaps.get(name) ?? []).filter((s) => s.ck !== ck).map((s) => s.ck));
  }

  /** Rebuilds the index from the box when it is older than rescanMs (single-flight). */
  private loadSnaps(): Promise<void> {
    if (this.snapsAt && Date.now() - this.snapsAt < (this.o.hibernate?.rescanMs ?? SNAPSHOT_RESCAN_MS)) return Promise.resolve();
    this.scanning ??= (async () => {
      const seq0 = this.snapSeq;
      const filters = encodeURIComponent(JSON.stringify({ label: ["hermes.managed=control", ...(this.o.envId ? [`hermes.env=${this.o.envId}`] : [])], status: ["exited", "created", "dead"] }));
      const list = (await this.call<ListItem[]>("GET", `/containers/json?all=1&filters=${filters}`)).json ?? [];
      const names = list.map((c) => (c.Names?.[0] ?? "").replace(/^\//, "")).filter((n) => USER_CTR.test(n));
      const found = new Map<string, Snap[]>();
      for (let i = 0; i < names.length; i += 8) {
        await Promise.all(names.slice(i, i + 8).map(async (name) => {
          const cks = await this.checkpointNames(name).catch(() => null);
          // A list that failed keeps what the index knew; a container with none has no entry.
          const snaps = cks === null ? this.snaps.get(name) : cks.map((ck) => ({ ck, p: parseCheckpoint(ck) }));
          if (snaps?.length) found.set(name, snaps);
        }));
      }
      // What this process did while the scan ran is newer than what the scan saw.
      for (const [name, seq] of this.snapTouched) {
        if (seq <= seq0) continue;
        const live = this.snaps.get(name);
        if (live) found.set(name, live); else found.delete(name);
      }
      this.snaps = found;
      this.snapTouched.clear();
      this.snapsAt = Date.now();
    })().finally(() => { this.scanning = null; });
    return this.scanning;
  }

  /** Sleep. Returns once under way (like swarm's scale to 0); status() is `stopping` until the container has stopped. */
  async stop(serviceName: string, opts: { hibernate?: boolean } = {}): Promise<void> {
    const c = await this.inspectOrNull(serviceName);
    if (!c) {
      if (this.jobs) return this.jobs.stop(serviceName); // a swarm service from before the switch (DriverNotFound if none)
      throw new DriverNotFound(`no container ${serviceName}`);
    }
    if (this.pending.has(serviceName)) return;
    const job = (async () => {
      const t0 = Date.now();
      const why = opts.hibernate ? await this.hibernate(serviceName, c).catch((err: unknown) => `error: ${String(err).slice(0, 160)}`) : null;
      if (opts.hibernate && why === "") {
        this.stats.sleeps.hibernated++;
        this.stats.add("hibernate", Date.now() - t0);
        this.o.log?.info({ service: serviceName, ms: Date.now() - t0 }, "hibernate: snapshot taken");
      } else {
        if (opts.hibernate && why) { this.stats.bump(this.stats.sleeps.skipped, why); this.o.log?.info({ service: serviceName, why }, "hibernate: normal stop instead"); }
        this.stats.sleeps.stopped++;
        await this.call("POST", `/containers/${serviceName}/stop?t=${STOP_TIMEOUT_S}`, undefined, { timeoutMs: (STOP_TIMEOUT_S + 30) * 1000 })
          .catch((e) => { if (!(e instanceof DriverNotFound)) throw e; });
        // A normal stop leaves no snapshot behind (a stale one must never be restored over newer volume state).
        await this.dropSnapshots(serviceName).catch(() => undefined);
      }
      // The holder stops with its instance, hibernated or not: a running one per sleeping person would add up (O(users),
      // a shim and a docker0 port each). The restore or cold boot of the next wake restarts it (~0.2 s).
      await this.call("POST", `/containers/${holderName(serviceName)}/stop?t=0`).catch(() => undefined);
      if (opts.hibernate && why === "") void this.prune().catch((err) => this.o.log?.warn({ err: String(err) }, "hibernate: snapshot prune failed"));
    })().catch((err) => this.o.log?.warn({ service: serviceName, err: String(err) }, "container stop failed"))
      .finally(() => this.pending.delete(serviceName));
    this.pending.set(serviceName, job);
  }

  /** "" = hibernated; otherwise why not (the caller stops it the normal way). */
  private async hibernate(name: string, c: Inspect): Promise<string> {
    const hib = this.hib;
    if (!hib) return "disabled";
    if (!c.State.Running || c.State.Restarting) return "not_running";
    if (!c.Config.Labels?.["hermes.spec"] || !(c.HostConfig?.NetworkMode ?? "").startsWith("container:")) return "unmanaged";
    const mem = await this.call<{ memory_stats?: { usage?: number } }>("GET", `/containers/${name}/stats?stream=false&one-shot=true`).then((r) => r.json?.memory_stats?.usage ?? 0).catch(() => 0);
    // An image without the helper exits 126/127: no hibernation for it, ever (never checkpoint a sidecar that cannot be re-keyed).
    const prep = await this.execIn(name, [HIBERNATE_CMD, "prepare"], [], hib.prepareTimeoutMs ?? 70_000).catch((err: unknown) => ({ exitCode: -1, output: String(err) }));
    if (prep.exitCode === 3) return "busy";
    if (prep.exitCode !== 0) return `prepare_failed: exit ${prep.exitCode} ${prep.output.slice(-120)}`;
    // The name carries the size estimate the LRU budget uses. gVisor sandboxes report no Docker stats ("no metrics
    // received") under the runc shim, so the usual estimate is the reservation (measured snapshots: 250-370 MiB).
    const ck = `vx-${this.tag}-${Date.now().toString(36)}-${Math.max(1, Math.round((mem || this.reserve()) / 2 ** 20))}`;
    const t0 = Date.now();
    try {
      await this.call("POST", `/containers/${name}/checkpoints`, { CheckpointID: ck, Exit: true }, { timeoutMs: 180_000 });
    } catch (err) {
      await this.call("DELETE", `/containers/${name}/checkpoints/${ck}`).catch(() => undefined);
      return `checkpoint_failed: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`;
    }
    this.stats.add("checkpoint", Date.now() - t0);
    // Only the newest snapshot of a container is ever restored.
    const left = [ck];
    for (const n of await this.checkpointNames(name).catch(() => [])) if (n !== ck && !(await this.deleteCheckpoint(name, n))) left.push(n);
    this.setSnaps(name, left);
    return "";
  }

  private async dropSnapshots(name: string) {
    let cks: string[];
    try { cks = await this.checkpointNames(name); } catch (err) { if (err instanceof DriverNotFound) this.setSnaps(name, null); throw err; }
    const left: string[] = [];
    for (const n of cks) if (!(await this.deleteCheckpoint(name, n))) left.push(n);
    this.setSnaps(name, left);
  }

  async discardSnapshot(serviceName: string) {
    await this.pending.get(serviceName);
    try { await this.dropSnapshots(serviceName); } catch (err) { if (!(err instanceof DriverNotFound)) throw err; }
  }

  /**
   * LRU over this environment's snapshots: keep the newest (one per container, this epoch, younger than maxAge) while their
   * estimated size fits the budget; delete the rest. Works from the snapshot index (a full scan of the box at most every
   * rescanMs), so the Docker calls of a warm prune are only its deletions. Single-flight.
   */
  prune(dryRun = false): Promise<{ count: number; estBytes: number }> {
    if (this.pruning && !dryRun) return this.pruning;
    const run = (async () => {
      await this.loadSnaps();
      const hib = this.o.hibernate;
      const all = [...this.snaps].flatMap(([name, l]) => l.map((s) => ({ name, ...s })));
      all.sort((a, b) => (b.p?.at ?? 0) - (a.p?.at ?? 0));
      const now = Date.now(), seen = new Set<string>();
      let count = 0, estBytes = 0;
      for (const x of all) {
        const keep = !!hib?.enabled && !!x.p && x.p.tag === this.tag && now - x.p.at <= hib.maxAgeMs && !seen.has(x.name) && estBytes + x.p.bytes <= hib.diskBudgetBytes;
        if (keep) { seen.add(x.name); count++; estBytes += x.p!.bytes; continue; }
        if (!dryRun && await this.deleteCheckpoint(x.name, x.ck)) this.dropSnap(x.name, x.ck);
      }
      return { count, estBytes };
    })();
    if (!dryRun) this.pruning = run.finally(() => { this.pruning = null; });
    return run;
  }

  async hibernateStats(): Promise<HibernateStats> {
    const snap = await this.prune(true).catch(() => null);
    return {
      enabled: !!this.hib, wakes: this.stats.wakes, sleeps: this.stats.sleeps, latencyMs: this.stats.latency(),
      snapshots: snap ? { ...snap, budgetBytes: this.o.hibernate?.diskBudgetBytes ?? 0 } : null,
    };
  }

  async destroy(serviceName: string) {
    for (const n of [serviceName, holderName(serviceName)]) {
      await this.call("DELETE", `/containers/${n}?force=1`).catch((e) => { if (!(e instanceof DriverNotFound)) throw e; });
    }
    this.setSnaps(serviceName, null);
    // An instance that never woke after the switch from the swarm driver still has its service.
    await this.jobs?.destroy(serviceName).catch((e) => { if (!(e instanceof DriverNotFound)) throw e; });
    this.pending.delete(serviceName);
  }

  /*
   * Switching INSTANCE_DRIVER docker -> container on a live box: an instance awake at the switch is still a swarm service.
   * status/stop/logs/envShape fall back to it (so it is seen running and sleeps normally); its next wake creates the
   * container and removes the service (create()).
   */
  async status(serviceName: string): Promise<DriverStatus> {
    const c = await this.inspectOrNull(serviceName);
    if (!c && this.jobs && !this.pending.has(serviceName)) {
      try { return await this.jobs.status(serviceName); } catch (err) {
        if (!(err instanceof DockerApiError && err.status === 503 && NO_SWARM.test(err.message))) throw err;
      }
    }
    if (!c) return { state: "missing", node: null, image: null };
    const node = await this.node();
    if (this.pending.has(serviceName)) return { state: "stopping", node, image: c.Config.Image };
    const s = c.State;
    let state: DriverState;
    if (s.Restarting) state = "starting"; // only a container made before RestartPolicy "no" (on-failure) restarts
    else if (s.Running) state = "running";
    // Exited is `stopped`, a crash too (RestartPolicy "no"): control puts the row asleep and the next wake boots it cold.
    // `failed` = dead, or an old on-failure container Docker gave up restarting.
    else if (s.Status === "dead" || (s.ExitCode !== 0 && (c.RestartCount ?? 0) >= RESTART_MAX)) state = "failed";
    else state = "stopped";
    return { state, node: state === "stopped" ? null : node, image: c.Config.Image, ...(s.Error ? { message: s.Error } : {}) };
  }

  private async node() {
    if (this.nodeName) return this.nodeName;
    try { this.nodeName = (await this.call<{ Name?: string }>("GET", "/info")).json?.Name ?? null; } catch { /* unknown */ }
    return this.nodeName;
  }

  async logs(serviceName: string, tail: number): Promise<string[]> {
    if (this.jobs && !(await this.inspectOrNull(serviceName))) return this.jobs.logs(serviceName, tail);
    const r = await this.call("GET", `/containers/${serviceName}/logs?stdout=1&stderr=1&timestamps=1&tail=${Math.max(1, Math.min(5000, tail))}`);
    return demuxDockerLogs(r.raw);
  }

  async envShape(serviceName: string) {
    const c = await this.inspectOrNull(serviceName);
    if (!c && this.jobs) return this.jobs.envShape(serviceName);
    if (!c) throw new DriverNotFound(`no container ${serviceName}`);
    const raw = c.Config.Env ?? [];
    const seen = new Map<string, number>();
    for (const e of raw) { const k = e.slice(0, Math.max(e.indexOf("="), 0)); seen.set(k, (seen.get(k) ?? 0) + 1); }
    return { lengths: Object.fromEntries(Object.entries(envToMap(raw)).map(([k, v]) => [k, v.length])), duplicates: [...seen].filter(([, n]) => n > 1).map(([k]) => k) };
  }

  async listOwned(): Promise<OwnedService[] | null> {
    if (!this.o.envId) return null;
    const filters = encodeURIComponent(JSON.stringify({ label: ["hermes.managed=control", `hermes.env=${this.o.envId}`] }));
    const list = (await this.call<ListItem[]>("GET", `/containers/json?all=1&filters=${filters}`)).json ?? [];
    return list.filter((c) => c.Labels?.["hermes.env"] === this.o.envId && USER_CTR.test((c.Names?.[0] ?? "").replace(/^\//, ""))).map((c) => ({
      name: (c.Names![0] ?? "").replace(/^\//, ""), instanceId: c.Labels?.["hermes.instance"] ?? null, userId: c.Labels?.["hermes.user"] ?? null,
      volume: c.Mounts?.find((m) => m.Destination === "/opt/data")?.Name ?? null,
      replicas: c.State === "running" || c.State === "restarting" ? 1 : 0, updatedAt: (c.Created ?? 0) * 1000,
    }));
  }

  /**
   * Box memory and what instances of every environment reserve: plain instance containers by their `hermes.reserve` label,
   * swarm tasks (an environment still on the swarm driver) by their reservation, running netns holders at
   * HOLDER_RESERVE_BYTES each. A holder entry has no instanceId: a holder restarted for a wake must not count as its
   * instance being placed (services/capacity.ts `held`), or the waking instance would count as 16 MiB.
   */
  async capacity() {
    const filters = encodeURIComponent(JSON.stringify({ label: ["hermes.instance"] }));
    const tf = encodeURIComponent(JSON.stringify({ "desired-state": ["running"] }));
    const [info, list, tasks] = await Promise.all([
      this.call<{ MemTotal?: number }>("GET", "/info"),
      this.call<ListItem[]>("GET", `/containers/json?filters=${filters}`),
      this.call<Array<{ NodeID?: string; Status: { State: string }; Spec?: { ContainerSpec?: { Labels?: Record<string, string> }; Resources?: { Limits?: { MemoryBytes?: number }; Reservations?: { MemoryBytes?: number } } } }>>("GET", `/tasks?filters=${tf}`).catch(() => ({ json: [] })),
    ]);
    const totalBytes = info.json?.MemTotal ?? 0;
    if (!totalBytes) return null;
    const holders: Array<{ instanceId: string; state: string; bytes: number }> = [];
    for (const c of list.json ?? []) {
      const l = c.Labels ?? {};
      if (l["com.docker.swarm.task.id"]) continue; // swarm tasks: counted from /tasks below
      if (l["hermes.role"] === "netns") { holders.push({ instanceId: "", state: c.State ?? "running", bytes: HOLDER_RESERVE_BYTES }); continue; }
      holders.push({ instanceId: l["hermes.instance"] ?? "", state: c.State ?? "running", bytes: Number(l["hermes.reserve"]) || this.reserve() });
    }
    for (const t of tasks.json ?? []) {
      const id = t.Spec?.ContainerSpec?.Labels?.["hermes.instance"];
      if (!id || ["failed", "rejected", "complete", "shutdown", "orphaned", "remove", "new", "pending"].includes(t.Status.State)) continue;
      holders.push({ instanceId: id, state: t.Status.State, bytes: t.Spec?.Resources?.Reservations?.MemoryBytes ?? t.Spec?.Resources?.Limits?.MemoryBytes ?? 0 });
    }
    return { totalBytes, reservedBytes: holders.reduce((a, h) => a + h.bytes, 0), holders };
  }

  // Volumes are handled by swarm jobs on the box (DockerDriver): the proxy's existing, audited policy. Without swarm
  // (WORKER_CONSTRAINT empty) only the removal is needed, and dockerd is this host's: asked directly.
  async removeVolume(volumeName: string, opts?: { attempts?: number; pollMs?: number }) {
    if (!this.jobs) {
      if (!/^hermes-user-[a-z0-9]{6,64}$/.test(volumeName)) throw new Error(`refusing to remove volume ${JSON.stringify(volumeName)}`);
      for (let i = 1; ; i++) {
        try { await this.call("DELETE", `/volumes/${volumeName}`); return; } catch (err) {
          if (err instanceof DriverNotFound) return;
          // 409: a container that is still going away holds it.
          if (!(err instanceof DockerApiError && err.status === 409) || i >= (opts?.attempts ?? 6)) throw err;
          await new Promise((r) => setTimeout(r, opts?.pollMs ?? 2000));
        }
      }
    }
    return this.jobs.removeVolume(volumeName, opts);
  }
  async listOwnedVolumes(): Promise<OwnedVolume[] | null> { return this.jobs ? this.jobs.listOwnedVolumes() : null; }
  async volumeUsage(volumeNames: string[]) { return this.jobs ? this.jobs.volumeUsage(volumeNames) : null; }
}
