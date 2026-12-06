import { describe, expect, it } from "vitest";
import { parseAgentsOrigin } from "@/lib/agent-url";
import { effectivePlan } from "@/lib/plans";
import { buildContainerSpec, LABEL, parseExtraHosts, type SpecInput, type SpecSettings } from "@/provisioner/spec";

const settings: SpecSettings = {
  image: "vixi/agent:test",
  network: "vixi-agents",
  memoryMb: 1024,
  cpus: 1,
  pidsLimit: 512,
  port: 9120,
  entrypoint: "websecure",
  certResolver: "cloudflare",
  sablierUrl: "http://sablier:10000",
  sessionDuration: "30m",
  baseUrl: "https://app.tavix.dev",
  agentsOrigin: parseAgentsOrigin("https://agents.tavix.dev"),
  litellmUrl: "http://litellm:4000",
  trustedProxyCidr: "172.30.0.0/24",
  extraHosts: [],
};

const input: SpecInput = {
  instanceId: "inst-1",
  userId: "user-1",
  slug: "abc123xyz0",
  containerName: "vixi-agent-abc123xyz0",
  volumeName: "vixi-agent-abc123xyz0-data",
  plan: effectivePlan("plus", {}),
  keepAwake: false,
  modelKey: "sk-user-key",
  instanceToken: "vxi_token",
};

describe("container spec", () => {
  const spec = buildContainerSpec(input, settings);

  it("carries identity and model env, never the master key", () => {
    expect(spec.env).toMatchObject({
      VIXI_OIDC_ISSUER: "https://app.tavix.dev/api/auth",
      VIXI_OIDC_CLIENT_ID: "vixi-agent",
      VIXI_OWNER_SUB: "user-1",
      VIXI_PUBLIC_URL: "https://abc123xyz0.agents.tavix.dev",
      VIXI_API_URL: "https://app.tavix.dev",
      VIXI_INSTANCE_TOKEN: "vxi_token",
      VIXI_MODEL_BASE_URL: "http://litellm:4000/v1",
      VIXI_MODEL_API_KEY: "sk-user-key",
      VIXI_DEFAULT_MODEL: "claude-sonnet-5-5",
      VIXI_MODELS: "claude-sonnet-5-5,claude-haiku-5-5",
    });
    expect(JSON.stringify(spec)).not.toContain("master");
  });

  it("routes through traefik with sablier scale-to-zero and wildcard tls", () => {
    const r = "traefik.http.routers.vixi-abc123xyz0";
    expect(spec.labels[`${r}.rule`]).toBe("Host(`abc123xyz0.agents.tavix.dev`)");
    expect(spec.labels[`${r}.tls.certresolver`]).toBe("cloudflare");
    expect(spec.labels[`${r}.tls.domains[0].sans`]).toBe("*.agents.tavix.dev");
    expect(spec.labels["traefik.docker.allownonrunning"]).toBe("true");
    expect(spec.labels["sablier.enable"]).toBe("true");
    expect(spec.labels["sablier.group"]).toBe("abc123xyz0");
    expect(spec.labels[`${r}.middlewares`]).toBe("vixi-abc123xyz0-sablier");
    expect(spec.labels[LABEL.managed]).toBe("true");
  });

  it("limits resources, drops capabilities and publishes no ports", () => {
    expect(spec.hostConfig.memoryBytes).toBe(1024 * 1024 * 1024);
    expect(spec.hostConfig.nanoCpus).toBe(1e9);
    expect(spec.hostConfig.pidsLimit).toBe(512);
    expect(spec.hostConfig.capDrop).toContain("NET_RAW");
    expect(spec.hostConfig.securityOpt).toEqual(["no-new-privileges:true"]);
    expect(spec.hostConfig.restartPolicy).toBe("unless-stopped");
    expect(spec).not.toHaveProperty("ports");
    expect(spec.hostConfig.runtime).toBeUndefined();
    expect(buildContainerSpec(input, { ...settings, runtime: "runsc" }).hostConfig.runtime).toBe("runsc");
  });

  it("skips sablier when kept awake", () => {
    const awake = buildContainerSpec({ ...input, keepAwake: true }, settings);
    expect(awake.labels["sablier.enable"]).toBeUndefined();
    expect(awake.labels["traefik.http.routers.vixi-abc123xyz0.middlewares"]).toBeUndefined();
  });

  it("hashes deterministically and changes when config changes", () => {
    expect(buildContainerSpec(input, settings).configHash).toBe(spec.configHash);
    expect(buildContainerSpec({ ...input, modelKey: "sk-other" }, settings).configHash).not.toBe(spec.configHash);
    expect(buildContainerSpec({ ...input, plan: effectivePlan("pro", {}) }, settings).configHash).not.toBe(spec.configHash);
    expect(buildContainerSpec(input, { ...settings, image: "vixi/agent:next" }).configHash).not.toBe(spec.configHash);
  });

  it("mounts the dev CA when configured", () => {
    const dev = buildContainerSpec(input, { ...settings, caBundleHostPath: "/srv/ca.pem", certResolver: undefined });
    expect(dev.hostConfig.binds).toEqual(["/srv/ca.pem:/etc/vixi/ca.pem:ro"]);
    expect(dev.env.VIXI_EXTRA_CA_FILE).toBe("/etc/vixi/ca.pem");
    expect(dev.labels["traefik.http.routers.vixi-abc123xyz0.tls.certresolver"]).toBeUndefined();
  });

  it("asks the resolver for the agents' wildcard, or for each agent host alone", () => {
    const r = "traefik.http.routers.vixi-abc123xyz0.tls";
    expect(spec.labels[`${r}.domains[0].sans`]).toBe("*.agents.tavix.dev");
    const perHost = buildContainerSpec(input, { ...settings, certResolver: "le", certWildcard: false });
    expect(perHost.labels[`${r}.certresolver`]).toBe("le");
    expect(perHost.labels[`${r}.domains[0].main`]).toBeUndefined();
    expect(perHost.labels[`${r}.domains[0].sans`]).toBeUndefined();
    // The default keeps existing containers' hash: no recreation when the setting is added.
    expect(buildContainerSpec(input, { ...settings, certWildcard: true }).configHash).toBe(spec.configHash);
  });

  it("parses extra hosts", () => {
    expect(parseExtraHosts("app.localhost:172.30.0.2, x:host-gateway")).toEqual(["app.localhost:172.30.0.2", "x:host-gateway"]);
    expect(parseExtraHosts(undefined)).toEqual([]);
    expect(() => parseExtraHosts("nocolon")).toThrow("Bad extra host entry");
  });
});
