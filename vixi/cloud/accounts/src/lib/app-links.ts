import { agentUrl, isValidSlug, parseAgentsOrigin } from "./agent-url";

/**
 * Universal Links and App Links on the accounts host (CONTRACT.md, Deep links). The phone opens
 * `/open/*` in the app when it is installed; these helpers serve the association files and, for a
 * browser without the app, work out where `/open/...` should go instead.
 */

export const APP_ID_SUFFIX = "dev.tavix.vixi";
export const ANDROID_PACKAGE = "dev.tavix.vixi";

/** `apple-app-site-association`, or null when APPLE_TEAM_ID is not (validly) set. */
export function appleAppSiteAssociation(teamId: string | undefined): Record<string, unknown> | null {
  const team = teamId?.trim();
  if (!team || !/^[A-Z0-9]{10}$/.test(team)) return null;
  const appID = `${team}.${APP_ID_SUFFIX}`;
  return {
    applinks: {
      details: [{ appIDs: [appID], components: [{ "/": "/open/*", comment: "Open a page in Vixi" }] }],
    },
  };
}

/** `assetlinks.json`, or null when ANDROID_CERT_SHA256 is not (validly) set. Comma-separated for key rotation. */
export function assetLinks(fingerprints: string | undefined): unknown[] | null {
  const list = (fingerprints ?? "")
    .split(",")
    .map((f) => f.trim().toUpperCase())
    .filter(Boolean);
  if (list.length === 0 || !list.every((f) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f))) return null;
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: list },
    },
  ];
}

/**
 * `/open/<path>` in a browser: the same path on the user's agent. Null when the path could escape
 * the agent's origin (it never can through URL resolution with a leading slash, but backslashes,
 * encoded slashes at the start and control characters are refused outright).
 */
export function agentPathUrl(agentOrigin: string, path: string, search: string): string | null {
  if (path.includes("\\") || [...path].some((c) => c.charCodeAt(0) < 0x20) || /^\/(?:\/|%2f|%5c)/i.test(path)) return null;
  const target = new URL(path + search, agentOrigin);
  return target.origin === new URL(agentOrigin).origin ? target.toString() : null;
}

/**
 * `/open?url=<agent url>`: followed only for an agent URL on this deployment's agents host (any
 * slug: every agent signs its own owner in, so this cannot be used to reach anything else).
 */
export function agentLinkUrl(url: string | null, agentsOrigin: string): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || /[\\\s]/.test(url)) return null;
  const origin = parseAgentsOrigin(agentsOrigin);
  const suffix = `.${origin.hostname}`;
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== origin.protocol || parsed.port !== origin.port || !host.endsWith(suffix)) return null;
  const slug = host.slice(0, -suffix.length);
  if (!isValidSlug(slug) || new URL(agentUrl(slug, origin)).origin !== parsed.origin) return null;
  return parsed.toString();
}
