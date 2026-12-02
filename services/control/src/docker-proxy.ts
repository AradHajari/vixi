// Docker policy proxy (security audit 2026-11-11, gateways #3). Sits between ONE control plane (staging or production)
// and the Swarm manager's Docker socket, and lets through only the calls DockerDriver makes, only on that environment's
// objects:
//   - user services `hermes-u-<12 hex>` labelled `hermes.env=<ENV_ID>`: create / inspect / update / delete / logs, with
//     the image limited to our hermes-user repository and no host mounts, networks, published ports, swarm secrets,
//     privilege flags or placement outside the worker constraint;
//   - the one-shot worker jobs (volume purge / wipe / list): exactly the three scripts DockerDriver ships, with exactly
//     their mounts, on the pinned docker CLI image; a purge is refused while another environment's service owns the volume;
//   - read-only node and task listings, with everything but scheduling fields stripped (task env holds other users' tokens).
//   - plain instance containers (ContainerDriver, INSTANCE_DRIVER=container, docs/runbooks/hibernate.md): `hermes-u-<id>`
//     (the same image/mount/caps rules as a user service, no runtime choice, network = its own holder only) and its netns
//     holder `hermes-n-<id>` (the pinned job image running `sleep infinity` under runc, nothing else; both only for an id
//     whose volume, service and container are not another environment's): create / inspect /
//     start (optionally from a `vx-` checkpoint) / stop / delete / logs / memory stats; checkpoints of instance containers;
//     exec of exactly the image's `vixi-hibernate prepare|resume` as root (resume may carry only the new instance token);
//     pulls of the user image and the job image; read-only, stripped container listings and /info.
// Everything else (other containers, other execs, images, volumes, networks, secrets, configs, swarm, plugins, build, ...) is a 403.
// The upstream socket proxy it replaces allowed POST on every service, i.e. root on every node (`--mount /:/host`).
import { timingSafeEqual } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { CKPT_RE, HIBERNATE_CMD, HOLDER_CTR, pullParams, USER_CTR } from "./drivers/container";
import { FirewallError, type FirewallOptions, SandboxFirewall } from "./sandbox-firewall";
import { JOB_IMAGE, LIST_SCRIPT, NO_SWARM, RM_SCRIPT, USAGE_SCRIPT, USER_CAP_ADD, WIPE_SCRIPT } from "./drivers/docker";

export interface ProxyOptions {
  /** Docker socket to forward to. */
  socketPath: string;
  /** `hermes.env` label value of the environment this proxy serves (envIdFromDatabaseUrl of its control's DATABASE_URL). */
  envId: string;
  /** Bearer token the control plane must send (empty = no token check). */
  token?: string;
  /** The only placement constraint user services may carry (control's WORKER_CONSTRAINT). Empty = no swarm: every service
   *  create is refused, and this environment's own data volumes may be deleted directly instead of by a worker job. */
  constraint: string;
  /** Images a user service may run (anchored regex source). */
  imageRe: RegExp;
  /** Image actually run for the worker jobs (JOB_IMAGE pinned by digest); JOB_IMAGE itself is rewritten to it. */
  jobImage: string;
  /** Capabilities a user service may add (default: DockerDriver's USER_CAP_ADD). */
  capAdd?: string[];
  /** The only network a holder may join (control's INSTANCE_NETWORK); unset or "bridge" = the default bridge. */
  network?: string;
  /** Let instances raise the 1024-process ceiling. Only for a runc host, where it is shared by all of them. */
  allowNprocLimit?: boolean;
  /** Firewall every sandbox before it starts (sandbox-firewall.ts); unset = off. Only for a host without swarm. */
  firewall?: FirewallOptions;
}

export class Denied extends Error { constructor(msg: string, public status = 403) { super(msg); } }

const USER_SVC = /^hermes-u-[0-9a-f]{12}$/;
const USER_VOL = /^hermes-user-[a-z0-9]{6,64}$/;
const JOB_SVC = /^(?:purge-hermes-user-[a-z0-9]{6,64}-w?\d{1,3}|hermes-(?:volumes|du)-[a-z0-9]{1,16})$/;
/** Instance env that only a local runc stack may set: VIXI_RUNTIME picks the runtime, HERMES_NPROC_LIMIT drops the image's
 *  1024-process ceiling (docs/perf/user-limits.md #2). Behind this proxy an instance runs under the host's default runtime
 *  (gVisor on the hosted service and with deploy/docker-compose.gvisor.yml; plain runc otherwise), with that ceiling. */
const DENIED_ENV = ["VIXI_RUNTIME", "HERMES_NPROC_LIMIT"];
const SHARED_VOLS: Record<string, RegExp> = { "/opt/browser": /^hermes-browser-[A-Za-z0-9._-]{1,64}$/, "/opt/devtools": /^hermes-devtools-[A-Za-z0-9._-]{1,64}$/ };
const deniedEnv = (o: ProxyOptions) => DENIED_ENV.filter((n) => !(n === "HERMES_NPROC_LIMIT" && o.allowNprocLimit));
type J = Record<string, any>;
const isObj = (v: unknown): v is J => !!v && typeof v === "object" && !Array.isArray(v);
const empty = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && v.length === 0) || (isObj(v) && Object.keys(v).length === 0);
function onlyKeys(o: unknown, allowed: string[], where: string) {
  if (o === undefined || o === null) return;
  if (!isObj(o)) throw new Denied(`${where}: not an object`);
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new Denied(`${where}.${k} is not allowed`);
}

