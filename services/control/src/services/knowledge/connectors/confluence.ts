// Confluence Cloud (v2 API through api.atlassian.com): pages of the chosen spaces, newest first, stopping at the cursor.
// Pages that are trashed, archived or deleted become deleted=true. externalId `page:{id}`.
// ACL: a page with read restrictions (its own or inherited from an ancestor) is visible to exactly the restricted users
// and groups (several restricted levels: only principals named at every level — fail closed). Otherwise the space's read
// permissions apply; the space is org-visible only when it grants anonymous access or one of config.orgWideGroups.
// No live re-check (falls back to a sync under 15 min). Webhooks: OAuth apps can't register Confluence webhooks, so
// watch() returns null; an admin can point a Confluence Automation "Send web request" rule at the hook URL + secret.
// config: { spaceKeys: string[], cloudId?, orgWideGroups?, memberEmails? }.
import type { SourceAcl } from "../acl";
import { htmlToText } from "../extract";
import { ATLASSIAN_API, confluenceV1, confluenceV2, emailResolver, orgWideGroups, siteResolver } from "./atlassian";
import { type Connector, type ConnectorEnv, getJson, type SourceItem, strList } from "./types";

interface CPage {
  id: string; status: string; title: string; spaceId: string; parentId?: string | null; authorId?: string; ownerId?: string | null;
  version?: { createdAt?: string; number?: number }; body?: { storage?: { value?: string } }; _links?: { webui?: string };
}
interface CSpace { id: string; key: string; name: string }
interface Restriction { restrictions?: { user?: { results?: Array<{ accountId: string; email?: string | null }> }; group?: { results?: Array<{ name: string }> } } }
type Cursor = { spaces: Record<string, { since: string }> };

