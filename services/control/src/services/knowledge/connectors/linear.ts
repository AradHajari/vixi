// Linear (GraphQL): issues of the chosen teams (description, state, assignee, comments) and documents on projects those
// teams can access, incremental by updatedAt. Archived / trashed items come back deleted. ACL: the active members of the
// item's teams (a project document gets the union of its project's teams). No live per-user check (sync age fallback).
// config: { teamIds: string[] (ids or keys), issues?: boolean (default true), docs?: boolean (default true) }.
import type { SourceAcl } from "../acl";
import { type Connector, ConnectorError, type ConnectorEnv, getJson, type SourceItem, strList } from "./types";

export const LINEAR_API = "https://api.linear.app/graphql";
const MAX_PAGES = 40;

interface PageInfo { hasNextPage: boolean; endCursor?: string | null }
interface IssueNode {
  id: string; identifier: string; title: string; url: string; updatedAt: string; archivedAt?: string | null; trashed?: boolean | null;
  team?: { id: string } | null; creator?: { email?: string | null } | null; assignee?: { email?: string | null } | null;
}
interface DocNode {
  id: string; title: string; url: string; updatedAt: string; archivedAt?: string | null; trashed?: boolean | null;
  creator?: { email?: string | null } | null; project?: { id: string; teams?: { nodes: Array<{ id: string }> } } | null;
}

export async function linearQuery<T>(env: ConnectorEnv, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const r = await getJson<{ data?: T; errors?: Array<{ message?: string }> }>(env, LINEAR_API, { method: "POST", body: JSON.stringify({ query, variables }) });
  if (r.errors?.length || !r.data) throw new ConnectorError(`Linear: ${r.errors?.[0]?.message ?? "no data"}`, 400);
  return r.data;
}