/** A user service spec (create, or the full spec of an update) is safe to run. */
export function checkUserSpec(spec: J, o: ProxyOptions) {
  onlyKeys(spec, ["Name", "Labels", "TaskTemplate", "Mode", "EndpointSpec", "UpdateConfig", "RollbackConfig"], "spec");
  if (typeof spec.Name !== "string" || !USER_SVC.test(spec.Name)) throw new Denied(`service name ${JSON.stringify(spec.Name)} is not a user service`);
  if (spec.Labels?.["hermes.env"] !== o.envId) throw new Denied("service must carry this environment's hermes.env label");
  if (spec.Labels?.["hermes.managed"] !== "control") throw new Denied("service must carry hermes.managed=control");
  const mode = spec.Mode;
  onlyKeys(mode, ["Replicated"], "Mode");
  const replicas = mode?.Replicated?.Replicas ?? 1;
  if (!mode?.Replicated || !Number.isInteger(replicas) || replicas < 0 || replicas > 1) throw new Denied("Mode must be Replicated with 0 or 1 replicas");
  onlyKeys(spec.EndpointSpec, ["Mode", "Ports"], "EndpointSpec");
  if (!empty(spec.EndpointSpec?.Ports)) throw new Denied("published ports are not allowed");
  const tt = spec.TaskTemplate;
  if (!isObj(tt)) throw new Denied("TaskTemplate missing");
  onlyKeys(tt, ["ContainerSpec", "Resources", "RestartPolicy", "Placement", "ForceUpdate", "Runtime", "LogDriver"], "TaskTemplate");
  if (tt.Runtime !== undefined && tt.Runtime !== "container") throw new Denied("TaskTemplate.Runtime must be container");
  if (tt.LogDriver !== undefined && tt.LogDriver !== null) throw new Denied("TaskTemplate.LogDriver is not allowed");
  onlyKeys(tt.Placement, ["Constraints", "Platforms", "Preferences", "MaxReplicas"], "Placement");
  const cons = tt.Placement?.Constraints;
  if (!Array.isArray(cons) || cons.length !== 1 || cons[0] !== o.constraint) throw new Denied(`placement must be exactly [${o.constraint}]`);
  onlyKeys(tt.Resources, ["Limits", "Reservations"], "Resources");
  const cs = tt.ContainerSpec;
  if (!isObj(cs)) throw new Denied("ContainerSpec missing");
  onlyKeys(cs, ["Image", "Env", "Labels", "Mounts", "StopGracePeriod", "StopSignal", "Privileges", "DNSConfig", "Isolation", "Ulimits",
    "Init", "ReadOnly", "CapabilityDrop", "CapabilityAdd", "Hostname", "OomScoreAdj"], "ContainerSpec");
  if (typeof cs.Image !== "string" || !o.imageRe.test(cs.Image)) throw new Denied(`image ${JSON.stringify(cs.Image)} is not allowed`);
  if (cs.Isolation !== undefined && cs.Isolation !== "default") throw new Denied("Isolation must be default");
  // VIXI_RUNTIME=runc makes the host's runtime selector run the container without gVisor (scripts/onebox/vixi-runtime).
  // HERMES_NPROC_LIMIT lifts the 1024-process ceiling that gVisor enforces per sandbox (local runc stacks only).
  if (Array.isArray(cs.Env)) for (const n of deniedEnv(o)) if (cs.Env.some((e: unknown) => typeof e === "string" && e.startsWith(`${n}=`))) throw new Denied(`${n} is not allowed`);
  const add: unknown[] = cs.CapabilityAdd ?? [];
  if (!Array.isArray(add) || add.some((c) => !(o.capAdd ?? USER_CAP_ADD).includes(String(c)))) throw new Denied(`CapabilityAdd ${JSON.stringify(add)} is not allowed`);
  const p = cs.Privileges;
  onlyKeys(p, ["CredentialSpec", "SELinuxContext", "NoNewPrivileges", "Seccomp", "AppArmor"], "Privileges");
  if (p) {
    if (!empty(p.CredentialSpec) || !empty(p.SELinuxContext)) throw new Denied("CredentialSpec / SELinuxContext are not allowed");
    if (p.NoNewPrivileges === false) throw new Denied("NoNewPrivileges may not be turned off");
    for (const k of ["Seccomp", "AppArmor"]) if (p[k] && p[k].Mode !== "default") throw new Denied(`${k} must stay default`);
  }
  checkMounts(cs.Mounts, spec.Name);
}

/** Exactly one /opt/data volume that is the instance's own `hermes-user-<id>`, plus the shared read-only volumes. */
function checkMounts(raw: unknown, name: string) {
  const mounts: J[] = (raw as J[] | undefined) ?? [];
  if (!Array.isArray(mounts)) throw new Denied("Mounts must be a list");
  let data = 0;
  for (const m of mounts) {
    onlyKeys(m, ["Type", "Source", "Target", "ReadOnly", "VolumeOptions"], "Mount");
    if (m.Type !== "volume") throw new Denied(`mount type ${JSON.stringify(m.Type)} is not allowed`);
    onlyKeys(m.VolumeOptions, ["Labels", "NoCopy"], "VolumeOptions"); // no DriverConfig: a local-driver bind (o=bind,device=/) is a host mount
    if (m.Target === "/opt/data") {
      if (!USER_VOL.test(m.Source ?? "") || m.Source.slice("hermes-user-".length) !== name.slice("hermes-u-".length)) throw new Denied("the data volume must be the service's own hermes-user-<id>");
      data++;
    } else if (SHARED_VOLS[m.Target]) {
      if (!SHARED_VOLS[m.Target]!.test(m.Source ?? "") || m.ReadOnly !== true) throw new Denied(`${m.Target} must be a read-only shared volume`);
    } else throw new Denied(`mount target ${JSON.stringify(m.Target)} is not allowed`);
  }
  if (data !== 1) throw new Denied("exactly one /opt/data volume is required");
}

