import { createHash } from "node:crypto";
import { agentHost, agentUrl, type AgentsOrigin } from "@/lib/agent-url";
import type { AgentPolicy } from "@/lib/org-policy";
import type { EffectivePlan } from "@/lib/plans";

/** Where an organization's team skills volume is mounted (read-only) in a member's agent. */
export const TEAM_MOUNT = "/opt/vixi/team";

/**
 * The container an instance should have, as plain data. Pure: given the same inputs it yields the
 * same spec and hash, so the provisioner can tell whether a running container is current
 * (`vixi.config-hash` label) and recreate it (keeping the volume) when it is not.
 */

export const LABEL = {
  managed: "vixi.managed",
  instanceId: "vixi.instance-id",
  userId: "vixi.user-id",
  slug: "vixi.slug",
  configHash: "vixi.config-hash",
  /** Hash of the organization policy the container was created with ("none" outside one). */
  policyHash: "vixi.policy-hash",
} as const;

export const AGENT_DATA_DIR = "/opt/data";
export const AGENT_CA_PATH = "/etc/vixi/ca.pem";

export interface SpecSettings {
  image: string;
  network: string;
  runtime?: string | undefined;
  memoryMb: number;
  cpus: number;
  pidsLimit: number;
  port: number;
  entrypoint: string;
  certResolver?: string | undefined;
  /**
   * With a resolver: ask it for the agents' wildcard (`*.<agents host>`, DNS challenge, the default)
   * or, when false, for each agent's own host (HTTP challenge, self-hosting without DNS API access).
   */
  certWildcard?: boolean | undefined;
  sablierUrl: string;
  sessionDuration: string;
  baseUrl: string;
  agentsOrigin: AgentsOrigin;
  litellmUrl: string;
  trustedProxyCidr: string;
  caBundleHostPath?: string | undefined;
  extraHosts: string[];
}

export interface SpecInput {
  instanceId: string;
  userId: string;
  slug: string;
  containerName: string;
  volumeName: string;
  plan: EffectivePlan;
  keepAwake: boolean;
  modelKey: string;
  instanceToken: string;
  /** The member's organization: its policy (pinned in the agent's managed scope) and team skills. */
  org?: { policy: AgentPolicy; skillsVolume: string } | undefined;
}

export interface ContainerSpec {
  name: string;
  image: string;
  cmd: string[];
  env: Record<string, string>;
  labels: Record<string, string>;
  volumeName: string;
  hostConfig: {
    memoryBytes: number;
    nanoCpus: number;
    pidsLimit: number;
    runtime?: string;
    restartPolicy: "unless-stopped";
    binds: string[];
    extraHosts: string[];
    capDrop: string[];
    securityOpt: string[];
  };
  network: string;
  healthcheck: { test: string[]; intervalNs: number; timeoutNs: number; retries: number; startPeriodNs: number };
  configHash: string;
}

const S = 1_000_000_000;

