/**
 * Agent hosts: `<slug>.<agents host>`, e.g. `k3j9x2.agents.tavix.dev`. One place builds and parses
 * them so the provisioner (Traefik rule), the API (`/api/me/agent`) and the OIDC redirect check agree.
 */

export const AGENT_CALLBACK_PATH = "/auth/callback";
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug);
}

export interface AgentsOrigin {
  protocol: "https:" | "http:";
  /** Host the slug is prefixed to, e.g. "agents.tavix.dev". */
  hostname: string;
  /** Explicit port, or "" for the protocol default. */
  port: string;
}

export function parseAgentsOrigin(origin: string): AgentsOrigin {
  const url = new URL(origin);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`Bad agents origin: ${origin}`);
  if (url.pathname !== "/" || url.search || url.hash) throw new Error(`Agents origin must be bare: ${origin}`);
  return { protocol: url.protocol, hostname: url.hostname.toLowerCase(), port: url.port };
}

export function agentHost(slug: string, origin: AgentsOrigin): string {
  if (!isValidSlug(slug)) throw new Error(`Invalid slug: ${slug}`);
  return `${slug}.${origin.hostname}`;
}

export function agentUrl(slug: string, origin: AgentsOrigin): string {
  const port = origin.port ? `:${origin.port}` : "";
  return `${origin.protocol}//${agentHost(slug, origin)}${port}`;
}

export function agentCallbackUrl(slug: string, origin: AgentsOrigin): string {
  return `${agentUrl(slug, origin)}${AGENT_CALLBACK_PATH}`;
}

/** The redirect URI pattern registered on the `vixi-agent` client, e.g. https://*.agents.tavix.dev/auth/callback. */
export function agentRedirectPattern(origin: AgentsOrigin): string {
  const port = origin.port ? `:${origin.port}` : "";
  return `${origin.protocol}//*.${origin.hostname}${port}${AGENT_CALLBACK_PATH}`;
}

/**
 * The slug of an agent callback URL, or null when the URL is anything else. Exact match only: same
 * scheme and port, one label before the agents host, the exact callback path, and no query,
 * fragment or credentials.
 */
export function slugFromAgentCallback(uri: string, origin: AgentsOrigin): string | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (uri.includes("#") || url.username || url.password || url.search) return null;
  if (url.protocol !== origin.protocol || url.port !== origin.port) return null;
  if (url.pathname !== AGENT_CALLBACK_PATH) return null;
  const suffix = `.${origin.hostname}`;
  const host = url.hostname.toLowerCase();
  if (!host.endsWith(suffix)) return null;
  const slug = host.slice(0, -suffix.length);
  return isValidSlug(slug) ? slug : null;
}
