// In-memory Docker Engine API for the plain-container tests (ContainerDriver, the docker policy proxy): containers with
// checkpoints, execs, image inspect/pull, listings, /info, /tasks and service inspect, served on a unix socket like dockerd.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

type J = Record<string, any>;

/** ENV baked into the image: dockerd's inspect mixes it into Config.Env ahead of the container's own variables. */
export const IMAGE_ENV = ["PATH=/command:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C.UTF-8", "S6_CMD_WAIT_FOR_SERVICES_MAXTIME=0"];
export const ZERO_TIME = "0001-01-01T00:00:00Z";

export interface FakeState { Status: string; Running: boolean; Restarting: boolean; ExitCode: number; Error: string; StartedAt: string; FinishedAt: string }
export interface FakeContainer { Id: string; name: string; body: J; created: number; RestartCount: number; State: FakeState; checkpoints: string[] }
export interface EngineCall { method: string; url: string; path: string; query: URLSearchParams; headers: IncomingHttpHeaders; body: any }

function frame(stream: number, s: string) {
  const b = Buffer.from(s);
  const h = Buffer.alloc(8);
  h[0] = stream;
  h.writeUInt32BE(b.length, 4);
  return Buffer.concat([h, b]);
}

export class FakeEngine {
  readonly dir = mkdtempSync(join(tmpdir(), "ctr-engine-"));
  readonly sock = join(this.dir, "docker.sock");
  containers = new Map<string, FakeContainer>();
  services = new Map<string, J>();
  volumes = new Map<string, J>();
  execs = new Map<string, { container: string; body: J; exitCode: number | null }>();
  calls: EngineCall[] = [];
  /** Image refs `GET /images/{ref}/json` answers 404 for (until pulled). */
  missingImages = new Set<string>();
  /** A pull streams this error line instead of succeeding. */
  pullError: string | null = null;
  /** Exit code of an exec by its second argv word (`prepare`, `resume`); 0 when unset. */
  execExit: Record<string, number> = {};
  execOutput: Record<string, string> = {};
  /** `start?checkpoint=` answers 500 (a restore that runsc refuses). */
  failCheckpointStart = false;
  /** A container id whose restart fails, and dockerd's answer. */
  failRestart: { id: string; message: string } | null = null;
  /** `POST /containers/{id}/checkpoints` answers 500. */
  failCheckpointCreate = false;
  /** `GET /containers/json` ignores the filters (to test the proxy's own filtering). */
  ignoreFilters = false;
  /** The next N volume deletes answer 409 (in use). */
  volumeBusy = 0;
  /** /services answers 503 with this message. */
  noSwarm: string | null = null;
  memUsage = 300 * 2 ** 20;
  info: J = {};
  tasks: J[] = [];
  networks: J[] = [];
  /** Compose services as a container listing shows them (kept apart from `containers`). */
  compose: J[] = [];
  /** Runs a sandbox firewall helper (`hermes-f-*`): its exit code and output. Null = none may run. */
  helper: ((body: J, name: string) => { code: number; out: string }) | null = null;
  /** A stop of these containers hangs until release(). */
  holdStops = new Set<string>();
  private outputs = new Map<string, string>();
  private held: Array<() => void> = [];
  private server: Server;
  private last = 0;

