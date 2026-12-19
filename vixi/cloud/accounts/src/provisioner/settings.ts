import { parseAgentsOrigin } from "@/lib/agent-url";
import type { ProvisionerEnv } from "@/lib/env";
import type { BackupSettings } from "./backup";
import { parseExtraHosts, type SpecSettings } from "./spec";

export function specSettingsFromEnv(env: ProvisionerEnv): SpecSettings {
  return {
    image: env.VIXI_AGENT_IMAGE,
    network: env.VIXI_AGENT_NETWORK,
    runtime: env.VIXI_AGENT_RUNTIME,
    memoryMb: env.VIXI_AGENT_MEMORY_MB,
    cpus: env.VIXI_AGENT_CPUS,
    pidsLimit: env.VIXI_AGENT_PIDS_LIMIT,
    port: env.VIXI_AGENT_PORT,
    entrypoint: env.VIXI_TRAEFIK_ENTRYPOINT,
    certResolver: env.VIXI_TRAEFIK_CERTRESOLVER,
    certWildcard: env.VIXI_TRAEFIK_CERT_WILDCARD,
    sablierUrl: env.VIXI_SABLIER_URL_FOR_TRAEFIK,
    sessionDuration: env.VIXI_AGENT_SESSION_DURATION,
    baseUrl: env.VIXI_BASE_URL,
    agentsOrigin: parseAgentsOrigin(env.VIXI_AGENTS_ORIGIN),
    litellmUrl: env.VIXI_AGENT_LITELLM_URL,
    trustedProxyCidr: env.VIXI_AGENT_TRUSTED_PROXY_CIDR,
    caBundleHostPath: env.VIXI_AGENT_CA_BUNDLE_HOST_PATH,
    extraHosts: parseExtraHosts(env.VIXI_AGENT_EXTRA_HOSTS),
  };
}

export function backupSettingsFromEnv(env: ProvisionerEnv): BackupSettings | null {
  if (!env.RESTIC_REPOSITORY || !env.RESTIC_PASSWORD) return null;
  return {
    image: env.RESTIC_IMAGE,
    repository: env.RESTIC_REPOSITORY,
    password: env.RESTIC_PASSWORD,
    awsAccessKeyId: env.AWS_ACCESS_KEY_ID,
    awsSecretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    keepDaily: env.VIXI_BACKUP_KEEP_DAILY,
    keepWeekly: env.VIXI_BACKUP_KEEP_WEEKLY,
  };
}