const ISSUES = `query Issues($filter: IssueFilter, $after: String) {
  issues(first: 50, after: $after, includeArchived: true, orderBy: updatedAt, filter: $filter) {
    nodes { id identifier title url updatedAt archivedAt trashed team { id } creator { email } assignee { email } }
    pageInfo { hasNextPage endCursor }
  }
}`;
const DOCS = `query Docs($filter: DocumentFilter, $after: String) {
  documents(first: 50, after: $after, includeArchived: true, filter: $filter) {
    nodes { id title url updatedAt archivedAt trashed creator { email } project { id teams { nodes { id } } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

export function linearConnector(env: ConnectorEnv): Connector {
  const wanted = strList(env.config.teamIds);
  const wantIssues = env.config.issues !== false;
  const wantDocs = env.config.docs !== false;
  let teamIds: string[] | null = null;
  const memberCache = new Map<string, string[]>();

  async function teams(): Promise<string[]> {
    if (teamIds) return teamIds;
    const r = await linearQuery<{ teams: { nodes: Array<{ id: string; key: string }> } }>(env, `query { teams(first: 250) { nodes { id key } } }`);
    const want = new Set(wanted.map((w) => w.toLowerCase()));
    teamIds = r.teams.nodes.filter((t) => want.has(t.id.toLowerCase()) || want.has(t.key.toLowerCase())).map((t) => t.id);
    return teamIds;
  }
  async function membersOf(teamId: string): Promise<string[]> {
    if (!memberCache.has(teamId)) {
      const r = await linearQuery<{ team: { members: { nodes: Array<{ email?: string | null; active?: boolean }> } } | null }>(env,
        `query Members($id: String!) { team(id: $id) { members(first: 250) { nodes { email active } } } }`, { id: teamId });
      memberCache.set(teamId, (r.team?.members.nodes ?? []).filter((m) => m.active !== false && m.email).map((m) => m.email!.toLowerCase()));
    }
    return memberCache.get(teamId)!;
  }
  async function all<N>(query: string, key: "issues" | "documents", filter: Record<string, unknown>): Promise<N[]> {
    const out: N[] = [];
    let after: string | null = null;
    for (let i = 0; i < MAX_PAGES; i++) {
      const r: Record<string, { nodes: N[]; pageInfo: PageInfo }> = await linearQuery(env, query, { filter, after });
      out.push(...r[key]!.nodes);
      if (!r[key]!.pageInfo.hasNextPage || !r[key]!.pageInfo.endCursor) break;
      after = r[key]!.pageInfo.endCursor!;
    }
    return out;
  }
  async function teamsOf(doc: SourceItem): Promise<string[]> {
    const fromMeta = strList(doc.meta?.teamIds);
    if (fromMeta.length) return fromMeta;
    const [kind, id] = doc.externalId.split(":");
    if (kind === "issue") {
      const r = await linearQuery<{ issue: { team?: { id: string } | null } | null }>(env, `query T($id: String!) { issue(id: $id) { team { id } } }`, { id });
      return r.issue?.team ? [r.issue.team.id] : [];
    }
    const r = await linearQuery<{ document: { project?: { teams?: { nodes: Array<{ id: string }> } } | null } | null }>(env,
      `query T($id: String!) { document(id: $id) { project { teams { nodes { id } } } } }`, { id });
    return (r.document?.project?.teams?.nodes ?? []).map((t) => t.id);
  }

  return {
    provider: "linear",
    async listChanges(cursor) {
      const ids = await teams();
      const items: SourceItem[] = [];
      const next = { issues: cursor?.issues as string | undefined, docs: cursor?.docs as string | undefined };
      const since = (s?: string) => (s ? { updatedAt: { gt: s } } : {});
      if (wantIssues && ids.length) {
        for (const n of await all<IssueNode>(ISSUES, "issues", { team: { id: { in: ids } }, ...since(cursor?.issues as string | undefined) })) {
          if (!next.issues || n.updatedAt > next.issues) next.issues = n.updatedAt;
          items.push({
            externalId: `issue:${n.id}`, title: `${n.identifier}: ${n.title}`, url: n.url, mime: "text/markdown", updatedAt: new Date(n.updatedAt),
            ownerEmail: n.creator?.email?.toLowerCase() ?? null, authorEmails: n.assignee?.email ? [n.assignee.email.toLowerCase()] : [],
            deleted: !!n.archivedAt || !!n.trashed, meta: { teamIds: n.team ? [n.team.id] : [] },
          });
        }
      }
      if (wantDocs && ids.length) {
        for (const d of await all<DocNode>(DOCS, "documents", { project: { accessibleTeams: { some: { id: { in: ids } } } }, ...since(cursor?.docs as string | undefined) })) {
          if (!next.docs || d.updatedAt > next.docs) next.docs = d.updatedAt;
          items.push({
            externalId: `doc:${d.id}`, title: d.title || "Untitled", url: d.url, mime: "text/markdown", updatedAt: new Date(d.updatedAt),
            ownerEmail: d.creator?.email?.toLowerCase() ?? null, deleted: !!d.archivedAt || !!d.trashed,
            meta: { teamIds: (d.project?.teams?.nodes ?? []).map((t) => t.id) },
          });
        }
      }
      return { items, cursor: { ...(next.issues ? { issues: next.issues } : {}), ...(next.docs ? { docs: next.docs } : {}) }, more: false };
    },
    async fetch(doc) {
      const [kind, id] = doc.externalId.split(":");
      if (kind === "doc") {
        const r = await linearQuery<{ document: { title: string; content?: string | null } | null }>(env, `query D($id: String!) { document(id: $id) { title content } }`, { id });
        if (!r.document) throw new ConnectorError("Linear document not found", 404);
        return { text: `# ${r.document.title}\n\n${r.document.content ?? ""}`.trim(), title: r.document.title };
      }
      const r = await linearQuery<{ issue: { identifier: string; title: string; description?: string | null; state?: { name: string } | null;
        assignee?: { name: string } | null; comments: { nodes: Array<{ body: string; user?: { name: string } | null }> } } | null }>(env,
        `query I($id: String!) { issue(id: $id) { identifier title description state { name } assignee { name } comments(first: 100) { nodes { body user { name } } } } }`, { id });
      const i = r.issue;
      if (!i) throw new ConnectorError("Linear issue not found", 404);
      const lines = [`# ${i.identifier}: ${i.title}`, "", `State: ${i.state?.name ?? "unknown"}${i.assignee ? ` · Assignee: ${i.assignee.name}` : ""}`, "", i.description ?? ""];
      if (i.comments.nodes.length) { lines.push("", "## Comments", ""); for (const c of i.comments.nodes) lines.push(`${c.user?.name ?? "Someone"}: ${c.body}`, ""); }
      return { text: lines.join("\n").trim() };
    },
    async acl(doc): Promise<SourceAcl> {
      const users = new Set<string>();
      for (const t of await teamsOf(doc)) for (const e of await membersOf(t)) users.add(e);
      return { publicInOrg: false, users: [...users].sort(), groups: [] };
    },
    async recheck() { return null; },
    async watch({ url, secret }) {
      const webhooks: Record<string, string> = {};
      for (const teamId of await teams()) {
        const r = await linearQuery<{ webhookCreate: { success: boolean; webhook?: { id: string } | null } }>(env,
          `mutation W($input: WebhookCreateInput!) { webhookCreate(input: $input) { success webhook { id } } }`,
          { input: { url, teamId, resourceTypes: ["Issue", "Comment", "Document", "Project"], secret, label: "Vixi AI" } });
        if (!r.webhookCreate.success || !r.webhookCreate.webhook) throw new ConnectorError("Linear refused the webhook", 400);
        webhooks[teamId] = r.webhookCreate.webhook.id;
      }
      return { webhooks };
    },
  };
}
