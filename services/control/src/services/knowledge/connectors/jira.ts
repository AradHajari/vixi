// Jira Cloud (REST v3 through api.atlassian.com): issues of the chosen projects via /search/jql, oldest change first,
// incremental by `updated`. externalId `issue:{KEY}`; description + comments (ADF) become text.
// ACL (best effort; the permission scheme API is admin-only): the members of the project's roles (users → email, groups
// → name); org-visible when a role holds one of config.orgWideGroups. Issues with a security level are narrowed to the
// reporter, the assignee and the Administrators role (fail closed). No live re-check (sync < 15 min fallback).
// Deletes: /search can't list deleted issues; a `jira:issue_deleted` webhook (or a reconcile pass) uses jiraIssueGone().
// Webhooks: watch() registers an OAuth dynamic webhook (no shared secret; Jira signs it with the app's JWT; it expires
// after 30 days and must be refreshed). config: { projectKeys: string[], cloudId?, comments? (default true), orgWideGroups?, memberEmails? }.
import type { SourceAcl } from "../acl";
import { emailResolver, jiraApi, orgWideGroups, siteResolver } from "./atlassian";
import { type Connector, ConnectorError, type ConnectorEnv, getJson, type SourceItem, strList } from "./types";

interface AdfNode { type: string; text?: string; content?: AdfNode[]; attrs?: Record<string, unknown> }
interface JUser { accountId: string; displayName?: string; emailAddress?: string | null }
interface JIssue {
  id: string; key: string; self?: string;
  fields: {
    summary?: string; description?: AdfNode | null; status?: { name?: string }; assignee?: JUser | null; reporter?: JUser | null; updated?: string;
    comment?: { comments?: Array<{ author?: JUser; body?: AdfNode | null; created?: string }> }; project?: { key?: string; name?: string };
    security?: { id?: string; name?: string } | null; issuetype?: { name?: string };
  };
}
interface RoleActor { type: string; actorUser?: { accountId: string }; actorGroup?: { name?: string; displayName?: string } }

const FIELDS = ["summary", "description", "status", "assignee", "reporter", "updated", "comment", "project", "security", "issuetype"];

