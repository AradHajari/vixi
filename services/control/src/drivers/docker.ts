// DockerDriver: Docker Engine HTTP API over the Swarm manager's unix socket. One replicated service per user.
import { createHash } from "node:crypto";
import { Client } from "undici";
import { DriverNotFound, type OwnedService, type OwnedVolume, type DriverState, type DriverStatus, type InstanceDriver, type InstanceSpec } from "./types";

export interface DockerDriverOptions {
  socketPath: string;
  constraint: string;
  memoryBytes: number;
  /** Swarm memory reservation per instance (defaults to the limit). */
  reserveBytes?: number;
  nanoCpus: number;
  /** Named volume with the shared browser (chrome-headless-shell + agent-browser + node), mounted read-only at /opt/browser. The slim image has none. */
  browserVolume?: string;
  /** Named volume with the coding toolchain (rg, fd, gh, uv, ctags, zig as cc/c++, make, pnpm...), mounted read-only at /opt/devtools. */
  devtoolsVolume?: string;
  /** base64 JSON {username,password,serveraddress}; sent as X-Registry-Auth on service create/update. */
  registryAuthB64?: string;
  /** API version prefix, e.g. "/v1.43". Empty = daemon default. */
  apiPrefix?: string;
  /**
   * Opaque id of the environment that owns the services this driver creates (hash of its database), written as the
   * `hermes.env` label. Prod and staging share one swarm and one worker; only services carrying this id are ever swept.
   */
  envId?: string;
  /** Used to resolve image tags to digests in our registry (tests inject a fake). */
  fetch?: typeof fetch;
  /** Extra /etc/hosts lines for instances (`"<ip> <host> [aliases]"`). Local dev only (scripts/dev maps *.vixi.localhost to the host); unset in prod. */
  extraHosts?: string[];
}

