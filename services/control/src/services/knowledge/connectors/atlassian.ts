// Atlassian Cloud helpers shared by the Confluence and Jira connectors (OAuth 2.0 3LO tokens from the `atlassian`
// connection). The site comes from config.cloudId, else the first accessible resource of the token. Account ids map to
// emails through the user APIs; when the site hides emails, config.memberEmails {accountId: email} fills the gaps.
// Group identities are the group name (the org's groups match by name or external id `atlassian:{name}`).
import { type ConnectorEnv, getJson } from "./types";

export const ATLASSIAN_API = "https://api.atlassian.com";
export type AtlassianProduct = "confluence" | "jira";

export interface AtlassianSite { cloudId: string; url: string | null }

/** Resolves the Atlassian site (cloud id) for this source; cached per env. */
export function siteResolver(env: ConnectorEnv) {
  let site: Promise<AtlassianSite> | null = null;
  return () => (site ??= (async () => {
    if (typeof env.config.cloudId === "string" && env.config.cloudId) return { cloudId: env.config.cloudId, url: null };
    const rs = await getJson<Array<{ id: string; url?: string; name?: string }>>(env, `${ATLASSIAN_API}/oauth/token/accessible-resources`);
    if (!rs[0]) throw new Error("The Atlassian connection can't reach any site");
    return { cloudId: rs[0].id, url: rs[0].url ?? null };
  })());
}

export async function atlassianSite(env: ConnectorEnv, _product: AtlassianProduct): Promise<AtlassianSite> {
  return siteResolver(env)();
}

export const confluenceV2 = (cloudId: string) => `${ATLASSIAN_API}/ex/confluence/${cloudId}/wiki/api/v2`;
export const confluenceV1 = (cloudId: string) => `${ATLASSIAN_API}/ex/confluence/${cloudId}/wiki/rest/api`;
export const jiraApi = (cloudId: string) => `${ATLASSIAN_API}/ex/jira/${cloudId}/rest/api/3`;

/** Group keys for a group name: the name and `atlassian:{name}` (both lowercased). */
export const groupKeys = (name: string) => [name.toLowerCase(), `atlassian:${name.toLowerCase()}`];

/** accountId → email (null when hidden and not in config.memberEmails). Cached; lookups are batched for Confluence. */
export function emailResolver(env: ConnectorEnv, product: AtlassianProduct, cloudId: () => Promise<string>) {
  const manual = (env.config.memberEmails && typeof env.config.memberEmails === "object" ? env.config.memberEmails : {}) as Record<string, unknown>;
  const cache = new Map<string, string | null>();
  const fromManual = (id: string) => (typeof manual[id] === "string" ? (manual[id] as string).toLowerCase() : null);
  return async (ids: string[]): Promise<Map<string, string | null>> => {
    const missing = [...new Set(ids)].filter((id) => !cache.has(id));
    if (missing.length) {
      const cid = await cloudId();
      if (product === "confluence") {
        for (let i = 0; i < missing.length; i += 100) {
          const batch = missing.slice(i, i + 100);
          const q = batch.map((id) => `accountId=${encodeURIComponent(id)}`).join("&");
          const r = await getJson<{ results?: Array<{ accountId: string; email?: string | null }> }>(env, `${confluenceV1(cid)}/user/bulk?${q}`).catch(() => ({ results: [] }));
          for (const id of batch) cache.set(id, r.results?.find((u) => u.accountId === id)?.email?.toLowerCase() || fromManual(id));
        }
      } else {
        for (const id of missing) {
          const u = await getJson<{ emailAddress?: string | null }>(env, `${jiraApi(cid)}/user?accountId=${encodeURIComponent(id)}`).catch(() => null);
          cache.set(id, u?.emailAddress?.toLowerCase() || fromManual(id));
        }
      }
    }
    return new Map(ids.map((id) => [id, cache.get(id) ?? null]));
  };
}

export const DEFAULT_ORG_WIDE_GROUPS = ["confluence-users", "jira-software-users", "users"];
export const orgWideGroups = (env: ConnectorEnv) => {
  const v = env.config.orgWideGroups;
  return (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : DEFAULT_ORG_WIDE_GROUPS).map((g) => g.toLowerCase());
};