  constructor() {
    this.reset();
    this.server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        let body: any = null;
        try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
        const url = new URL(req.url!, "http://engine");
        const path = url.pathname.replace(/^\/v1\.\d+(?=\/)/, "");
        const call: EngineCall = { method: req.method!, url: req.url!, path, query: url.searchParams, headers: req.headers, body };
        this.calls.push(call);
        this.route(call).then(([status, out, type]) => {
          if (status === 204 || status === 304) { res.writeHead(status); return res.end(); }
          if (Buffer.isBuffer(out)) { res.writeHead(status, { "content-type": type ?? "application/octet-stream" }); return res.end(out); }
          res.writeHead(status, { "content-type": type ?? "application/json" });
          res.end(typeof out === "string" ? out : JSON.stringify(out));
        }, (err) => { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ message: String(err) })); });
      });
    });
  }

  listen() { return new Promise<void>((r) => this.server.listen(this.sock, r)); }
  async close() {
    this.release();
    this.server.closeAllConnections?.();
    await new Promise((r) => this.server.close(r));
    rmSync(this.dir, { recursive: true, force: true });
  }

  reset() {
    this.containers.clear(); this.services.clear(); this.volumes.clear(); this.volumeBusy = 0; this.noSwarm = null; this.execs.clear(); this.calls.length = 0;
    this.missingImages.clear(); this.pullError = null; this.execExit = {}; this.execOutput = {};
    this.failRestart = null; this.failCheckpointStart = false; this.failCheckpointCreate = false; this.ignoreFilters = false;
    this.memUsage = 300 * 2 ** 20; this.tasks = []; this.networks = []; this.compose = []; this.helper = null; this.release();
    this.info = { Name: "box-1", MemTotal: 64 * 2 ** 30, NCPU: 8, ServerVersion: "27.3.1", ExperimentalBuild: true, DefaultRuntime: "vixi",
      Runtimes: { runc: { path: "runc" }, vixi: { path: "/usr/local/bin/vixi-runtime" } }, Swarm: { NodeID: "n1", Cluster: { Spec: { CAConfig: { SigningCAKey: "secret" } } } }, RegistryConfig: { Mirrors: [] } };
  }

  /** Lets every held stop through (and stops holding). */
  release() { this.holdStops.clear(); for (const r of this.held.splice(0)) r(); }

  /** Monotonic RFC 3339 time: two state changes never share a timestamp (dockerd has ns resolution). */
  now() { this.last = Math.max(Date.now(), this.last + 1); return new Date(this.last).toISOString(); }

  /** A container as some earlier control (or another environment) left it. */
  add(name: string, o: { env?: string; running?: boolean; holder?: boolean; instance?: string; user?: string; reserve?: number; labels?: Record<string, string>;
    checkpoints?: string[]; image?: string; exitCode?: number; restartCount?: number; body?: J } = {}) {
    const id = /^hermes-[un]-([0-9a-f]{12})/.exec(name)?.[1] ?? "000000000000";
    const labels: Record<string, string> = { "hermes.managed": "control", "hermes.user": o.user ?? "u-1", "hermes.instance": o.instance ?? "i-1",
      ...(o.env === "" ? {} : { "hermes.env": o.env ?? "e355a44bd202848b" }), ...(o.holder ? { "hermes.role": "netns" } : {}),
      ...(o.reserve !== undefined ? { "hermes.reserve": String(o.reserve) } : {}), ...o.labels };
    const body: J = o.body ?? { Image: o.image ?? "registry.203-0-113-10.example.net/hermes-user:v1", Env: [], Labels: labels,
      HostConfig: o.holder ? { NetworkMode: "bridge" } : { NetworkMode: `container:hermes-n-${id}`, Mounts: [{ Type: "volume", Source: `hermes-user-${id}`, Target: "/opt/data" }] } };
    const t = this.now();
    const c: FakeContainer = { Id: randomBytes(32).toString("hex"), name, body, created: Math.floor(Date.now() / 1000), RestartCount: o.restartCount ?? 0, checkpoints: [...(o.checkpoints ?? [])],
      State: { Status: o.running ? "running" : "exited", Running: !!o.running, Restarting: false, ExitCode: o.exitCode ?? 0, Error: "", StartedAt: t, FinishedAt: o.running ? ZERO_TIME : t } };
    this.containers.set(name, c);
    return c;
  }

  /**
   * The container's main process dies with `code` (a sandbox OOM kill is 137) and dockerd applies its restart policy:
   * on-failure restarts a non-zero exit up to MaximumRetryCount (RestartCount + 1, a new StartedAt, the same Config.Env
   * and the same joined netns); always / unless-stopped restart any exit; no (or none) leaves it exited.
   */
  crash(name: string, code = 137) {
    const c = this.containers.get(name)!;
    this.setExited(c, code);
    const rp: J = c.body.HostConfig?.RestartPolicy ?? {};
    if (rp.Name === "always" || rp.Name === "unless-stopped" || (rp.Name === "on-failure" && code !== 0 && c.RestartCount < (rp.MaximumRetryCount || Infinity))) {
      c.RestartCount++;
      this.setRunning(c);
    }
    return c;
  }

  /** dockerd restarts (or the box reboots): every running container stops, and dockerd starts again the ones whose restart
   *  policy is always or unless-stopped (on-failure and no stay exited). */
  reboot() {
    for (const c of this.containers.values()) {
      if (!c.State.Running) continue;
      this.setExited(c, 255);
      const rp = c.body.HostConfig?.RestartPolicy?.Name;
      if (rp === "always" || rp === "unless-stopped") this.setRunning(c);
    }
  }

  calledWith(method: string, re: RegExp) { return this.calls.filter((c) => c.method === method && re.test(c.url.replace(/^\/v1\.\d+(?=\/)/, ""))); }
  /** "METHOD url" of every call, in order. */
  log() { return this.calls.map((c) => `${c.method} ${c.url.replace(/^\/v1\.\d+(?=\/)/, "")}`); }

  /** A swarm service as the docker driver made it (replicas 1 = awake). */
  addService(name: string, o: { replicas?: number; env?: string; image?: string; containerEnv?: string[] } = {}) {
    const id = name.slice("hermes-u-".length);
    const s = { ID: `svc-${id}`, Version: { Index: 7 }, CreatedAt: "2026-11-18T00:00:00Z", UpdatedAt: "2026-11-18T00:00:00Z", Spec: {
      Name: name, Labels: { "hermes.managed": "control", "hermes.env": o.env ?? "e355a44bd202848b", "hermes.user": "u-1", "hermes.instance": "i-1" },
      Mode: { Replicated: { Replicas: o.replicas ?? 1 } },
      TaskTemplate: { ContainerSpec: { Image: o.image ?? "registry.203-0-113-10.example.net/hermes-user:v1", Env: o.containerEnv ?? ["HERMES_INSTANCE_ID=i-1", "HERMES_INSTANCE_TOKEN=x"],
        Mounts: [{ Type: "volume", Source: `hermes-user-${id}`, Target: "/opt/data" }] }, Placement: { Constraints: ["node.labels.role==worker"] } },
    } };
    this.services.set(name, s);
    return s;
  }
  private svc(idOrName: string) { return this.services.get(idOrName) ?? [...this.services.values()].find((s) => s.ID === idOrName); }

  private find(idOrName: string) {
    const n = decodeURIComponent(idOrName);
    return this.containers.get(n) ?? [...this.containers.values()].find((c) => c.Id === n || (n.length >= 12 && c.Id.startsWith(n)));
  }

  private inspect(c: FakeContainer) {
    const own: string[] = c.body.Env ?? [];
    const keys = new Set(own.map((e) => e.split("=")[0]));
    return {
      Id: c.Id, Name: `/${c.name}`, Created: new Date(c.created * 1000).toISOString(), RestartCount: c.RestartCount, State: { ...c.State, Paused: false, OOMKilled: false, Dead: c.State.Status === "dead", Pid: c.State.Running ? 4242 : 0 },
      Config: { Image: c.body.Image, Env: [...IMAGE_ENV.filter((e) => !keys.has(e.split("=")[0])), ...own], Labels: c.body.Labels ?? {}, Entrypoint: c.body.Entrypoint ?? null, Cmd: c.body.Cmd ?? ["/init"] },
      HostConfig: c.body.HostConfig ?? {},
      NetworkSettings: { Networks: { net: { IPAddress: "172.30.0.9", IPPrefixLen: 16, Gateway: "172.30.0.1" } } },
      Mounts: (c.body.HostConfig?.Mounts ?? []).map((m: J) => ({ Type: m.Type, Name: m.Source, Source: `/var/lib/docker/volumes/${m.Source}/_data`, Destination: m.Target, Driver: "local", RW: !m.ReadOnly })),
    };
  }

  private setRunning(c: FakeContainer) { c.State = { ...c.State, Status: "running", Running: true, Restarting: false, ExitCode: 0, Error: "", StartedAt: this.now(), FinishedAt: ZERO_TIME }; }
  private setExited(c: FakeContainer, code = 0) { c.State = { ...c.State, Status: "exited", Running: false, Restarting: false, ExitCode: code, FinishedAt: this.now() }; }

  private matches(c: FakeContainer, filters: J, all: boolean) {
    if (this.ignoreFilters) return true;
    if (!all && !c.State.Running) return false;
    const labels: Record<string, string> = c.body.Labels ?? {};
    for (const l of (filters.label ?? []) as string[]) {
      const [k, v] = l.split("=") as [string, string | undefined];
      if (!(k in labels) || (v !== undefined && labels[k] !== v)) return false;
    }
    if (filters.status && !(filters.status as string[]).includes(c.State.Status)) return false;
    return true;
  }

  private async route(r: EngineCall): Promise<[number, unknown, string?]> {
    const { method, path, query: q } = r;
    let { body } = r;
    let m: RegExpExecArray | null;
    const nf = (what = "container"): [number, unknown] => [404, { message: `No such ${what}` }];
    if (this.noSwarm && /^\/services\//.test(path)) return [503, { message: this.noSwarm }];
    if (method === "GET" && path === "/info") return [200, this.info];
    if (method === "GET" && path === "/networks") return [200, this.networks];
    if (method === "GET" && path === "/containers/self-proxy/json") return [200, { Id: "9".repeat(64), Image: `sha256:${"a".repeat(64)}`, Config: { Labels: { "com.docker.compose.project": "vixi" } } }];
    if (method === "GET" && path === "/tasks") {
      // A service's tasks (swarm services of the docker driver, before a switch to containers): one per replica state.
      const svc = (JSON.parse(q.get("filters") ?? "{}") as J).service?.[0];
      if (!svc) return [200, this.tasks];
      const s = this.svc(svc);
      if (!s) return [200, []];
      const up = (s.Spec.Mode?.Replicated?.Replicas ?? 0) > 0;
      return [200, [{ ID: `task-${s.ID}`, NodeID: "n1", DesiredState: up ? "running" : "shutdown", CreatedAt: "2026-11-19T00:00:00Z", Status: { State: up ? "running" : "complete" } }]];
    }
    if (method === "GET" && (m = /^\/nodes\/([^/]+)$/.exec(path))) return [200, { ID: m[1], Description: { Hostname: "worker-1" } }];
    if (method === "POST" && path === "/services/create") { this.services.set(body.Name, { ID: `id-${body.Name}`, Version: { Index: 1 }, Spec: body }); return [201, { ID: `id-${body.Name}` }]; }
    if ((m = /^\/services\/([^/]+)(\/logs|\/update)?$/.exec(path))) {
      const s = this.svc(decodeURIComponent(m[1]!));
      if (!s) return nf("service");
      if (method === "GET" && !m[2]) return [200, s];
      if (method === "GET" && m[2] === "/logs") return [200, Buffer.concat([frame(1, "swarm line\n")]), "application/vnd.docker.multiplexed-stream"];
      if (method === "DELETE" && !m[2]) { this.services.delete(s.Spec.Name); return [200, {}]; }
      if (method === "POST" && m[2] === "/update") {
        if (Number(q.get("version")) !== s.Version.Index) return [400, { message: "update out of sequence" }];
        s.Spec = body; s.Version.Index++;
        return [200, { Warnings: [] }];
      }
    }
    if (method === "DELETE" && (m = /^\/volumes\/([^/]+)$/.exec(path))) {
      const name = decodeURIComponent(m[1]!);
      if (this.volumeBusy > 0) { this.volumeBusy--; return [409, { message: "volume is in use" }]; }
      return this.volumes.delete(name) ? [204, null] : nf("volume");
    }
    if (method === "GET" && (m = /^\/volumes\/([^/]+)$/.exec(path))) { const v = this.volumes.get(decodeURIComponent(m[1]!)); return v ? [200, v] : nf("volume"); }
    if (method === "GET" && (m = /^\/images\/(.+)\/json$/.exec(path))) {
      const ref = decodeURIComponent(m[1]!);
      if (this.missingImages.has(ref)) return nf("image");
      return [200, { Id: `sha256:${"e".repeat(64)}`, RepoTags: [ref], RepoDigests: [`${ref.split(/[:@]/)[0]}@sha256:${"e".repeat(64)}`], Config: { Env: IMAGE_ENV }, GraphDriver: { Data: { MergedDir: "/var/lib/docker/overlay2/x" } } }];
    }
    if (method === "POST" && path === "/images/create") {
      const from = q.get("fromImage") ?? "", tag = q.get("tag") ?? "latest";
      if (this.pullError) return [200, `{"status":"Pulling from ${from}"}\n{"errorDetail":{"message":"${this.pullError}"},"error":"${this.pullError}"}\n`];
      for (const x of this.missingImages) if (x.startsWith(from) && x.includes(tag)) this.missingImages.delete(x);
      return [200, `{"status":"Pulling from ${from}","id":"${tag}"}\n{"status":"Status: Downloaded newer image for ${from}:${tag}"}\n`];
    }
    if (method === "GET" && path === "/containers/json") {
      const filters = JSON.parse(q.get("filters") ?? "{}") as J;
      const all = q.get("all") === "1" || q.get("all") === "true";
      if (filters.label?.some?.((l: string) => l.startsWith("com.docker.compose.project="))) return [200, this.compose];
      return [200, [...this.containers.values()].filter((c) => this.matches(c, filters, all)).map((c) => ({
        Id: c.Id, Names: [`/${c.name}`], Image: c.body.Image, ImageID: `sha256:${"e".repeat(64)}`, Command: "/init", Created: c.created, State: c.State.Status,
        Status: c.State.Running ? "Up 2 minutes" : `Exited (${c.State.ExitCode}) 1 minute ago`, Labels: c.body.Labels ?? {}, Ports: [],
        HostConfig: { NetworkMode: c.body.HostConfig?.NetworkMode }, NetworkSettings: { Networks: { bridge: { IPAddress: "172.17.0.9" } } },
        Mounts: (c.body.HostConfig?.Mounts ?? []).map((x: J) => ({ Type: x.Type, Name: x.Source, Source: `/var/lib/docker/volumes/${x.Source}/_data`, Destination: x.Target, Driver: "local", RW: !x.ReadOnly })),
      }))];
    }
    if (method === "POST" && path === "/containers/create") {
      const name = q.get("name") ?? "";
      if (this.containers.has(name)) return [409, { message: `Conflict. The container name "/${name}" is already in use` }];
      // Like dockerd: the joined container's name becomes its id, and the default runtime is recorded.
      const joined = /^container:(.+)$/.exec(body.HostConfig?.NetworkMode ?? "")?.[1];
      const target = joined ? this.find(joined) : undefined;
      if (this.helper && body.HostConfig) body = { ...body, HostConfig: { ...body.HostConfig, Runtime: body.HostConfig.Runtime ?? this.info.DefaultRuntime, ...(target ? { NetworkMode: `container:${target.Id}` } : {}) } };
      const c: FakeContainer = { Id: randomBytes(32).toString("hex"), name, body, created: Math.floor(Date.now() / 1000), RestartCount: 0, checkpoints: [],
        State: { Status: "created", Running: false, Restarting: false, ExitCode: 0, Error: "", StartedAt: ZERO_TIME, FinishedAt: ZERO_TIME } };
      this.containers.set(name, c);
      return [201, { Id: c.Id, Warnings: [] }];
    }
    if ((m = /^\/exec\/([0-9a-f]{64})\/(start|json)$/.exec(path))) {
      const ex = this.execs.get(m[1]!);
      if (!ex) return nf("exec instance");
      if (method === "POST" && m[2] === "start") {
        const verb = String(ex.body.Cmd?.[1] ?? "");
        ex.exitCode = this.execExit[verb] ?? 0;
        const out = this.execOutput[verb] ?? `vixi-hibernate ${verb}: ok\n`;
        return [200, frame(ex.exitCode ? 2 : 1, out), "application/vnd.docker.multiplexed-stream"];
      }
      if (method === "GET") return [200, { ID: m[1], Running: false, ExitCode: ex.exitCode, ContainerID: this.find(ex.container)?.Id, Pid: 0, ProcessConfig: { entrypoint: ex.body.Cmd?.[0], arguments: ex.body.Cmd?.slice(1), user: ex.body.User, privileged: false } }];
    }
    if ((m = /^\/containers\/([^/]+)(\/[a-z]+)?(?:\/([^/]+))?$/.exec(path))) {
      const c = this.find(m[1]!);
      const sub = m[2] ?? "", ck = m[3] ? decodeURIComponent(m[3]) : undefined;
      if (!c) return nf();
      if (method === "GET" && sub === "/json") return [200, this.inspect(c)];
      if (method === "DELETE" && !sub) {
        if (c.State.Running && !["1", "true"].includes(q.get("force") ?? "")) return [409, { message: "You cannot remove a running container. Stop the container before attempting removal or force remove" }];
        this.containers.delete(c.name); // its checkpoints live in the container's directory: gone with it
        return [204, null];
      }
      if (method === "POST" && sub === "/start") {
        const cp = q.get("checkpoint");
        if (c.State.Running) return [304, null];
        if (cp !== null) {
          if (this.failCheckpointStart) return [500, { message: "failed to create task for container: OCI runtime restore failed: runsc: restore: bad snapshot" }];
          if (!c.checkpoints.includes(cp)) return [500, { message: `checkpoint ${cp} does not exist` }];
        }
        this.setRunning(c);
        return [204, null];
      }
      if (method === "POST" && sub === "/stop") {
        if (this.holdStops.has(c.name)) await new Promise<void>((res) => this.held.push(res));
        if (!c.State.Running) return [304, null];
        this.setExited(c, 0);
        return [204, null];
      }
      // Like dockerd: a restart of a stopped container starts it.
      if (method === "POST" && sub === "/restart" && this.failRestart?.id === c.Id) return [500, { message: this.failRestart.message }];
      if (method === "POST" && sub === "/restart") { this.setRunning(c); return [204, null]; }
      if (method === "POST" && sub === "/wait" && this.helper && c.name.startsWith("hermes-f-")) {
        const r = this.helper(c.body, c.name);
        this.outputs.set(c.name, r.out);
        this.setExited(c, r.code);
        return [200, { StatusCode: r.code }];
      }
      if (method === "GET" && sub === "/logs" && this.outputs.has(c.name)) return [200, frame(1, this.outputs.get(c.name)!), "application/vnd.docker.multiplexed-stream"];
      if (method === "GET" && sub === "/logs") return [200, Buffer.concat([frame(1, "line one\nline "), frame(2, "two\n")]), "application/vnd.docker.multiplexed-stream"];
      if (method === "GET" && sub === "/stats") {
        return [200, { read: new Date().toISOString(), name: `/${c.name}`, id: c.Id, memory_stats: { usage: this.memUsage, limit: 1.5 * 2 ** 30, stats: { anon: 1, file: 2 } },
          cpu_stats: { cpu_usage: { total_usage: 123 } }, networks: { eth0: { rx_bytes: 1, tx_bytes: 2 } }, pids_stats: { current: 40 } }];
      }
      if (sub === "/checkpoints") {
        if (method === "GET" && !ck) return [200, c.checkpoints.map((Name) => ({ Name }))];
        if (method === "POST" && !ck) {
          if (this.failCheckpointCreate) return [500, { message: "checkpoint failed: runsc: checkpoint: sandbox busy" }];
          if (!c.State.Running) return [409, { message: "Container is not running" }];
          c.checkpoints.push(body.CheckpointID);
          if (body.Exit) this.setExited(c, 0);
          return [201, null];
        }
        if (method === "DELETE" && ck) {
          if (!c.checkpoints.includes(ck)) return nf("checkpoint");
          c.checkpoints = c.checkpoints.filter((x) => x !== ck);
          return [204, null];
        }
      }
      if (method === "POST" && sub === "/exec" && !ck) {
        if (!c.State.Running) return [409, { message: `Container ${c.Id} is not running` }];
        const id = randomBytes(32).toString("hex");
        this.execs.set(id, { container: c.name, body, exitCode: null });
        return [201, { Id: id }];
      }
    }
    return [404, { message: `fake engine: no route for ${method} ${path}` }];
  }
}