const MANIFEST_ACCEPT = [
  "application/vnd.oci.image.index.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json", "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

interface ServiceInspect {
  ID: string;
  CreatedAt?: string;
  UpdatedAt?: string;
  Version: { Index: number };
  Spec: {
    Name: string;
    Labels?: Record<string, string>;
    Mode?: { Replicated?: { Replicas?: number } };
    TaskTemplate: { ContainerSpec: { Image: string; Env?: string[] }; ForceUpdate?: number; [k: string]: unknown };
    [k: string]: unknown;
  };
}
interface Task { ID: string; ServiceID?: string; Slot?: number; NodeID?: string; DesiredState: string; CreatedAt: string; UpdatedAt?: string; Status: { State: string; Err?: string; Message?: string }; Spec?: { ContainerSpec?: { Image?: string; Labels?: Record<string, string> }; Resources?: { Limits?: { MemoryBytes?: number }; Reservations?: { MemoryBytes?: number } } } }

/** Stable id of the environment behind a DATABASE_URL (host, port, database name): prod and staging differ in it, replicas of one environment agree. */
export function envIdFromDatabaseUrl(url: string): string {
  let key = url;
  try { const u = new URL(url); key = `${u.hostname}:${u.port}${u.pathname}`; } catch { /* not a URL: hash it whole */ }
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/** dockerd on a host where no swarm was ever set up. A manager without quorum says something else, and is an error. */
export const NO_SWARM = /docker swarm init/;
export class DockerApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/**
 * How long Docker waits after SIGTERM before SIGKILL (ns). Sized like upstream Hermes sizes its own supervisor budget
 * (gateway/restart.py: drain 30 s + cleanup reserve 10 s + margin = 70 s): the image's s6 waits S6_SERVICES_GRACETIME
 * 70 s then S6_KILL_GRACETIME 5 s, all inside this, so a run that needs the whole drain settles (and is recorded for
 * resume) instead of being killed mid-cleanup (QA 2026-10-29 UX-PERM-6). finishDrain allows 90 s (env.ts).
 */
export const STOP_GRACE_NS = 75_000_000_000;
/** Processes + threads one user container may hold (Swarm `Resources.Limits.Pids`, API 1.41+). */
export const USER_PIDS_LIMIT = 4096;
/** setuid/file-capability binaries gain nothing inside a user container. The image needs none: s6 starts as root and only
 *  drops to `hermes` (s6-setuidgid), there is no sudo, Chromium runs with --no-sandbox. Swarm API 1.42+ (older daemons ignore it). */
const NO_NEW_PRIVILEGES = { NoNewPrivileges: true };
/** Capabilities of the container's root (s6 + cont-init only; `hermes` processes hold none either way). Docker's default
 *  set minus everything the boot does not use (NET_RAW, MKNOD, SYS_CHROOT, SETFCAP, SETPCAP, FSETID, AUDIT_WRITE,
 *  NET_BIND_SERVICE). Kept: CHOWN/FOWNER/DAC_OVERRIDE (010-vixi hands the volume to hermes, root-only secret dirs),
 *  SETUID/SETGID (s6-setuidgid), KILL (s6 stopping hermes processes). Verified on staging under gVisor 2026-11-15:
 *  boot, terminal, git, pip, browser, background processes, sleep/wake (security audit 2026-11-11 Gateways #4). */
export const USER_CAP_ADD = ["CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_FOWNER", "CAP_KILL", "CAP_SETGID", "CAP_SETUID"];
const CAPS = { CapabilityDrop: ["ALL"], CapabilityAdd: USER_CAP_ADD };
/** Public image for the one-shot worker jobs (volume purge, volume listing). */
export const JOB_IMAGE = "docker:27-cli";
/** Exit 0 = removed (or never there), 3 = still mounted by a container, 1 = anything else (on gVisor workers: the node's Docker socket is unreachable). */
export const RM_SCRIPT = 'out=$(docker volume rm -f "$VOL" 2>&1) && exit 0; echo "$out"; case "$out" in *"in use"*) exit 3;; esac; exit 1';
/** Empties the volume, then looks again: anything written meanwhile means something still has it mounted (exit 5), not a purge. */
export const WIPE_SCRIPT = 'find /vol -mindepth 1 -delete || exit 1; sleep 3; [ -z "$(ls -A /vol)" ] || exit 5';
/** `V <name>` per volume directory; `L <name> <env id>` per label found in Docker's volume metadata (JSON records, label keys sorted). */
export const LIST_SCRIPT = `cd /vols || exit 1
for d in hermes-user-*; do [ -d "$d" ] && echo "V $d"; done
grep -ao '"Name":"hermes-user-[a-z0-9]*","Driver":"local","Labels":{"hermes.env":"[0-9a-f]*"' metadata.db 2>/dev/null | sed 's/.*"Name":"\\([^"]*\\)".*"hermes.env":"\\([^"]*\\)"/L \\1 \\2/' | sort -u
exit 0`;
/** `F <total KiB> <free KiB>` for the volumes filesystem, then `U <name> <KiB>` per volume named in $VOLS (awake ones only: du is not free). */
export const USAGE_SCRIPT = `cd /vols || exit 1
df -Pk . | awk 'NR==2 {print "F", $2, $4}'
for d in $VOLS; do case "$d" in hermes-user-*) [ -d "$d/_data" ] && echo "U $d $(du -sxk "$d/_data" 2>/dev/null | cut -f1)";; esac; done
exit 0`;
export const envToMap = (env: string[] = []) => Object.fromEntries(env.map((e) => { const i = e.indexOf("="); return [e.slice(0, i), e.slice(i + 1)]; }));
export const mapToEnv = (m: Record<string, string>) => Object.entries(m).map(([k, v]) => `${k}=${v}`);

/**
 * `host/repo:tag` -> `host/repo:tag@sha256:…` via the registry API (HEAD on the manifest). Falls back to the tag on any
 * error. Shared by both drivers; `cache` holds a resolution for 30 s.
 */
export async function pinImageRef(image: string, cache: Map<string, { ref: string; at: number }>, registryAuthB64?: string, fetchFn: typeof fetch = fetch): Promise<string> {
  if (image.includes("@sha256:")) return image;
  const m = /^([a-z0-9.-]+\.[a-z]{2,}(?::\d+)?)\/([a-z0-9._/-]+?)(?::([\w][\w.-]{0,127}))?$/.exec(image);
  if (!m) return image;
  const [, host, repo, tag = "latest"] = m;
  const hit = cache.get(image);
  if (hit && Date.now() - hit.at < 30_000) return hit.ref;
  try {
    const headers: Record<string, string> = { accept: MANIFEST_ACCEPT };
    if (registryAuthB64) {
      const a = JSON.parse(Buffer.from(registryAuthB64, "base64").toString("utf8")) as { username?: string; password?: string };
      if (a.username) headers.authorization = `Basic ${Buffer.from(`${a.username}:${a.password ?? ""}`).toString("base64")}`;
    }
    const res = await fetchFn(`https://${host}/v2/${repo}/manifests/${tag}`, { method: "HEAD", headers, signal: AbortSignal.timeout(10_000) });
    const digest = res.headers.get("docker-content-digest");
    if (!res.ok || !digest || !/^sha256:[0-9a-f]{64}$/.test(digest)) return image;
    const ref = `${host}/${repo}:${tag}@${digest}`;
    cache.set(image, { ref, at: Date.now() });
    return ref;
  } catch {
    return image;
  }
}

/**
 * Service removals (delete, scale to 0) go to the swarm manager one at a time, REMOVAL_GAP_MS apart. A burst of
 * concurrent removals crashed dockerd on the shared manager (swarmkit nil pointer in
 * orchestrator.SetServiceTasksRemove, staging 2026-11-18 03:56 UTC: four account deletions in 0.7 s; prod went down
 * with it for ~20 s while dockerd restarted). Nobody waits on a removal, so it costs nothing; wakes (create, scale up)
 * are not queued. One queue per control process (prod and staging each have their own).
 */
export const REMOVAL_GAP_MS = 300;
let removalChain: Promise<unknown> = Promise.resolve();
export function removals<T>(fn: () => Promise<T>, gapMs = REMOVAL_GAP_MS): Promise<T> {
  const run = removalChain.then(fn, fn);
  removalChain = run.then(() => sleep(gapMs), () => sleep(gapMs));
  return run;
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** What capacity() reports per memory holder (a swarm task, a plain instance container, a netns holder). */
type CapacityHolder = { instanceId: string; state: string; bytes: number };
/** capacity()'s listing of plain containers is reused this long (refreshed in the background after that). */
export const PLAIN_LIST_TTL_MS = 10_000;
/** A running netns holder (drivers/container.ts holderBody: `sleep infinity`, its shim, a veth) as admission counts it. */
export const HOLDER_RESERVE_BYTES = 16 * 1024 * 1024;

export class DockerDriver implements InstanceDriver {
  readonly name = "docker";
  private client: Client;
  private proxyAuth: string | null = null;
  private nodeNames = new Map<string, string>();
  private pinned = new Map<string, { ref: string; at: number }>();

  constructor(private o: DockerDriverOptions) {
    // DOCKER_SOCKET may be a unix socket path or an http(s) endpoint: the per-environment Docker policy proxy
    // (src/docker-proxy.ts). `http://:TOKEN@host:2375` sends TOKEN as a bearer token (the proxy refuses calls without it).
    if (/^https?:\/\//.test(o.socketPath)) {
      const u = new URL(o.socketPath);
      const token = decodeURIComponent(u.password || u.username);
      if (token) this.proxyAuth = `Bearer ${token}`;
      this.client = new Client(u.origin, { headersTimeout: 30_000, bodyTimeout: 60_000 });
    } else this.client = new Client("http://localhost", { socketPath: o.socketPath, headersTimeout: 30_000, bodyTimeout: 60_000 });
  }

  async close() { await this.client.close(); }

  /**
   * `host/repo:tag` -> `host/repo:tag@sha256:…` via the registry API. Swarm keeps using a node's cached copy of a
   * moving tag like `:latest`, so without this a sleeping instance would wake on the old image forever.
   * Falls back to the tag on any error (the instance still starts).
   */
  async pinImage(image: string): Promise<string> {
    return pinImageRef(image, this.pinned, this.o.registryAuthB64, this.o.fetch ?? fetch);
  }

  private async call<T = unknown>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, registryAuth = false): Promise<{ status: number; json: T | null; raw: Buffer }> {
    const headers: Record<string, string> = {};
    if (this.proxyAuth) headers.authorization = this.proxyAuth;
    if (body !== undefined) headers["content-type"] = "application/json";
    if (registryAuth && this.o.registryAuthB64) headers["x-registry-auth"] = this.o.registryAuthB64;
    const res = await this.client.request({ method, path: (this.o.apiPrefix ?? "") + path, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const raw = Buffer.from(await res.body.arrayBuffer());
    let json: T | null = null;
    if ((res.headers["content-type"] ?? "").toString().includes("json") && raw.length) {
      try { json = JSON.parse(raw.toString("utf8")) as T; } catch { /* not json */ }
    }
    if (res.statusCode >= 400) {
      const msg = (json as { message?: string } | null)?.message ?? raw.toString("utf8").slice(0, 300);
      if (res.statusCode === 404) throw new DriverNotFound(msg);
      throw new DockerApiError(res.statusCode, `docker ${method} ${path}: ${res.statusCode} ${msg}`);
    }
    return { status: res.statusCode, json, raw };
  }

  private resources() {
    const reserve = Math.min(this.o.reserveBytes ?? this.o.memoryBytes, this.o.memoryBytes);
    // Pids: a fork bomb in one person's container stops at its own ceiling (threads count; a busy instance uses well under 1500).
    return { Limits: { MemoryBytes: this.o.memoryBytes, NanoCPUs: this.o.nanoCpus, Pids: USER_PIDS_LIMIT }, Reservations: { MemoryBytes: reserve } };
  }

  async capacity() {
    const filters = encodeURIComponent(JSON.stringify({ "desired-state": ["running"] }));
    const [nodes, tasks] = await Promise.all([
      this.call<Array<{ ID: string; Spec?: { Role?: string; Availability?: string; Labels?: Record<string, string> }; Status?: { State?: string }; Description?: { Resources?: { MemoryBytes?: number } } }>>("GET", "/nodes"),
      this.call<Task[]>("GET", `/tasks?filters=${filters}`),
    ]);
    // Nodes that take instances (the WORKER_CONSTRAINT label, not the swarm role: since the one-box move the only node is
    // also the swarm manager and runs the platform too, docs/runbooks/onebox-migration.md).
    const workers = (nodes.json ?? []).filter((n) => matchesConstraint(n.Spec, this.o.constraint) && n.Spec?.Availability === "active" && n.Status?.State === "ready");
    const workerIds = new Set(workers.map((n) => n.ID));
    const totalBytes = workers.reduce((a, n) => a + (n.Description?.Resources?.MemoryBytes ?? 0), 0);
    if (!totalBytes) return null;
    // A service created before reservations existed has only its limit; count that.
    // Only instance tasks that hold memory on a worker: placed there and not already dead. A task still `pending` for lack
    // of room holds nothing. Platform services on the same node are NOT counted (their limits are far above what they use):
    // WORKER_MEMORY_HEADROOM_BYTES keeps room for them, the OS and buildkitd.
    const placed = (tasks.json ?? []).filter((t) => t.NodeID && workerIds.has(t.NodeID) && !!t.Spec?.ContainerSpec?.Labels?.["hermes.instance"] && !["failed", "rejected", "complete", "shutdown", "orphaned", "remove", "new", "pending"].includes(t.Status.State));
    const holders: CapacityHolder[] = placed.map((t) => ({ instanceId: t.Spec?.ContainerSpec?.Labels?.["hermes.instance"] ?? "", state: t.Status.State, bytes: t.Spec?.Resources?.Reservations?.MemoryBytes ?? t.Spec?.Resources?.Limits?.MemoryBytes ?? 0 }));
    // Plain instance containers (and their netns holders) of an environment on INSTANCE_DRIVER=container share the box.
    // Their listing is cached: every wake admission calls this under capLock, and on the default config (no plain
    // containers anywhere) the extra serialized round trip found nothing. Only the first call after a start waits for it.
    const cached = this.plain;
    if (!cached) holders.push(...await this.listPlain());
    else {
      holders.push(...cached.holders);
      if (Date.now() - cached.at >= PLAIN_LIST_TTL_MS) void this.listPlain();
    }
    const reservedBytes = holders.reduce((a, h) => a + h.bytes, 0);
    return { totalBytes, reservedBytes, holders };
  }

  private plain: { at: number; holders: CapacityHolder[] } | null = null;
  private plainListing: Promise<CapacityHolder[]> | null = null;
  /**
   * Plain instance containers by their `hermes.reserve` label, and running netns holders at HOLDER_RESERVE_BYTES each
   * (with no instance id: a holder starts before its instance, which must still count as unplaced until it runs).
   * Single-flight; never throws (a proxy without the container listing refuses it, and nothing is added).
   */
  private listPlain(): Promise<CapacityHolder[]> {
    this.plainListing ??= (async () => {
      const r = await this.call<Array<{ State?: string; Labels?: Record<string, string> }>>("GET", `/containers/json?filters=${encodeURIComponent(JSON.stringify({ label: ["hermes.instance"] }))}`).catch(() => null);
      const out: CapacityHolder[] = [];
      for (const c of r?.json ?? []) {
        const l = c.Labels ?? {};
        if (l["com.docker.swarm.task.id"]) continue;
        if (l["hermes.role"] === "netns") out.push({ instanceId: "", state: c.State ?? "running", bytes: HOLDER_RESERVE_BYTES });
        else if (l["hermes.reserve"]) out.push({ instanceId: l["hermes.instance"] ?? "", state: c.State ?? "running", bytes: Number(l["hermes.reserve"]) || 0 });
      }
      this.plain = { at: Date.now(), holders: out };
      return out;
    })().finally(() => { this.plainListing = null; });
    return this.plainListing;
  }

  /** Shared read-only volumes (browser, toolchain), each renamed per version bump. */
  private sharedMounts() {
    return ([[this.o.browserVolume, "/opt/browser"], [this.o.devtoolsVolume, "/opt/devtools"]] as const)
      .filter(([src]) => !!src).map(([src, target]) => ({ Type: "volume", Source: src!, Target: target, ReadOnly: true }));
  }

  serviceSpec(spec: InstanceSpec) {
    const labels: Record<string, string> = { "hermes.managed": "control", "hermes.user": spec.userId, "hermes.instance": spec.instanceId, ...(this.o.envId ? { "hermes.env": this.o.envId } : {}) };
    return {
      Name: spec.serviceName,
      Labels: labels,
      TaskTemplate: {
        ContainerSpec: {
          Image: spec.image,
          Env: mapToEnv(spec.env),
          Labels: labels,
          Mounts: [
            { Type: "volume", Source: spec.volumeName, Target: "/opt/data", VolumeOptions: { Labels: labels } },
            ...this.sharedMounts(),
          ],
          ...(this.o.extraHosts?.length ? { Hosts: this.o.extraHosts } : {}),
          StopGracePeriod: STOP_GRACE_NS,
          StopSignal: "SIGTERM",
          Privileges: NO_NEW_PRIVILEGES,
          ...CAPS,
        },
        Resources: this.resources(),
        RestartPolicy: { Condition: "on-failure", Delay: 5_000_000_000, MaxAttempts: 5 },
        Placement: { Constraints: [this.o.constraint] },
        // No Networks: tasks land on the worker's default bridge (docker0), firewalled by infra (icc off, no private/metadata egress).
      },
      Mode: { Replicated: { Replicas: 1 } },
      EndpointSpec: { Mode: "vip" },
    };
  }

  async create(spec: InstanceSpec) {
    try {
      await this.inspect(spec.serviceName);
      await this.start(spec.serviceName, spec.env, spec.image);
      return;
    } catch (err) {
      if (!(err instanceof DriverNotFound)) throw err;
    }
    await this.call("POST", "/services/create", this.serviceSpec({ ...spec, image: await this.pinImage(spec.image) }), true);
  }

  private async inspect(name: string) {
    const r = await this.call<ServiceInspect>("GET", `/services/${encodeURIComponent(name)}`);
    return r.json!;
  }

  private async update(name: string, mutate: (s: ServiceInspect["Spec"]) => void) {
    const svc = await this.inspect(name);
    const spec = structuredClone(svc.Spec);
    mutate(spec);
    await this.call("POST", `/services/${encodeURIComponent(svc.ID)}/update?version=${svc.Version.Index}`, spec, true);
  }

  async start(serviceName: string, env: Record<string, string>, image?: string) {
    if (image) image = await this.pinImage(image);
    await this.update(serviceName, (s) => {
      const cs = s.TaskTemplate.ContainerSpec;
      cs.Env = mapToEnv({ ...envToMap(cs.Env), ...env });
      if (image) cs.Image = image;
      if (this.o.extraHosts?.length) (cs as { Hosts?: string[] }).Hosts = this.o.extraHosts;
      // Shared volumes on the next wake: added to services made before them, and a service still on an older
      // (renamed) browser/devtools volume is moved to the current one.
      const m = (cs as { Mounts?: { Source?: string; Target: string }[] }).Mounts;
      if (m) for (const want of this.sharedMounts()) {
        const i = m.findIndex((x) => x.Target === want.Target);
        if (i < 0) m.push(want); else if (m[i]!.Source !== want.Source) m[i] = want;
      }
      // A service made before the env label existed is claimed by the environment whose row woke it (service-level label only: no task restart).
      if (this.o.envId) s.Labels = { ...(s.Labels ?? {}), "hermes.env": this.o.envId };
      s.Mode = { Replicated: { Replicas: 1 } };
      s.TaskTemplate.Resources = this.resources(); // services made before reservations existed pick them up on their next wake
      (cs as { StopGracePeriod?: number }).StopGracePeriod = STOP_GRACE_NS; // and older services the longer stop budget
      const c = cs as { Privileges?: Record<string, unknown> | null };
      c.Privileges = { ...(c.Privileges ?? {}), ...NO_NEW_PRIVILEGES }; // and the no-new-privileges flag (with the pids limit in resources())
      Object.assign(cs, CAPS); // and the capability drop
    });
  }

  async envShape(serviceName: string) {
    const raw = (await this.inspect(serviceName)).Spec.TaskTemplate.ContainerSpec.Env ?? [];
    const seen = new Map<string, number>();
    for (const e of raw) { const k = e.slice(0, Math.max(e.indexOf("="), 0)); seen.set(k, (seen.get(k) ?? 0) + 1); }
    const lengths = Object.fromEntries(Object.entries(envToMap(raw)).map(([k, v]) => [k, v.length]));
    return { lengths, duplicates: [...seen].filter(([, n]) => n > 1).map(([k]) => k) };
  }

  async stop(serviceName: string) {
    await removals(() => this.update(serviceName, (s) => { s.Mode = { Replicated: { Replicas: 0 } }; }));
  }

  async listOwned(): Promise<OwnedService[] | null> {
    if (!this.o.envId) return null;
    const filters = encodeURIComponent(JSON.stringify({ label: [`hermes.managed=control`, `hermes.env=${this.o.envId}`] }));
    const r = await this.call<ServiceInspect[]>("GET", `/services?filters=${filters}`);
    return (r.json ?? []).filter((s) => s.Spec?.Labels?.["hermes.env"] === this.o.envId).map((s) => {
      const mounts = (s.Spec.TaskTemplate.ContainerSpec as { Mounts?: Array<{ Source?: string; Target?: string }> }).Mounts ?? [];
      return {
        name: s.Spec.Name, instanceId: s.Spec.Labels?.["hermes.instance"] ?? null, userId: s.Spec.Labels?.["hermes.user"] ?? null,
        volume: mounts.find((m) => m.Target === "/opt/data")?.Source ?? null, replicas: s.Spec.Mode?.Replicated?.Replicas ?? 0,
        updatedAt: Date.parse(s.UpdatedAt ?? s.CreatedAt ?? "") || 0,
      };
    });
  }

  async destroy(serviceName: string) {
    await removals(async () => {
      try { await this.call("DELETE", `/services/${encodeURIComponent(serviceName)}`); } catch (err) { if (!(err instanceof DriverNotFound)) throw err; }
    });
  }

  /**
   * Runs `script` once on every worker (a global job), waits for every task to finish and always removes the job service.
   * `err` is "" when every task completed; a failed task reads like "task: non-zero exit (3)" (the script's output is
   * only in the logs, so scripts signal their reason through the exit code). No registry auth unless asked: the default
   * image is public, and the private registry's credentials make Docker Hub pulls fail with "No such image".
   */
  private async workerJob(name: string, script: string, mounts: unknown[], o: { image: string; auth?: boolean; pollMs: number; env?: string[]; labels?: Record<string, string>; logs?: boolean }): Promise<{ err: string; logs: string[] }> {
    try {
      await this.call("POST", "/services/create", {
        Name: name,
        Labels: o.labels ?? {},
        Mode: { GlobalJob: {} },
        TaskTemplate: {
          ContainerSpec: { Image: o.image, Command: ["sh", "-c", script], Env: o.env ?? [], Mounts: mounts },
          RestartPolicy: { Condition: "none" },
          Placement: { Constraints: [this.o.constraint] },
        },
      }, !!o.auth);
      const filters = encodeURIComponent(JSON.stringify({ service: [name] }));
      let tasks: Task[] = [];
      for (let w = 0; w < 40; w++) {
        tasks = (await this.call<Task[]>("GET", `/tasks?filters=${filters}`)).json ?? [];
        if (tasks.length && tasks.every((t) => ["complete", "failed", "rejected", "shutdown", "orphaned"].includes(t.Status.State))) break;
        await new Promise((r) => setTimeout(r, o.pollMs));
      }
      const bad = tasks.filter((t) => t.Status.State !== "complete");
      const err = tasks.length && !bad.length ? "" : bad.length ? bad.map((t) => t.Status.Err ?? t.Status.Message ?? t.Status.State).join("; ").slice(0, 200) : "no job task ran";
      const logs = o.logs && !err ? demuxDockerLogs((await this.call("GET", `/services/${encodeURIComponent(name)}/logs?stdout=true&tail=5000`)).raw) : [];
      return { err, logs };
    } finally {
      await this.destroy(name).catch(() => undefined);
    }
  }

  /**
   * Delete a user's data volume on whichever worker holds it (volumes are node-local, the manager API cannot reach
   * them). Runs one-shot global jobs on every active worker, waits for every task to finish, retries while the stopped
   * instance's container still holds the volume, and always removes the job services. Throws when any node could not
   * purge it, so the caller can alert instead of claiming success. Only `hermes-user-<id>` volumes are ever touched.
   *
   * Two steps per attempt: (1) `docker volume rm -f` through the node's socket; (2) when that fails for any reason other
   * than "in use", wipe the volume's contents through a mount and check it stayed empty. Step 2 exists because
   * workers run gVisor (runsc) as the default runtime, where a bind-mounted /var/run/docker.sock is unreachable
   * ("Cannot connect to the Docker daemon"), so step 1 can never work there; the data is what must go. The emptied
   * volume object (labels only) is left behind on such nodes, so `docker volume inspect` still finds it.
   *
   * A volume that is still in use (exit 3) is never wiped: its container is still writing, and a wipe under it both
   * loses the race and reports a purge that did not happen (QA MEM-H2). The wipe cannot see a container, so callers
   * must only ask once the instance's task has exited (deleteAccount waits; the janitor waits out the stop grace).
   */
  async removeVolume(volumeName: string, opts: { attempts?: number; pollMs?: number; image?: string } = {}) {
    if (!/^hermes-user-[a-z0-9]{6,64}$/.test(volumeName)) throw new Error(`refusing to remove volume ${JSON.stringify(volumeName)}`);
    const attempts = opts.attempts ?? 6, pollMs = opts.pollMs ?? 2000;
    const job = async (name: string, script: string, mounts: unknown[]) =>
      (await this.workerJob(name.slice(0, 63), script, mounts, { image: opts.image ?? JOB_IMAGE, auth: opts.image !== undefined, pollMs, env: [`VOL=${volumeName}`], labels: { "hermes.purge": volumeName } })).err;
    const sock = { Type: "bind", Source: "/var/run/docker.sock", Target: "/var/run/docker.sock" };
    let lastErr = "";
    for (let i = 0; i < attempts; i++) {
      const rm = await job(`purge-${volumeName}-${i}`, RM_SCRIPT, [sock]);
      if (!rm) return;
      lastErr = rm;
      if (/exit \(3\)/.test(rm)) lastErr = `volume is in use (${rm})`;
      else {
        const wipe = await job(`purge-${volumeName}-w${i}`, WIPE_SCRIPT, [{ Type: "volume", Source: volumeName, Target: "/vol", VolumeOptions: { NoCopy: true } }]);
        if (!wipe) return;
        lastErr = `${rm}; wipe: ${wipe}`.slice(0, 300);
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
    throw new Error(`could not remove volume ${volumeName}: ${lastErr}`);
  }

  /**
   * Per-user data volumes present on the workers. The manager API cannot list a worker's volumes (and the control
   * plane's socket proxy has VOLUMES off), so a read-only job reads Docker's volume directory: the names, plus each
   * volume's `hermes.env` label where its metadata record can be read. A volume labelled for another environment is
   * left out; one whose label could not be read is returned with `labelled: false` (the caller must prove ownership
   * some other way). null = no environment id, or the job could not run: nothing may be swept.
   */
  async listOwnedVolumes(opts: { pollMs?: number; image?: string } = {}): Promise<OwnedVolume[] | null> {
    if (!this.o.envId) return null;
    const { err, logs } = await this.workerJob(`hermes-volumes-${Date.now().toString(36)}`, LIST_SCRIPT, [{ Type: "bind", Source: "/var/lib/docker/volumes", Target: "/vols", ReadOnly: true }],
      { image: opts.image ?? JOB_IMAGE, auth: opts.image !== undefined, pollMs: opts.pollMs ?? 2000, labels: { "hermes.managed": "volume-list" }, logs: true });
    if (err) throw new Error(`could not list volumes: ${err}`);
    const names = new Set<string>(), env = new Map<string, string>();
    for (const line of logs) {
      const m = /(?:^|\s)([VL]) (hermes-user-[a-z0-9]{6,64})(?: ([0-9a-f]{1,64}))?\s*$/.exec(line);
      if (m?.[1] === "V") names.add(m[2]!); else if (m?.[1] === "L" && m[3]) env.set(m[2]!, m[3]);
    }
    return [...names].filter((n) => !env.has(n) || env.get(n) === this.o.envId).map((name) => ({ name, labelled: env.get(name) === this.o.envId }));
  }

  async volumeUsage(volumeNames: string[], opts: { pollMs?: number; image?: string } = {}) {
    const vols = volumeNames.filter((n) => /^hermes-user-[a-z0-9]{6,64}$/.test(n));
    const { err, logs } = await this.workerJob(`hermes-du-${Date.now().toString(36)}`, USAGE_SCRIPT, [{ Type: "bind", Source: "/var/lib/docker/volumes", Target: "/vols", ReadOnly: true }],
      { image: opts.image ?? JOB_IMAGE, auth: opts.image !== undefined, pollMs: opts.pollMs ?? 2000, env: [`VOLS=${vols.join(" ")}`], labels: { "hermes.managed": "volume-usage" }, logs: true });
    if (err) throw new Error(`could not read volume usage: ${err}`);
    const bytes: Record<string, number> = {};
    let fsTotalBytes = 0, fsFreeBytes = Number.POSITIVE_INFINITY;
    for (const line of logs) {
      const f = /(?:^|\s)F (\d+) (\d+)\s*$/.exec(line);
      if (f) { fsTotalBytes = Math.max(fsTotalBytes, Number(f[1]) * 1024); fsFreeBytes = Math.min(fsFreeBytes, Number(f[2]) * 1024); continue; }
      const u = /(?:^|\s)U (hermes-user-[a-z0-9]{6,64}) (\d+)\s*$/.exec(line);
      if (u) bytes[u[1]!] = Math.max(bytes[u[1]!] ?? 0, Number(u[2]) * 1024);
    }
    return fsTotalBytes ? { bytes, fsTotalBytes, fsFreeBytes } : null;
  }

  async status(serviceName: string): Promise<DriverStatus> {
    let svc: ServiceInspect;
    try { svc = await this.inspect(serviceName); } catch (err) {
      if (err instanceof DriverNotFound) return { state: "missing", node: null, image: null };
      throw err;
    }
    const filters = encodeURIComponent(JSON.stringify({ service: [serviceName] }));
    const tasks = ((await this.call<Task[]>("GET", `/tasks?filters=${filters}`)).json ?? [])
      .sort((a, b) => Date.parse(b.UpdatedAt ?? b.CreatedAt) - Date.parse(a.UpdatedAt ?? a.CreatedAt));
    const replicas = svc.Spec.Mode?.Replicated?.Replicas ?? 0;
    const current = tasks.find((t) => t.DesiredState === "running") ?? tasks[0];
    const image = svc.Spec.TaskTemplate.ContainerSpec.Image ?? null;
    if (!current) return { state: replicas > 0 ? "starting" : "stopped", node: null, image };
    const state = mapTaskState(current.Status.State, current.DesiredState, replicas);
    const node = current.NodeID ? await this.nodeName(current.NodeID) : null;
    return { state, node, image, message: current.Status.Err || current.Status.Message };
  }

  private async nodeName(id: string) {
    const cached = this.nodeNames.get(id);
    if (cached) return cached;
    try {
      const r = await this.call<{ Description?: { Hostname?: string } }>("GET", `/nodes/${encodeURIComponent(id)}`);
      const name = r.json?.Description?.Hostname ?? id;
      this.nodeNames.set(id, name);
      return name;
    } catch { return id; }
  }

  async logs(serviceName: string, tail: number) {
    const r = await this.call("GET", `/services/${encodeURIComponent(serviceName)}/logs?stdout=true&stderr=true&timestamps=true&tail=${Math.max(1, Math.min(5000, tail))}`);
    return demuxDockerLogs(r.raw);
  }
}

export function mapTaskState(state: string, desired: string, replicas: number): DriverState {
  // A task still running but told to shut down is mid-flush (agent SIGTERM): not stopped yet.
  if (state === "running") return desired === "running" ? "running" : "stopping";
  if (["new", "pending", "assigned", "accepted", "preparing", "ready", "starting"].includes(state)) return "starting";
  if (["failed", "rejected", "orphaned"].includes(state)) return replicas > 0 ? "failed" : "stopped";
  return replicas > 0 ? "starting" : "stopped";
}

/** Docker multiplexed stream: 8-byte header [stream, 0, 0, 0, size BE u32] + payload. Falls back to raw text (TTY). */
export function demuxDockerLogs(buf: Buffer): string[] {
  const out: string[] = [];
  let i = 0;
  const looksMuxed = buf.length >= 8 && [0, 1, 2].includes(buf[0]!) && buf[1] === 0 && buf[2] === 0 && buf[3] === 0;
  if (!looksMuxed) return buf.toString("utf8").split("\n").filter(Boolean);
  let text = "";
  while (i + 8 <= buf.length) {
    const size = buf.readUInt32BE(i + 4);
    text += buf.subarray(i + 8, i + 8 + size).toString("utf8");
    i += 8 + size;
  }
  for (const line of text.split("\n")) if (line) out.push(line);
  return out;
}

/** Does a node satisfy a single swarm constraint of the form node.labels.<k>==<v> or node.role==<role>? */
export function matchesConstraint(spec: { Role?: string; Labels?: Record<string, string> } | undefined, constraint: string): boolean {
  const lab = /^node\.labels\.([\w.-]+)\s*==\s*(\S+)$/.exec(constraint.trim());
  if (lab) return spec?.Labels?.[lab[1]!] === lab[2];
  const role = /^node\.role\s*==\s*(\S+)$/.exec(constraint.trim());
  return spec?.Role === (role ? role[1] : "worker");
}