export function buildContainerSpec(input: SpecInput, s: SpecSettings): ContainerSpec {
  const host = agentHost(input.slug, s.agentsOrigin);
  const publicUrl = agentUrl(input.slug, s.agentsOrigin);
  const base = new URL(s.baseUrl).origin;
  const router = `vixi-${input.slug}`;
  const middleware = `${router}-sablier`;
  const sleeps = !input.keepAwake;

  const env: Record<string, string> = {
    // Identity: the owner-only sign-in provider (vixi/plugins/vixi_cloud).
    VIXI_OIDC_ISSUER: `${base}/api/auth`,
    VIXI_OIDC_CLIENT_ID: "vixi-agent",
    VIXI_OWNER_SUB: input.userId,
    VIXI_PUBLIC_URL: publicUrl,
    // The agent calls the Vixi API as itself.
    VIXI_API_URL: base,
    VIXI_INSTANCE_TOKEN: input.instanceToken,
    // Model access through LiteLLM with this user's virtual key; the master key never leaves the proxy.
    VIXI_MODEL_BASE_URL: `${s.litellmUrl.replace(/\/$/, "")}/v1`,
    VIXI_MODEL_API_KEY: input.modelKey,
    VIXI_DEFAULT_MODEL: input.plan.defaultModel,
    VIXI_MODELS: input.plan.models.join(","),
    VIXI_PLAN: input.plan.id,
    VIXI_WEBAPP_PORT: String(s.port),
    VIXI_TRUSTED_PROXY_CIDR: s.trustedProxyCidr,
  };
  const binds: string[] = [];
  let policyHash = "none";
  if (input.org) {
    const policy = JSON.stringify(input.org.policy);
    env.VIXI_ORG_POLICY = policy;
    policyHash = createHash("sha256").update(policy).digest("hex").slice(0, 16);
    binds.push(`${input.org.skillsVolume}:${TEAM_MOUNT}:ro`);
  }
  if (s.caBundleHostPath) {
    binds.push(`${s.caBundleHostPath}:${AGENT_CA_PATH}:ro`);
    // Python (httpx, requests) and Node trust the dev CA as well as the system roots.
    env.VIXI_EXTRA_CA_FILE = AGENT_CA_PATH;
    env.NODE_EXTRA_CA_CERTS = AGENT_CA_PATH;
  }

  const labels: Record<string, string> = {
    [LABEL.managed]: "true",
    [LABEL.instanceId]: input.instanceId,
    [LABEL.userId]: input.userId,
    [LABEL.slug]: input.slug,
    [LABEL.policyHash]: policyHash,
    "traefik.enable": "true",
    "traefik.docker.network": s.network,
    // Keep the route while the container is stopped, so a request can wake it.
    "traefik.docker.allownonrunning": "true",
    [`traefik.http.routers.${router}.rule`]: `Host(\`${host}\`)`,
    [`traefik.http.routers.${router}.entrypoints`]: s.entrypoint,
    [`traefik.http.routers.${router}.tls`]: "true",
    [`traefik.http.routers.${router}.service`]: router,
    [`traefik.http.services.${router}.loadbalancer.server.port`]: String(s.port),
  };
  if (s.certResolver) {
    labels[`traefik.http.routers.${router}.tls.certresolver`] = s.certResolver;
    if (s.certWildcard !== false) {
      labels[`traefik.http.routers.${router}.tls.domains[0].main`] = s.agentsOrigin.hostname;
      labels[`traefik.http.routers.${router}.tls.domains[0].sans`] = `*.${s.agentsOrigin.hostname}`;
    }
  }
  if (sleeps) {
    const m = `traefik.http.middlewares.${middleware}.plugin.sablier`;
    Object.assign(labels, {
      "sablier.enable": "true",
      "sablier.group": input.slug,
      [`traefik.http.routers.${router}.middlewares`]: middleware,
      [`${m}.group`]: input.slug,
      [`${m}.sablierUrl`]: s.sablierUrl,
      [`${m}.sessionDuration`]: s.sessionDuration,
      // Browser navigations get the branded waiting page; API calls and websockets wait instead.
      [`${m}.dynamic.displayName`]: "Your Vixi",
      [`${m}.dynamic.theme`]: "vixi",
      [`${m}.dynamic.showDetails`]: "false",
      [`${m}.dynamic.refreshFrequency`]: "2s",
      [`${m}.blocking.timeout`]: "90s",
    });
  }

  const spec: Omit<ContainerSpec, "configHash"> = {
    name: input.containerName,
    image: s.image,
    cmd: ["gateway", "run"],
    env,
    labels,
    volumeName: input.volumeName,
    hostConfig: {
      memoryBytes: s.memoryMb * 1024 * 1024,
      nanoCpus: Math.round(s.cpus * 1e9),
      pidsLimit: s.pidsLimit,
      ...(s.runtime ? { runtime: s.runtime } : {}),
      restartPolicy: "unless-stopped",
      binds,
      extraHosts: [...s.extraHosts].sort(),
      capDrop: ["NET_RAW", "MKNOD", "AUDIT_WRITE"],
      // s6 starts as root and drops to the hermes user; nothing may regain privileges after that.
      securityOpt: ["no-new-privileges:true"],
    },
    network: s.network,
    healthcheck: {
      test: ["CMD", "curl", "-fsS", "-o", "/dev/null", `http://127.0.0.1:${s.port}/api/health`],
      intervalNs: 10 * S,
      timeoutNs: 5 * S,
      retries: 3,
      startPeriodNs: 120 * S,
    },
  };
  return { ...spec, configHash: hashSpec(spec) };
}

/** Stable hash over everything that requires a new container when it changes. */
export function hashSpec(spec: Omit<ContainerSpec, "configHash">): string {
  const canonical = JSON.stringify(spec, (_k, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
  return createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

/** Parse "host:ip,host:ip" into Docker ExtraHosts entries. */
export function parseExtraHosts(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const idx = entry.lastIndexOf(":");
      if (idx <= 0 || idx === entry.length - 1) throw new Error(`Bad extra host entry: ${entry}`);
      return entry;
    });
}