export function confluenceConnector(env: ConnectorEnv): Connector {
  const keys = strList(env.config.spaceKeys).filter((k) => /^[A-Za-z0-9_~-]{1,255}$/.test(k));
  const site = siteResolver(env);
  const cid = async () => (await site()).cloudId;
  const emails = emailResolver(env, "confluence", cid);
  const wide = orgWideGroups(env);
  let spaces: Promise<CSpace[]> | null = null;
  const spaceAcl = new Map<string, Promise<SourceAcl>>();
  const groupNames = new Map<string, string | null>();

  const listSpaces = () => (spaces ??= (async () => {
    if (!keys.length) return [];
    const r = await getJson<{ results: CSpace[] }>(env, `${confluenceV2(await cid())}/spaces?keys=${keys.map(encodeURIComponent).join(",")}&limit=250`);
    return r.results;
  })());

  async function restrictionOf(pageId: string) {
    const r = await getJson<Restriction>(env, `${confluenceV1(await cid())}/content/${encodeURIComponent(pageId)}/restriction/byOperation/read?expand=restrictions.user,restrictions.group`);
    const users = r.restrictions?.user?.results ?? [];
    const groups = (r.restrictions?.group?.results ?? []).map((g) => g.name.toLowerCase());
    if (!users.length && !groups.length) return null;
    const resolved = await emails(users.filter((u) => !u.email).map((u) => u.accountId));
    const us = users.map((u) => u.email?.toLowerCase() ?? resolved.get(u.accountId) ?? null).filter((e): e is string => !!e);
    return { users: us, groups };
  }

  async function groupName(id: string) {
    if (!groupNames.has(id)) {
      const g = await getJson<{ name?: string }>(env, `${confluenceV1(await cid())}/group/by-id?id=${encodeURIComponent(id)}`).catch(() => null);
      groupNames.set(id, g?.name?.toLowerCase() ?? null);
    }
    return groupNames.get(id)!;
  }

  function aclOfSpace(spaceId: string) {
    if (!spaceAcl.has(spaceId)) spaceAcl.set(spaceId, (async () => {
      const acl: SourceAcl = { publicInOrg: false, users: [], groups: [] };
      const ids: string[] = [];
      let url: string | null = `${confluenceV2(await cid())}/spaces/${encodeURIComponent(spaceId)}/permissions?limit=250`;
      for (let i = 0; url && i < 20; i++) {
        const r: { results: Array<{ principal?: { type: string; id?: string }; operation?: { key: string; targetType: string } }>; _links?: { next?: string } } = await getJson(env, url);
        for (const p of r.results) {
          if (p.operation?.key !== "read" || p.operation.targetType !== "space" || !p.principal) continue;
          if (p.principal.type === "anonymous" || p.principal.id === "anonymous") acl.publicInOrg = true;
          else if (p.principal.type === "user" && p.principal.id) ids.push(p.principal.id);
          else if (p.principal.type === "group" && p.principal.id) {
            const name = await groupName(p.principal.id);
            if (name) { if (wide.includes(name)) acl.publicInOrg = true; else acl.groups.push(name); }
          }
        }
        url = r._links?.next ? `${ATLASSIAN_API}/ex/confluence/${await cid()}${r._links.next}` : null;
      }
      const m = await emails(ids);
      acl.users = [...new Set([...m.values()].filter((e): e is string => !!e))].sort();
      acl.groups = [...new Set(acl.groups)].sort();
      return acl;
    })());
    return spaceAcl.get(spaceId)!;
  }

  return {
    provider: "confluence",
    async listChanges(cursor) {
      const state: Cursor = { spaces: { ...((cursor as Cursor | null)?.spaces ?? {}) } };
      const items: SourceItem[] = [];
      const base = `${ATLASSIAN_API}/ex/confluence/${await cid()}`;
      for (const sp of await listSpaces()) {
        const since = state.spaces[sp.key]?.since ? Date.parse(state.spaces[sp.key]!.since) : 0;
        let newest = since;
        let url: string | null = `${confluenceV2(await cid())}/spaces/${encodeURIComponent(sp.id)}/pages?body-format=storage&limit=250&sort=-modified-date&status=current&status=archived&status=trashed`;
        const pages: Array<{ p: CPage; web: string | null }> = [];
        for (let i = 0; url && i < 40; i++) {
          const r: { results: CPage[]; _links?: { next?: string; base?: string } } = await getJson(env, url);
          let stop = false;
          for (const p of r.results) {
            const t = p.version?.createdAt ? Date.parse(p.version.createdAt) : 0;
            if (since && t <= since) { stop = true; break; }
            newest = Math.max(newest, t);
            pages.push({ p, web: p._links?.webui ? `${r._links?.base ?? (await site()).url ?? ""}${p._links.webui}` : null });
          }
          url = !stop && r._links?.next ? `${base}${r._links.next}` : null;
        }
        const owners = await emails(pages.map(({ p }) => p.ownerId ?? p.authorId).filter((x): x is string => !!x));
        for (const { p, web } of pages) {
          const owner = p.ownerId ?? p.authorId;
          items.push({
            externalId: `page:${p.id}`, title: p.title || "Untitled", url: web, mime: "text/x-confluence",
            ownerEmail: owner ? owners.get(owner) ?? null : null, updatedAt: p.version?.createdAt ? new Date(p.version.createdAt) : null,
            deleted: p.status !== "current" || p.spaceId !== sp.id,
            meta: { pageId: p.id, spaceId: sp.id, spaceKey: sp.key, ...(p.body?.storage?.value !== undefined ? { storage: p.body.storage.value } : {}) },
          });
        }
        if (newest) state.spaces[sp.key] = { since: new Date(newest).toISOString() };
      }
      return { items, cursor: state, more: false };
    },
    async fetch(doc) {
      let html = typeof doc.meta?.storage === "string" ? doc.meta.storage : null;
      if (html === null) {
        const p = await getJson<CPage>(env, `${confluenceV2(await cid())}/pages/${encodeURIComponent(doc.externalId.replace(/^page:/, ""))}?body-format=storage`);
        html = p.body?.storage?.value ?? "";
      }
      return { text: `# ${doc.title}\n\n${htmlToText(html)}`.trim() };
    },
    async acl(doc) {
      const pageId = String(doc.meta?.pageId ?? doc.externalId.replace(/^page:/, ""));
      const levels: Array<{ users: string[]; groups: string[] }> = [];
      const own = await restrictionOf(pageId);
      if (own) levels.push(own);
      const anc = await getJson<{ results?: Array<{ id: string }> }>(env, `${confluenceV2(await cid())}/pages/${encodeURIComponent(pageId)}/ancestors?limit=250`).catch(() => ({ results: [] }));
      for (const a of anc.results ?? []) { const r = await restrictionOf(a.id); if (r) levels.push(r); }
      if (levels.length) {
        const users = levels[0]!.users.filter((u) => levels.every((l) => l.users.includes(u)));
        const groups = levels[0]!.groups.filter((g) => levels.every((l) => l.groups.includes(g)));
        return { publicInOrg: false, users: [...new Set(users)].sort(), groups: [...new Set(groups)].sort() };
      }
      let spaceId = typeof doc.meta?.spaceId === "string" ? doc.meta.spaceId : null;
      if (!spaceId) spaceId = (await getJson<CPage>(env, `${confluenceV2(await cid())}/pages/${encodeURIComponent(pageId)}`)).spaceId;
      return aclOfSpace(spaceId);
    },
    async recheck() { return null; },
    async watch() { return null; },
  };
}