/** Atlassian Document Format → markdown-ish text. */
export function adfToText(node: AdfNode | null | undefined): string {
  if (!node) return "";
  const inline = (n: AdfNode): string => {
    if (n.type === "text") return n.text ?? "";
    if (n.type === "hardBreak") return "\n";
    if (n.type === "mention") return String(n.attrs?.text ?? "@someone");
    if (n.type === "emoji") return String(n.attrs?.text ?? n.attrs?.shortName ?? "");
    if (n.type === "inlineCard") return String(n.attrs?.url ?? "");
    return (n.content ?? []).map(inline).join("");
  };
  const list = (n: AdfNode, out: string[], indent: string) => {
    (n.content ?? []).forEach((li, i) => {
      const mark = n.type === "orderedList" ? `${i + 1}. ` : "- ";
      let first = true;
      for (const c of li.content ?? []) {
        if (c.type === "bulletList" || c.type === "orderedList") list(c, out, `${indent}  `);
        else { out.push(`${indent}${first ? mark : "  "}${inline(c)}`); first = false; }
      }
    });
  };
  const block = (n: AdfNode, out: string[]) => {
    switch (n.type) {
      case "doc": for (const c of n.content ?? []) block(c, out); break;
      case "paragraph": out.push(inline(n), ""); break;
      case "heading": out.push(`${"#".repeat(Math.min(6, Number(n.attrs?.level ?? 1)))} ${inline(n)}`, ""); break;
      case "bulletList": case "orderedList": list(n, out, ""); out.push(""); break;
      case "codeBlock": out.push("```", inline(n), "```", ""); break;
      case "blockquote": for (const c of n.content ?? []) { const p: string[] = []; block(c, p); out.push(...p.filter(Boolean).map((l) => `> ${l}`)); } out.push(""); break;
      case "rule": out.push("---", ""); break;
      default: { const t = inline(n); if (t) out.push(t, ""); }
    }
  };
  const out: string[] = [];
  block(node, out);
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const jqlDate = (ms: number) => { const d = new Date(ms); const p = (x: number) => String(x).padStart(2, "0"); return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };

/** True when the issue no longer exists (or the connection can no longer see it). */
export async function jiraIssueGone(env: ConnectorEnv, key: string): Promise<boolean> {
  const cid = (await siteResolver(env)()).cloudId;
  try { await getJson(env, `${jiraApi(cid)}/issue/${encodeURIComponent(key)}?fields=updated`); return false; } catch (e) {
    if ([403, 404].includes((e as ConnectorError).status ?? 0)) return true;
    throw e;
  }
}

export function jiraConnector(env: ConnectorEnv): Connector {
  const keys = strList(env.config.projectKeys).filter((k) => /^[A-Z][A-Z0-9_]{0,49}$/.test(k));
  const comments = env.config.comments !== false;
  const site = siteResolver(env);
  const cid = async () => (await site()).cloudId;
  const emails = emailResolver(env, "jira", cid);
  const wide = orgWideGroups(env);
  const roleCache = new Map<string, Promise<Map<string, SourceAcl>>>();
  const jql = (since: number) => `project in (${keys.map((k) => `"${k}"`).join(", ")})${since ? ` AND updated >= "${jqlDate(since - 60_000)}"` : ""} ORDER BY updated ASC`;

  /** role name → its members as a source ACL, per project. */
  function roles(project: string) {
    if (!roleCache.has(project)) roleCache.set(project, (async () => {
      const base = jiraApi(await cid());
      const list = await getJson<Record<string, string>>(env, `${base}/project/${encodeURIComponent(project)}/role`);
      const out = new Map<string, SourceAcl>();
      for (const [name, url] of Object.entries(list)) {
        const roleId = /\/role\/(\d+)$/.exec(url)?.[1];
        if (!roleId) continue;
        const r = await getJson<{ actors?: RoleActor[] }>(env, `${base}/project/${encodeURIComponent(project)}/role/${roleId}`);
        const acl: SourceAcl = { publicInOrg: false, users: [], groups: [] };
        const ids: string[] = [];
        for (const a of r.actors ?? []) {
          if (a.type === "atlassian-user-role-actor" && a.actorUser?.accountId) ids.push(a.actorUser.accountId);
          else if (a.type === "atlassian-group-role-actor") {
            const g = (a.actorGroup?.name ?? a.actorGroup?.displayName ?? "").toLowerCase();
            if (g && wide.includes(g)) acl.publicInOrg = true; else if (g) acl.groups.push(g);
          }
        }
        acl.users = [...new Set([...(await emails(ids)).values()].filter((e): e is string => !!e))].sort();
        acl.groups = [...new Set(acl.groups)].sort();
        out.set(name, acl);
      }
      return out;
    })());
    return roleCache.get(project)!;
  }

  const issueText = (i: JIssue) => {
    const f = i.fields;
    const lines = [`# ${i.key}: ${f.summary ?? ""}`, "", `Type: ${f.issuetype?.name ?? "Issue"} · Status: ${f.status?.name ?? "?"} · Assignee: ${f.assignee?.displayName ?? "Unassigned"} · Reporter: ${f.reporter?.displayName ?? "?"}`, ""];
    const d = adfToText(f.description);
    if (d) lines.push("## Description", "", d, "");
    if (comments) {
      const cs = f.comment?.comments ?? [];
      if (cs.length) lines.push("## Comments", "");
      for (const c of cs) lines.push(`${c.author?.displayName ?? "Someone"} (${(c.created ?? "").slice(0, 10)}): ${adfToText(c.body)}`, "");
    }
    return lines.join("\n").trim();
  };

  return {
    provider: "jira",
    async listChanges(cursor) {
      if (!keys.length) return { items: [], cursor: cursor ?? null, more: false };
      const since = typeof cursor?.since === "string" ? Date.parse(cursor.since) : 0;
      const s = await site();
      const items: SourceItem[] = [];
      let newest = since;
      let token: string | undefined;
      for (let i = 0; i < 100; i++) {
        const r = await getJson<{ issues?: JIssue[]; nextPageToken?: string | null; isLast?: boolean }>(env, `${jiraApi(s.cloudId)}/search/jql`, {
          method: "POST", body: JSON.stringify({ jql: jql(since), fields: FIELDS, maxResults: 100, ...(token ? { nextPageToken: token } : {}) }),
        });
        for (const is of r.issues ?? []) {
          const t = is.fields.updated ? Date.parse(is.fields.updated) : 0;
          newest = Math.max(newest, t);
          items.push({
            externalId: `issue:${is.key}`, title: `${is.key}: ${is.fields.summary ?? ""}`.slice(0, 500),
            url: s.url ? `${s.url}/browse/${is.key}` : is.self ?? null, mime: "text/x-jira",
            ownerEmail: is.fields.reporter?.emailAddress?.toLowerCase() ?? null, updatedAt: t ? new Date(t) : null,
            meta: { key: is.key, project: is.fields.project?.key ?? is.key.split("-")[0], issue: is },
          });
        }
        token = r.nextPageToken ?? undefined;
        if (!token || r.isLast) break;
      }
      return { items, cursor: { since: new Date(newest || env.now()).toISOString() }, more: false };
    },
    async fetch(doc) {
      let issue = doc.meta?.issue as JIssue | undefined;
      if (!issue) issue = await getJson<JIssue>(env, `${jiraApi(await cid())}/issue/${encodeURIComponent(doc.externalId.replace(/^issue:/, ""))}?fields=${FIELDS.join(",")}`);
      return { text: issueText(issue) };
    },
    async acl(doc) {
      const key = doc.externalId.replace(/^issue:/, "");
      let issue = doc.meta?.issue as JIssue | undefined;
      if (!issue) issue = await getJson<JIssue>(env, `${jiraApi(await cid())}/issue/${encodeURIComponent(key)}?fields=${FIELDS.join(",")}`);
      const project = String(doc.meta?.project ?? issue.fields.project?.key ?? key.split("-")[0]);
      const rs = await roles(project);
      if (issue.fields.security) {
        const people = [issue.fields.reporter, issue.fields.assignee].filter((u): u is JUser => !!u);
        const m = await emails(people.filter((u) => !u.emailAddress).map((u) => u.accountId));
        const admin = rs.get("Administrators") ?? { publicInOrg: false, users: [], groups: [] };
        const users = [...people.map((u) => u.emailAddress?.toLowerCase() ?? m.get(u.accountId) ?? null).filter((e): e is string => !!e), ...admin.users];
        return { publicInOrg: false, users: [...new Set(users)].sort(), groups: [...admin.groups].sort() };
      }
      const acl: SourceAcl = { publicInOrg: false, users: [], groups: [] };
      for (const r of rs.values()) { acl.publicInOrg ||= r.publicInOrg; acl.users.push(...r.users); acl.groups.push(...r.groups); }
      return { publicInOrg: acl.publicInOrg, users: [...new Set(acl.users)].sort(), groups: [...new Set(acl.groups)].sort() };
    },
    async recheck() { return null; },
    async gone(externalId) {
      const key = /^issue:([A-Z][A-Z0-9_]*-\d+)$/.exec(externalId)?.[1];
      return !!key && jiraIssueGone(env, key);
    },
    async watch({ url }) {
      if (!keys.length) return null;
      const r = await getJson<{ webhookRegistrationResult?: Array<{ createdWebhookId?: number; errors?: string[] }> }>(env, `${jiraApi(await cid())}/webhook`, {
        method: "POST", body: JSON.stringify({ url, webhooks: [{ events: ["jira:issue_created", "jira:issue_updated", "jira:issue_deleted", "comment_created", "comment_updated"], jqlFilter: `project in (${keys.map((k) => `"${k}"`).join(", ")})` }] }),
      });
      const ids = (r.webhookRegistrationResult ?? []).map((x) => x.createdWebhookId).filter((x): x is number => typeof x === "number");
      if (!ids.length) throw new ConnectorError("Jira refused the webhook");
      return { webhookIds: ids, expiresAt: new Date(env.now() + 30 * 86_400_000).toISOString() };
    },
  };
}
