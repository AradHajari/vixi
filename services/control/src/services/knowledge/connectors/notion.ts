// Notion: search for pages the integration can see, keep the ones under the shared root page, read their blocks.
// ACL: the integration's workspace members (people with an email), limited to pages under the shared root (the
// workspace has no per-page sharing API). Live re-check: the page still exists (not archived / trashed) and the person
// is still a workspace member. config: { rootPageId: string }.
import type { SourceAcl } from "../acl";
import { type Connector, ConnectorError, type ConnectorEnv, type SourceItem } from "./types";

export const NOTION_API = "https://api.notion.com/v1";
const VERSION = "2022-06-28";
interface RichText { plain_text?: string }
interface NotionPage {
  object: "page"; id: string; url?: string; last_edited_time: string; archived?: boolean; in_trash?: boolean;
  parent?: { type: string; page_id?: string; database_id?: string; workspace?: boolean };
  created_by?: { id: string }; properties?: Record<string, { type: string; title?: RichText[] }>;
}
interface NotionBlock { id: string; type: string; has_children?: boolean; [k: string]: unknown }

const norm = (id: string) => id.replace(/-/g, "").toLowerCase();
const plain = (rt?: RichText[]) => (rt ?? []).map((t) => t.plain_text ?? "").join("");
export const notionTitle = (p: NotionPage) => plain(Object.values(p.properties ?? {}).find((v) => v.type === "title")?.title) || "Untitled";

export function notionConnector(env: ConnectorEnv): Connector {
  const root = norm(String(env.config.rootPageId ?? ""));
  let members: Map<string, string> | null = null; // user id → email

  async function call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const token = await env.token();
    const res = await env.fetch(`${NOTION_API}${path}`, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${token}`, "notion-version": VERSION, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
    if (!res.ok) throw new ConnectorError(`Notion ${path.split("?")[0]} returned ${res.status}`, res.status);
    return (await res.json()) as T;
  }
  async function workspaceMembers(fresh = false) {
    if (members && !fresh) return members;
    const m = new Map<string, string>();
    let cursor: string | undefined;
    for (let i = 0; i < 50; i++) {
      const r = await call<{ results: Array<{ id: string; type: string; person?: { email?: string } }>; next_cursor?: string | null; has_more?: boolean }>(
        `/users?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ""}`);
      for (const u of r.results) if (u.type === "person" && u.person?.email) m.set(u.id, u.person.email.toLowerCase());
      if (!r.has_more || !r.next_cursor) break;
      cursor = r.next_cursor;
    }
    members = m;
    return m;
  }
  const aclOf = async (fresh = false): Promise<SourceAcl> => ({ publicInOrg: false, users: [...new Set((await workspaceMembers(fresh)).values())].sort(), groups: [] });

  async function blocksText(id: string, depth: number, out: string[]) {
    let cursor: string | undefined;
    for (let i = 0; i < 50; i++) {
      const r = await call<{ results: NotionBlock[]; next_cursor?: string | null; has_more?: boolean }>(
        `/blocks/${encodeURIComponent(id)}/children?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ""}`);
      for (const b of r.results) {
        const body = b[b.type] as { rich_text?: RichText[]; checked?: boolean } | undefined;
        const t = plain(body?.rich_text);
        switch (b.type) {
          case "heading_1": out.push("", `# ${t}`, ""); break;
          case "heading_2": out.push("", `## ${t}`, ""); break;
          case "heading_3": out.push("", `### ${t}`, ""); break;
          case "bulleted_list_item": case "numbered_list_item": out.push(`- ${t}`); break;
          case "to_do": out.push(`- [${body?.checked ? "x" : " "}] ${t}`); break;
          case "quote": case "callout": out.push(`> ${t}`); break;
          case "code": out.push("```", t, "```"); break;
          case "child_page": case "child_database": break;
          default: if (t) out.push(t, "");
        }
        if (b.has_children && depth < 3 && b.type !== "child_page" && b.type !== "child_database") await blocksText(b.id, depth + 1, out);
      }
      if (!r.has_more || !r.next_cursor) break;
      cursor = r.next_cursor;
    }
  }

  return {
    provider: "notion",
    async listChanges(cursor) {
      const since = typeof cursor?.since === "string" ? Date.parse(cursor.since) : 0;
      const pages: NotionPage[] = [];
      let start: string | undefined;
      for (let i = 0; i < 100; i++) {
        const r = await call<{ results: NotionPage[]; next_cursor?: string | null; has_more?: boolean }>("/search", {
          method: "POST", body: { filter: { property: "object", value: "page" }, sort: { direction: "descending", timestamp: "last_edited_time" }, page_size: 100, ...(start ? { start_cursor: start } : {}) },
        });
        pages.push(...r.results.filter((p) => p.object === "page"));
        if (!r.has_more || !r.next_cursor) break;
        start = r.next_cursor;
      }
      const byId = new Map(pages.map((p) => [norm(p.id), p]));
      const underRoot = (p: NotionPage) => {
        let cur: NotionPage | undefined = p;
        for (let i = 0; cur && i < 50; i++) {
          if (norm(cur.id) === root) return true;
          const parent: string | undefined = cur.parent?.page_id;
          cur = parent ? byId.get(norm(parent)) : undefined;
        }
        return false;
      };
      const ms = await workspaceMembers();
      const items: SourceItem[] = [];
      let newest = since;
      for (const p of pages) {
        const edited = Date.parse(p.last_edited_time);
        newest = Math.max(newest, edited);
        if (since && edited <= since) continue;
        const inScope = !!root && underRoot(p);
        items.push({
          externalId: norm(p.id), title: notionTitle(p), url: p.url ?? `https://www.notion.so/${norm(p.id)}`, mime: "text/x-notion",
          ownerEmail: p.created_by ? ms.get(p.created_by.id) ?? null : null, updatedAt: new Date(edited),
          deleted: !inScope || !!p.archived || !!p.in_trash,
        });
      }
      return { items, cursor: { since: new Date(newest || env.now()).toISOString() }, more: false };
    },
    async fetch(doc) {
      const out: string[] = [];
      await blocksText(doc.externalId, 0, out);
      return { text: out.join("\n") };
    },
    acl: () => aclOf(),
    async recheck(doc, email) {
      try {
        const p = await call<NotionPage>(`/pages/${encodeURIComponent(doc.externalId)}`);
        if (p.archived || p.in_trash) return false;
      } catch (e) {
        if ([403, 404].includes((e as ConnectorError).status ?? 0)) return false;
        throw e;
      }
      return [...(await workspaceMembers(true)).values()].includes(email.toLowerCase());
    },
    async bulkAcl() { return [{ prefix: "", acl: await aclOf() }]; },
  };
}