const INSTANCE_LABELS = ["hermes.managed", "hermes.env", "hermes.user", "hermes.instance", "hermes.reserve", "hermes.spec", "hermes.envkeys"];
function checkInstanceLabels(labels: unknown, o: ProxyOptions, role: "instance" | "netns") {
  if (!isObj(labels)) throw new Denied("Labels missing");
  onlyKeys(labels, role === "netns" ? [...INSTANCE_LABELS, "hermes.role"] : INSTANCE_LABELS, "Labels");
  if (labels["hermes.env"] !== o.envId) throw new Denied("container must carry this environment's hermes.env label");
  if (labels["hermes.managed"] !== "control") throw new Denied("container must carry hermes.managed=control");
  if (typeof labels["hermes.instance"] !== "string" || typeof labels["hermes.user"] !== "string") throw new Denied("container must carry hermes.instance and hermes.user");
  if (role === "netns" && labels["hermes.role"] !== "netns") throw new Denied("a holder must carry hermes.role=netns");
  const keys = labels["hermes.envkeys"];
  if (keys !== undefined && (typeof keys !== "string" || keys.length > 8192 || !/^([A-Za-z_][A-Za-z0-9_]*(,[A-Za-z_][A-Za-z0-9_]*)*)?$/.test(keys))) throw new Denied("hermes.envkeys must be a comma list of variable names");
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** An instance container (ContainerDriver.userBody): a user service's rules, plus: no runtime choice, the network of its own holder only. */
export function checkUserContainer(body: J, name: string, o: ProxyOptions) {
  if (!USER_CTR.test(name)) throw new Denied(`container name ${JSON.stringify(name)} is not a user container`);
  onlyKeys(body, ["Image", "Env", "Labels", "StopSignal", "StopTimeout", "HostConfig"], "container");
  if (typeof body.Image !== "string" || !o.imageRe.test(body.Image)) throw new Denied(`image ${JSON.stringify(body.Image)} is not allowed`);
  checkInstanceLabels(body.Labels, o, "instance");
  if (!Array.isArray(body.Env) || body.Env.some((e: unknown) => typeof e !== "string")) throw new Denied("Env must be a list of strings");
  for (const n of deniedEnv(o)) if (body.Env.some((e: string) => e.startsWith(`${n}=`))) throw new Denied(`${n} is not allowed`);
  if (body.StopSignal !== undefined && body.StopSignal !== "SIGTERM") throw new Denied("StopSignal must be SIGTERM");
  if (body.StopTimeout !== undefined && !(Number.isInteger(body.StopTimeout) && body.StopTimeout >= 0 && body.StopTimeout <= 75)) throw new Denied("StopTimeout must be 0-75");
  const h = body.HostConfig;
  if (!isObj(h)) throw new Denied("HostConfig missing");
  // No Runtime (the host's default: gVisor where it is set up), no Privileged, Binds, Devices, PortBindings, ExtraHosts, ...
  onlyKeys(h, ["NetworkMode", "Mounts", "Memory", "MemoryReservation", "NanoCpus", "PidsLimit", "CapDrop", "CapAdd", "SecurityOpt", "RestartPolicy"], "HostConfig");
  if (h.NetworkMode !== `container:hermes-n-${name.slice("hermes-u-".length)}`) throw new Denied("NetworkMode must be the container's own holder");
  checkMounts(h.Mounts, name);
  for (const k of ["Memory", "MemoryReservation", "NanoCpus", "PidsLimit"]) if (!(Number.isInteger(h[k]) && h[k] > 0)) throw new Denied(`HostConfig.${k} must be a positive integer`);
  if (!same(h.CapDrop, ["ALL"])) throw new Denied("CapDrop must be [ALL]");
  const add: unknown[] = h.CapAdd ?? [];
  if (!Array.isArray(add) || add.some((c) => !(o.capAdd ?? USER_CAP_ADD).includes(String(c)))) throw new Denied(`CapAdd ${JSON.stringify(add)} is not allowed`);
  if (!same(h.SecurityOpt, ["no-new-privileges"])) throw new Denied("SecurityOpt must be exactly [no-new-privileges]");
  onlyKeys(h.RestartPolicy, ["Name", "MaximumRetryCount"], "RestartPolicy");
  // Docker would restart it past the firewall, maybe in a new namespace of its holder.
  if (o.firewall && h.RestartPolicy?.Name !== "no") throw new Denied("RestartPolicy must be no with the sandbox firewall");
  if (!["on-failure", "no"].includes(h.RestartPolicy?.Name) || !(Number.isInteger(h.RestartPolicy?.MaximumRetryCount ?? 0) && (h.RestartPolicy?.MaximumRetryCount ?? 0) <= 10)) throw new Denied("RestartPolicy must be on-failure (at most 10) or no");
}

const holderNetworks = (o: ProxyOptions): unknown[] => !o.network || o.network === "bridge" ? [undefined, "bridge", "default"] : [o.network];

/** A netns holder (ContainerDriver.holderBody): the pinned job image's `sleep infinity` under runc and nothing else. Returns the body to send. */
export function checkHolderContainer(body: J, name: string, o: ProxyOptions): J {
  if (!HOLDER_CTR.test(name)) throw new Denied(`container name ${JSON.stringify(name)} is not a holder`);
  onlyKeys(body, ["Image", "Entrypoint", "Cmd", "Labels", "StopSignal", "HostConfig"], "holder");
  if (body.Image !== JOB_IMAGE && body.Image !== o.jobImage) throw new Denied(`holder image ${JSON.stringify(body.Image)} is not allowed`);
  if (!same(body.Entrypoint, ["sleep"]) || !same(body.Cmd, ["infinity"])) throw new Denied("a holder runs `sleep infinity` only");
  checkInstanceLabels(body.Labels, o, "netns");
  if (body.StopSignal !== undefined && body.StopSignal !== "SIGKILL") throw new Denied("holder StopSignal must be SIGKILL");
  const h = body.HostConfig;
  if (!isObj(h)) throw new Denied("HostConfig missing");
  onlyKeys(h, ["Runtime", "NetworkMode", "ExtraHosts", "CapDrop", "SecurityOpt", "ReadonlyRootfs", "Memory", "PidsLimit", "RestartPolicy"], "HostConfig");
  if (h.Runtime !== "runc") throw new Denied("a holder runs under runc");
  if (!holderNetworks(o).includes(h.NetworkMode)) throw new Denied("a holder sits only on INSTANCE_NETWORK (the default bridge when unset)");
  const hosts: unknown[] = h.ExtraHosts ?? [];
  if (!Array.isArray(hosts) || hosts.some((x) => typeof x !== "string" || !/^[A-Za-z0-9.-]{1,253}:[0-9a-fA-F.:]{2,45}$/.test(x))) throw new Denied("ExtraHosts must be host:ip entries");
  if (!same(h.CapDrop, ["ALL"]) || !same(h.SecurityOpt, ["no-new-privileges"]) || h.ReadonlyRootfs !== true) throw new Denied("a holder drops all caps, has no-new-privileges and a read-only rootfs");
  if (!(Number.isInteger(h.Memory) && h.Memory > 0 && h.Memory <= 64 * 2 ** 20) || !(Number.isInteger(h.PidsLimit) && h.PidsLimit > 0 && h.PidsLimit <= 16)) throw new Denied("holder limits out of range");
  onlyKeys(h.RestartPolicy, ["Name", "MaximumRetryCount"], "RestartPolicy");
  if (!["no", "unless-stopped"].includes(h.RestartPolicy?.Name ?? "no")) throw new Denied("holder RestartPolicy must be no or unless-stopped");
  return { ...body, Image: o.jobImage };
}

const HIBERNATE_EXECS = [[HIBERNATE_CMD, "prepare"], [HIBERNATE_CMD, "prepare", "--no-backup"], [HIBERNATE_CMD, "resume"]].map((c) => JSON.stringify(c));
/** An exec into an instance container: exactly `vixi-hibernate prepare|resume` as root; resume carries only the new token. */
export function checkHibernateExec(body: J) {
  onlyKeys(body, ["AttachStdout", "AttachStderr", "Tty", "User", "Cmd", "Env"], "exec");
  if (!HIBERNATE_EXECS.includes(JSON.stringify(body.Cmd))) throw new Denied("only vixi-hibernate prepare|resume may be executed");
  if (body.User !== "root") throw new Denied("exec runs as root");
  if (body.Tty) throw new Denied("no tty");
  const env: unknown[] = body.Env ?? [];
  if (body.Cmd[1] === "resume") {
    if (!(Array.isArray(env) && env.length === 1 && typeof env[0] === "string" && /^HERMES_INSTANCE_TOKEN=[A-Za-z0-9_-]{16,256}$/.test(env[0]))) throw new Denied("resume takes exactly HERMES_INSTANCE_TOKEN");
  } else if (!empty(env)) throw new Denied("prepare takes no env");
}

/** A worker job spec is exactly one of DockerDriver's three jobs. Returns the spec to send (job image pinned, env label added). */
export function checkJobSpec(spec: J, o: ProxyOptions): { spec: J; volume: string | null } {
  onlyKeys(spec, ["Name", "Labels", "Mode", "TaskTemplate"], "job");
  if (typeof spec.Name !== "string" || !JOB_SVC.test(spec.Name)) throw new Denied(`job name ${JSON.stringify(spec.Name)} is not allowed`);
  onlyKeys(spec.Mode, ["GlobalJob"], "job.Mode");
  if (!spec.Mode?.GlobalJob) throw new Denied("jobs must be GlobalJob");
  const tt = spec.TaskTemplate;
  onlyKeys(tt, ["ContainerSpec", "RestartPolicy", "Placement"], "job.TaskTemplate");
  // node.role==worker: control builds before the one-box move (docs/runbooks/onebox-migration.md), still accepted.
  const jc = JSON.stringify(tt?.Placement);
  if (jc !== JSON.stringify({ Constraints: [o.constraint] }) && jc !== JSON.stringify({ Constraints: ["node.role==worker"] })) throw new Denied("jobs run on workers only");
  if (tt?.RestartPolicy?.Condition !== "none") throw new Denied("jobs must not restart");
  const cs = tt.ContainerSpec;
  onlyKeys(cs, ["Image", "Command", "Env", "Mounts"], "job.ContainerSpec");
  if (cs.Image !== JOB_IMAGE && cs.Image !== o.jobImage) throw new Denied(`job image ${JSON.stringify(cs.Image)} is not allowed`);
  if (!Array.isArray(cs.Command) || cs.Command.length !== 3 || cs.Command[0] !== "sh" || cs.Command[1] !== "-c") throw new Denied("job command is not allowed");
  const script = cs.Command[2], env: unknown[] = cs.Env ?? [], mounts = JSON.stringify(cs.Mounts ?? []);
  const labels: J = spec.Labels ?? {};
  let volume: string | null = null;
  if (script === RM_SCRIPT || script === WIPE_SCRIPT) {
    const vol = env.length === 1 && typeof env[0] === "string" && env[0].startsWith("VOL=") ? env[0].slice(4) : "";
    if (!USER_VOL.test(vol)) throw new Denied("purge jobs take exactly VOL=hermes-user-<id>");
    if (spec.Name.replace(/-w?\d+$/, "") !== `purge-${vol}`) throw new Denied("job name does not match its volume");
    const want = script === RM_SCRIPT
      ? [{ Type: "bind", Source: "/var/run/docker.sock", Target: "/var/run/docker.sock" }]
      : [{ Type: "volume", Source: vol, Target: "/vol", VolumeOptions: { NoCopy: true } }];
    if (mounts !== JSON.stringify(want)) throw new Denied("purge job mounts are not allowed");
    if (JSON.stringify(labels) !== JSON.stringify({ "hermes.purge": vol })) throw new Denied("purge job labels are not allowed");
    volume = vol;
  } else if (script === LIST_SCRIPT) {
    if (!spec.Name.startsWith("hermes-volumes-") || !empty(env)) throw new Denied("volume-list job is not allowed");
    if (mounts !== JSON.stringify([{ Type: "bind", Source: "/var/lib/docker/volumes", Target: "/vols", ReadOnly: true }])) throw new Denied("volume-list job mounts are not allowed");
    if (JSON.stringify(labels) !== JSON.stringify({ "hermes.managed": "volume-list" })) throw new Denied("volume-list job labels are not allowed");
  } else if (script === USAGE_SCRIPT) {
    const vols = env.length === 1 && typeof env[0] === "string" && env[0].startsWith("VOLS=") ? env[0].slice(5) : null;
    if (!spec.Name.startsWith("hermes-du-") || vols === null || (vols !== "" && !vols.split(" ").every((v) => USER_VOL.test(v)))) throw new Denied("volume-usage job is not allowed");
    if (mounts !== JSON.stringify([{ Type: "bind", Source: "/var/lib/docker/volumes", Target: "/vols", ReadOnly: true }])) throw new Denied("volume-usage job mounts are not allowed");
    if (JSON.stringify(labels) !== JSON.stringify({ "hermes.managed": "volume-usage" })) throw new Denied("volume-usage job labels are not allowed");
  } else throw new Denied("job script is not one of control's jobs");
  return { spec: { ...spec, Labels: { ...labels, "hermes.env": o.envId }, TaskTemplate: { ...tt, ContainerSpec: { ...cs, Image: o.jobImage } } }, volume };
}

const TASK_STATES_KEEP = (t: J) => ({
  ID: t.ID, ServiceID: t.ServiceID, Slot: t.Slot, NodeID: t.NodeID, DesiredState: t.DesiredState, CreatedAt: t.CreatedAt, UpdatedAt: t.UpdatedAt,
  Status: { State: t.Status?.State, Err: t.Status?.Err, Message: t.Status?.Message },
  Spec: {
    ContainerSpec: { Labels: t.Spec?.ContainerSpec?.Labels?.["hermes.instance"] ? { "hermes.instance": t.Spec.ContainerSpec.Labels["hermes.instance"] } : {} },
    Resources: { Limits: { MemoryBytes: t.Spec?.Resources?.Limits?.MemoryBytes }, Reservations: { MemoryBytes: t.Spec?.Resources?.Reservations?.MemoryBytes } },
  },
});
const NODE_KEEP = (n: J) => ({
  ID: n.ID, Spec: { Role: n.Spec?.Role, Availability: n.Spec?.Availability, Labels: n.Spec?.Labels }, Status: { State: n.Status?.State },
  Description: { Hostname: n.Description?.Hostname, Resources: { MemoryBytes: n.Description?.Resources?.MemoryBytes, NanoCPUs: n.Description?.Resources?.NanoCPUs } },
});

interface Upstream { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }

export function createDockerProxy(o: ProxyOptions) {
  const upstream = (method: string, path: string, body?: Buffer, headers: Record<string, string> = {}, timeoutMs = 60_000): Promise<Upstream> =>
    new Promise((resolve, reject) => {
      const r = httpRequest({ socketPath: o.socketPath, method, path, headers: { ...headers, ...(body ? { "content-length": String(body.length) } : {}) }, timeout: timeoutMs }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 502, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on("error", reject);
      });
      r.on("timeout", () => r.destroy(new Error("upstream timeout")));
      r.on("error", reject);
      r.end(body);
    });
  if (o.firewall && o.constraint) throw new Error("the sandbox firewall is for hosts without swarm");
  const firewall = o.firewall ? new SandboxFirewall(o.firewall, o.envId, upstream) : null;
  const inspect = async (idOrName: string): Promise<J | null> => {
    const r = await upstream("GET", `/services/${encodeURIComponent(idOrName)}`);
    if (r.status === 404) return null;
    // No swarm on this host at all (not a lost quorum, where the service may well exist): the driver reads it as "no service".
    if (r.status === 503 && NO_SWARM.test(r.body.toString("utf8"))) throw new Denied("no swarm here (docker swarm init)", 503);
    if (r.status >= 400) throw new Denied(`inspect failed (${r.status})`, 502);
    return JSON.parse(r.body.toString("utf8")) as J;
  };
  /** A service this environment may act on: a user service or a worker job, labelled with this environment. */
  const owned = async (idOrName: string): Promise<J | null> => {
    const s = await inspect(idOrName);
    if (!s) return null;
    const name = s.Spec?.Name ?? "";
    if (!(USER_SVC.test(name) || JOB_SVC.test(name)) || s.Spec?.Labels?.["hermes.env"] !== o.envId) throw new Denied(`service ${JSON.stringify(idOrName)} belongs to another environment or is not a user service`);
    return s;
  };
  /** A container this environment may act on: an instance container or its holder, labelled with this environment. */
  const ownedContainer = async (idOrName: string): Promise<{ c: J; user: boolean } | null> => {
    const r = await upstream("GET", `/containers/${encodeURIComponent(idOrName)}/json`);
    if (r.status === 404) return null;
    if (r.status >= 400) throw new Denied(`inspect failed (${r.status})`, 502);
    const c = JSON.parse(r.body.toString("utf8")) as J;
    const name = String(c.Name ?? "").replace(/^\//, "");
    if (!(USER_CTR.test(name) || HOLDER_CTR.test(name)) || c.Config?.Labels?.["hermes.env"] !== o.envId) throw new Denied(`container ${JSON.stringify(idOrName)} belongs to another environment or is not an instance container`);
    return { c, user: USER_CTR.test(name) };
  };
  /**
   * Container and service names are separate namespaces, and dockerd reuses an existing named volume: before an instance
   * (service or container) `hermes-u-<id>` is created, its data volume and the other kind of `hermes-u-<id>` must not belong
   * to another environment. Fails closed when dockerd cannot say.
   */
  const dataVolumeFree = async (name: string) => {
    const id = name.slice("hermes-u-".length);
    const body = (r: Upstream) => { try { return JSON.parse(r.body.toString("utf8")) as J; } catch { return null; } };
    const [vol, svc, ctr] = await Promise.all([
      upstream("GET", `/volumes/hermes-user-${id}`), upstream("GET", `/services/hermes-u-${id}`), upstream("GET", `/containers/hermes-u-${id}/json`),
    ]);
    for (const r of [vol, svc, ctr]) if (r.status !== 200 && r.status !== 404 && r.status !== 503) throw new Denied(`ownership check failed (${r.status})`, 502);
    const v = vol.status === 200 ? body(vol) : null, sv = svc.status === 200 ? body(svc) : null, c = ctr.status === 200 ? body(ctr) : null;
    const env = (l: J | undefined) => l?.["hermes.env"];
    if (v && env(v.Labels) !== undefined && env(v.Labels) !== o.envId) throw new Denied("that data volume belongs to another environment");
    if (sv && sv.Spec && env(sv.Spec.Labels) !== o.envId) throw new Denied("a service of another environment uses that data volume");
    if (c && typeof c.Name === "string" && env(c.Config?.Labels) !== o.envId) throw new Denied("a container of another environment uses that data volume");
  };
  /** Exec instances this proxy created (vixi-hibernate only), so only those can be started or read. */
  const execs = new Map<string, number>();
  const EXEC_TTL_MS = 10 * 60_000;
  const tokenOk = (req: IncomingMessage) => {
    if (!o.token) return true;
    const got = Buffer.from(String(req.headers.authorization ?? "")), want = Buffer.from(`Bearer ${o.token}`);
    return got.length === want.length && timingSafeEqual(got, want);
  };
  const notFound = { status: 404, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ message: "no such service" })) };

  async function handle(req: IncomingMessage, body: Buffer): Promise<Upstream> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://proxy");
    const prefix = /^\/v1\.\d{2}(?=\/)/.exec(url.pathname)?.[0] ?? "";
    const path = url.pathname.slice(prefix.length);
    const q = url.searchParams;
    const fwd = (m: string, p: string, b?: Buffer, timeoutMs?: number) => {
      const h: Record<string, string> = {};
      if (b) h["content-type"] = "application/json";
      const ra = req.headers["x-registry-auth"];
      if (typeof ra === "string" && m === "POST") h["x-registry-auth"] = ra;
      return upstream(m, prefix + p, b, h, timeoutMs);
    };
    const json = (b: Buffer): J => { try { return JSON.parse(b.toString("utf8")); } catch { throw new Denied("body is not JSON", 400); } };
    const rewrite = (r: Upstream, f: (x: any) => unknown): Upstream => r.status >= 400 ? r : { ...r, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify(f(JSON.parse(r.body.toString("utf8"))))) };
    let m: RegExpExecArray | null;

    // Ours, not Docker's: takes no input (vixi-ctl.sh doctor).
    if (firewall && method === "GET" && path === "/vixi/firewall-check") {
      return { status: 200, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify(await firewall.check())) };
    }
    if (method === "GET" && (path === "/_ping" || path === "/version")) return fwd("GET", path);
    if (method === "GET" && path === "/nodes") return rewrite(await fwd("GET", "/nodes"), (ns: J[]) => ns.map(NODE_KEEP));
    if (method === "GET" && (m = /^\/nodes\/([A-Za-z0-9]{1,64})$/.exec(path))) return rewrite(await fwd("GET", `/nodes/${m[1]}`), NODE_KEEP);
    if (method === "GET" && path === "/tasks") {
      const filters = json(Buffer.from(q.get("filters") ?? "{}"));
      onlyKeys(filters, ["desired-state", "service"], "filters");
      if (filters.service !== undefined) {
        if (!Array.isArray(filters.service) || filters.service.length !== 1) throw new Denied("filter on one service");
        if (!(await owned(String(filters.service[0])))) return rewrite({ ...notFound, status: 200, body: Buffer.from("[]") }, (x) => x);
      }
      return rewrite(await fwd("GET", `/tasks?filters=${encodeURIComponent(JSON.stringify(filters))}`), (ts: J[]) => ts.map(TASK_STATES_KEEP));
    }
    if (method === "GET" && path === "/services") {
      const filters = json(Buffer.from(q.get("filters") ?? "{}"));
      onlyKeys(filters, ["label"], "filters");
      if (!Array.isArray(filters.label) || !filters.label.includes(`hermes.env=${o.envId}`)) throw new Denied("service listings must filter on this environment's hermes.env label");
      return rewrite(await fwd("GET", `/services?filters=${encodeURIComponent(JSON.stringify(filters))}`), (ss: J[]) => ss.filter((s) => s.Spec?.Labels?.["hermes.env"] === o.envId && (USER_SVC.test(s.Spec?.Name ?? "") || JOB_SVC.test(s.Spec?.Name ?? ""))));
    }
    if (method === "POST" && path === "/services/create") {
      if (!o.constraint) throw new Denied("this proxy serves a host without swarm");
      const spec = json(body);
      if (spec.Mode?.GlobalJob !== undefined) {
        const { spec: send, volume } = checkJobSpec(spec, o);
        if (volume) {
          // The volume of a service owned by another environment (or by nobody known) is never purged from here.
          const svc = await inspect(volume.replace(/^hermes-user-/, "hermes-u-"));
          if (svc && svc.Spec?.Labels?.["hermes.env"] !== o.envId) throw new Denied("that volume belongs to a service of another environment");
          // ... nor the volume of another environment's plain instance container.
          const ctr = await upstream("GET", `/containers/${volume.replace(/^hermes-user-/, "hermes-u-")}/json`);
          const ci = ctr.status === 200 ? JSON.parse(ctr.body.toString("utf8")) as J : null;
          if (ci && typeof ci.Name === "string" && ci.Config?.Labels?.["hermes.env"] !== o.envId) throw new Denied("that volume belongs to a container of another environment");
        }
        return fwd("POST", "/services/create", Buffer.from(JSON.stringify(send)));
      }
      checkUserSpec(spec, o);
      await dataVolumeFree(spec.Name);
      return fwd("POST", "/services/create", body);
    }
    if (method === "POST" && (m = /^\/services\/([A-Za-z0-9_.-]{1,128})\/update$/.exec(path))) {
      for (const k of q.keys()) if (k !== "version") throw new Denied(`update parameter ${k} is not allowed`);
      const cur = await owned(m[1]!);
      if (!cur) return notFound;
      if (!USER_SVC.test(cur.Spec.Name)) throw new Denied("only user services are updated");
      const spec = json(body);
      if (spec.Name !== cur.Spec.Name) throw new Denied("a service cannot be renamed");
      checkUserSpec(spec, o);
      return fwd("POST", `/services/${encodeURIComponent(m[1]!)}/update?version=${encodeURIComponent(q.get("version") ?? "")}`, body);
    }
    if ((m = /^\/services\/([A-Za-z0-9_.-]{1,128})(\/logs)?$/.exec(path)) && (method === "GET" || (method === "DELETE" && !m[2]))) {
      const cur = await owned(m[1]!);
      if (!cur) return notFound;
      if (method === "DELETE") return fwd("DELETE", `/services/${encodeURIComponent(m[1]!)}`);
      if (!m[2]) return fwd("GET", `/services/${encodeURIComponent(m[1]!)}`);
      const keep = new URLSearchParams();
      for (const k of ["stdout", "stderr", "timestamps", "tail"]) if (q.has(k)) keep.set(k, q.get(k)!);
      return fwd("GET", `/services/${encodeURIComponent(m[1]!)}/logs?${keep}`);
    }

    // ---- plain instance containers (ContainerDriver) ----
    if (method === "DELETE" && !o.constraint && (m = /^\/volumes\/([a-z0-9-]{1,128})$/.exec(path)) && USER_VOL.test(m[1]!)) {
      if ([...q.keys()].length) throw new Denied("volume delete takes no parameters");
      const r = await upstream("GET", `/volumes/${m[1]}`);
      if (r.status === 404) return { ...notFound, body: Buffer.from(JSON.stringify({ message: "no such volume" })) };
      if (r.status >= 400) throw new Denied(`inspect failed (${r.status})`, 502);
      // The label must be there and ours: unlike for a create, an unlabelled volume is nobody's to delete.
      if ((json(r.body) as J).Labels?.["hermes.env"] !== o.envId) throw new Denied("that volume is not this environment's");
      await dataVolumeFree(m[1]!.replace(/^hermes-user-/, "hermes-u-"));
      return fwd("DELETE", `/volumes/${m[1]}`);
    }
    if (method === "GET" && path === "/info") {
      return rewrite(await fwd("GET", "/info"), (i: J) => ({ Name: i.Name, MemTotal: i.MemTotal, NCPU: i.NCPU, ServerVersion: i.ServerVersion, ExperimentalBuild: i.ExperimentalBuild, DefaultRuntime: i.DefaultRuntime, Runtimes: Object.keys(i.Runtimes ?? {}) }));
    }
    if (method === "GET" && path === "/containers/json") {
      for (const k of q.keys()) if (!["all", "filters"].includes(k)) throw new Denied(`listing parameter ${k} is not allowed`);
      const filters = json(Buffer.from(q.get("filters") ?? "{}"));
      onlyKeys(filters, ["label", "status"], "filters");
      const labels: unknown = filters.label;
      if (!Array.isArray(labels)) throw new Denied("container listings must filter on labels");
      const all = q.get("all") ? `all=${encodeURIComponent(q.get("all")!)}&` : "";
      const r = await fwd("GET", `/containers/json?${all}filters=${encodeURIComponent(JSON.stringify(filters))}`);
      if (labels.includes(`hermes.env=${o.envId}`)) {
        return rewrite(r, (cs: J[]) => cs.filter((c) => c.Labels?.["hermes.env"] === o.envId && (c.Names ?? []).some((n: string) => USER_CTR.test(n.replace(/^\//, "")) || HOLDER_CTR.test(n.replace(/^\//, ""))))
          .map((c) => ({ Id: c.Id, Names: c.Names, State: c.State, Status: c.Status, Created: c.Created, Labels: c.Labels, Mounts: (c.Mounts ?? []).map((x: J) => ({ Name: x.Name, Destination: x.Destination })) })));
      }
      // Capacity across environments: which instances hold memory, nothing else.
      if (JSON.stringify(labels) === JSON.stringify(["hermes.instance"])) {
        const keep = ["hermes.instance", "hermes.env", "hermes.role", "hermes.reserve"];
        return rewrite(r, (cs: J[]) => cs.map((c) => ({ Id: c.Id, State: c.State, Labels: {
          ...Object.fromEntries(keep.filter((k) => c.Labels?.[k] !== undefined).map((k) => [k, c.Labels[k]])),
          ...(c.Labels?.["com.docker.swarm.task.id"] ? { "com.docker.swarm.task.id": "1" } : {}),
        } })));
      }
      throw new Denied("container listings must filter on this environment's hermes.env label (or on hermes.instance alone)");
    }
    if (method === "GET" && (m = /^\/images\/(.+)\/json$/.exec(path))) {
      const ref = m[1] === JOB_IMAGE ? o.jobImage : m[1]!;
      if (!o.imageRe.test(ref) && ref !== o.jobImage) throw new Denied(`image ${JSON.stringify(ref)} is not allowed`);
      return rewrite(await fwd("GET", `/images/${ref}/json`), (i: J) => ({ Id: i.Id, RepoTags: i.RepoTags, RepoDigests: i.RepoDigests }));
    }
    if (method === "POST" && path === "/images/create") {
      for (const k of q.keys()) if (!["fromImage", "tag"].includes(k)) throw new Denied(`pull parameter ${k} is not allowed`);
      const from = q.get("fromImage") ?? "", tag = q.get("tag") || "latest";
      let ref = tag.startsWith("sha256:") ? `${from}@${tag}` : `${from}:${tag}`;
      if (ref === JOB_IMAGE) ref = o.jobImage;
      if (!o.imageRe.test(ref) && ref !== o.jobImage) throw new Denied(`pull of ${JSON.stringify(ref)} is not allowed`);
      const pp = pullParams(ref);
      return fwd("POST", `/images/create?fromImage=${encodeURIComponent(pp.fromImage)}&tag=${encodeURIComponent(pp.tag)}`, undefined, 15 * 60_000);
    }
    if (method === "POST" && path === "/containers/create") {
      for (const k of q.keys()) if (k !== "name") throw new Denied(`create parameter ${k} is not allowed`);
      const name = q.get("name") ?? "";
      const spec = json(body);
      if (USER_CTR.test(name)) { checkUserContainer(spec, name, o); await dataVolumeFree(name); return fwd("POST", `/containers/create?name=${name}`, body); }
      if (HOLDER_CTR.test(name)) {
        const send = checkHolderContainer(spec, name, o);
        // The holder of another environment's instance (its volume, service or container) is never made from here: a
        // squatted `hermes-n-<id>` (403 to its owner's proxy) would fail every wake of that person.
        await dataVolumeFree(name.replace(/^hermes-n-/, "hermes-u-"));
        return fwd("POST", `/containers/create?name=${name}`, Buffer.from(JSON.stringify(send)));
      }
      throw new Denied(`container name ${JSON.stringify(name)} is not allowed`);
    }
    if ((m = /^\/exec\/([0-9a-f]{64})\/(start|json)$/.exec(path))) {
      const id = m[1]!;
      const exp = execs.get(id);
      if (!exp || exp < Date.now()) { execs.delete(id); throw new Denied("unknown exec"); }
      if (method === "POST" && m[2] === "start") {
        const b = json(body);
        onlyKeys(b, ["Detach", "Tty"], "exec start");
        if (b.Tty) throw new Denied("no tty");
        return fwd("POST", `/exec/${id}/start`, Buffer.from(JSON.stringify({ Detach: !!b.Detach, Tty: false })), 180_000);
      }
      if (method === "GET" && m[2] === "json") return rewrite(await fwd("GET", `/exec/${id}/json`), (x: J) => ({ ExitCode: x.ExitCode, Running: x.Running }));
    }
    if ((m = /^\/containers\/([A-Za-z0-9_.-]{1,128})(\/[a-z]+)?(?:\/([A-Za-z0-9_.-]{1,64}))?$/.exec(path))) {
      const [, id, sub = "", ck] = m;
      const cur = await ownedContainer(id!);
      if (!cur) return { ...notFound, body: Buffer.from(JSON.stringify({ message: "no such container" })) };
      const p = `/containers/${encodeURIComponent(id!)}`;
      const only = (keys: string[]) => { for (const k of q.keys()) if (!keys.includes(k)) throw new Denied(`parameter ${k} is not allowed`); };
      const userOnly = () => { if (!cur.user) throw new Denied("only instance containers"); };
      if (method === "GET" && sub === "/json" && !ck) return fwd("GET", `${p}/json`);
      if (method === "DELETE" && !sub) {
        only(["force"]);
        const del = () => fwd("DELETE", `${p}?force=${q.get("force") === "1" || q.get("force") === "true" ? "1" : "0"}`);
        return firewall && !cur.user ? firewall.exclusive(String(cur.c.Name).slice(-12), del) : del();
      }
      if (method === "POST" && sub === "/start" && !ck) {
        only(["checkpoint"]);
        const cp = q.get("checkpoint");
        if (cp !== null) { userOnly(); if (!CKPT_RE.test(cp)) throw new Denied("checkpoint name is not allowed"); }
        const start = () => fwd("POST", `${p}/start${cp ? `?checkpoint=${cp}` : ""}`, undefined, 150_000);
        if (!firewall) return start();
        const sid = String(cur.c.Name).slice(-12);
        if (!cur.user) return firewall.exclusive(sid, start);
        return firewall.exclusive(sid, async () => {
          // Docker resolved the holder's name to an id when the sandbox was created: the rules go where it will start.
          const now = await ownedContainer(id!);
          if (!now) return { ...notFound, body: Buffer.from(JSON.stringify({ message: "no such container" })) };
          // Already running (two starts at once): nothing starts, and its namespace is in use. Docker answers 304.
          if (now.c.State?.Running) return start();
          const ref = /^container:([0-9a-f]{64})$/.exec(now.c.HostConfig?.NetworkMode ?? "")?.[1];
          const holder = ref ? await ownedContainer(ref) : null;
          if (!holder || holder.user || holder.c.Name !== `/hermes-n-${sid}`) throw new Denied("the sandbox is not on its own network holder");
          if (now.c.HostConfig?.RestartPolicy?.Name !== "no") throw new Denied("RestartPolicy must be no with the sandbox firewall");
          try { await firewall.protect(holder.c.Id, now.c.HostConfig?.Runtime); } catch (err) {
            throw new Denied(`sandbox firewall: ${err instanceof FirewallError ? err.message : String(err)}; the sandbox was not started`, 503);
          }
          return start();
        });
      }
      if (method === "POST" && (sub === "/stop" || sub === "/restart") && !ck) {
        only(["t"]);
        if (sub === "/restart" && cur.user) throw new Denied("only holders are restarted");
        const t = Number(q.get("t") ?? (cur.user ? 75 : 0));
        if (!Number.isInteger(t) || t < 0 || t > 75) throw new Denied("t must be 0-75");
        const run = () => fwd("POST", `${p}${sub}?t=${t}`, undefined, (t + 45) * 1000);
        return firewall && !cur.user ? firewall.exclusive(String(cur.c.Name).slice(-12), run) : run();
      }
      if (method === "GET" && sub === "/logs" && !ck) {
        const keep = new URLSearchParams();
        for (const k of ["stdout", "stderr", "timestamps", "tail"]) if (q.has(k)) keep.set(k, q.get(k)!);
        return fwd("GET", `${p}/logs?${keep}`);
      }
      if (method === "GET" && sub === "/stats" && !ck) {
        userOnly();
        return rewrite(await fwd("GET", `${p}/stats?stream=false&one-shot=true`), (x: J) => ({ memory_stats: { usage: x.memory_stats?.usage } }));
      }
      if (sub === "/checkpoints") {
        userOnly();
        if (method === "GET" && !ck) return fwd("GET", `${p}/checkpoints`);
        if (method === "DELETE" && ck) { if (!CKPT_RE.test(ck)) throw new Denied("checkpoint name is not allowed"); return fwd("DELETE", `${p}/checkpoints/${ck}`); }
        if (method === "POST" && !ck) {
          const b = json(body);
          onlyKeys(b, ["CheckpointID", "Exit"], "checkpoint"); // never a CheckpointDir
          if (typeof b.CheckpointID !== "string" || !CKPT_RE.test(b.CheckpointID) || b.Exit !== true) throw new Denied("checkpoint must be a vx- name with Exit");
          return fwd("POST", `${p}/checkpoints`, body, 240_000);
        }
      }
      if (method === "POST" && sub === "/exec" && !ck) {
        userOnly();
        checkHibernateExec(json(body));
        const r = await fwd("POST", `${p}/exec`, body);
        if (r.status < 300) {
          const eid = String(JSON.parse(r.body.toString("utf8")).Id ?? "");
          for (const [k, v] of execs) if (v < Date.now()) execs.delete(k);
          if (/^[0-9a-f]{64}$/.test(eid)) execs.set(eid, Date.now() + EXEC_TTL_MS);
        }
        return r;
      }
    }
    throw new Denied(`${method} ${path} is not allowed`);
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const reply = (status: number, msg: string) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify({ message: msg })); };
    if (!tokenOk(req)) return reply(401, "unauthorized");
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => { size += c.length; if (size > 1_000_000) { reply(413, "body too large"); req.destroy(); } else chunks.push(c); });
    req.on("end", () => {
      if (res.writableEnded) return;
      handle(req, Buffer.concat(chunks)).then((r) => {
        const h: Record<string, string> = {};
        const ct = r.headers["content-type"];
        if (ct) h["content-type"] = String(ct);
        res.writeHead(r.status, h);
        res.end(r.body);
      }, (err: unknown) => {
        const status = err instanceof Denied ? err.status : 502;
        const msg = err instanceof Error ? err.message : String(err);
        console.log(JSON.stringify({ level: status === 403 ? "warn" : "error", msg: "docker-proxy refused", method: req.method, path: (req.url ?? "").split("?")[0], status, reason: msg }));
        reply(status, `docker-proxy: ${msg}`);
      });
    });
  });
  server.on("close", () => firewall?.close());
  return server;
}
