// GitHub: repo READMEs and docs markdown (git trees API, only changed blobs re-listed), the wiki's Home page and the pages
// it links to (best effort; GitHub has no wiki REST API), and optionally issues / pull requests with their comments.
// ACL: public repos are org-visible; private repos map collaborators (logins → emails via the org member list, public
// profile emails and config.memberEmails) and teams with access (`slug`, `github:org/slug`). Live re-check: public repos
// only (others fall back to sync age). config: { repos?: ["owner/name"], org?, paths?: globs, wiki?, issues?, pulls?,
// memberEmails?: { login: email } }.
import { createHash } from "node:crypto";
import { globMatch } from "../../../lib/glob";
import type { SourceAcl } from "../acl";
import { type Connector, ConnectorError, type ConnectorEnv, getJson, getText, type SourceItem, strList } from "./types";

export const GITHUB_API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";
const DEFAULT_PATHS = ["README.md", "README*", "docs/**/*.md"];
const MAX_BLOB = 1024 * 1024;
const MAX_PAGES = 50;

export interface GithubRepo { full_name: string; private: boolean; default_branch: string; owner: { login: string; type?: string }; archived?: boolean; html_url?: string }
export interface TreeEntry { path: string; type: string; sha: string; size?: number }
interface Issue { number: number; title: string; body?: string | null; state: string; html_url: string; updated_at: string; user?: { login: string }; pull_request?: unknown }
interface RepoState { sha?: string; files?: Record<string, string>; since?: string; issues?: number[]; pulls?: number[]; wiki?: Record<string, string> }

const enc = (full: string) => full.split("/").map(encodeURIComponent).join("/");
const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/** Tiny glob: `**` spans directories, `*` and `?` stay within one segment. Case-insensitive. */
export function globToRegex(glob: string): { test(path: string): boolean } {
  // (Not a RegExp any more: nested wildcards backtrack catastrophically; see lib/glob.ts.)
  return { test: (path) => globMatch(glob, path, { mode: "path", ci: true }) };
}

async function pages<T>(env: ConnectorEnv, url: string): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await getJson<T[]>(env, `${url}${url.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    out.push(...r);
    if (r.length < 100) break;
  }
  return out;
}

/** Repos in scope (config.repos, else every repo of config.org). Missing repos are left out. */
export async function githubRepos(env: ConnectorEnv): Promise<GithubRepo[]> {
  const repos = strList(env.config.repos).filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r));
  if (repos.length) {
    const out: GithubRepo[] = [];
    for (const r of repos) {
      try { out.push(await getJson<GithubRepo>(env, `${GITHUB_API}/repos/${enc(r)}`)); }
      catch (e) { if (![403, 404].includes((e as ConnectorError).status ?? 0)) throw e; }
    }
    return out;
  }
  const org = typeof env.config.org === "string" && /^[\w-]+$/.test(env.config.org) ? env.config.org : null;
  return org ? pages<GithubRepo>(env, `${GITHUB_API}/orgs/${encodeURIComponent(org)}/repos?type=all`) : [];
}

async function treeOf(env: ConnectorEnv, full: string, branch: string): Promise<{ sha: string; tree: TreeEntry[] }> {
  try { return await getJson<{ sha: string; tree: TreeEntry[] }>(env, `${GITHUB_API}/repos/${enc(full)}/git/trees/${encodeURIComponent(branch)}?recursive=1`); }
  catch (e) { if ([404, 409].includes((e as ConnectorError).status ?? 0)) return { sha: "", tree: [] }; throw e; } // 409 = empty repo
}
export async function githubTree(env: ConnectorEnv, full: string, branch: string): Promise<TreeEntry[]> {
  return (await treeOf(env, full, branch)).tree;
}
export async function githubRaw(env: ConnectorEnv, full: string, path: string, ref?: string | null): Promise<string> {
  return getText(env, `${GITHUB_API}/repos/${enc(full)}/contents/${encPath(path)}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`, { accept: "application/vnd.github.raw" });
}

const ID_RE = /^repo:([^:]+):(file|issue|pull|wiki):(.+)$/;
export function parseGithubId(id: string) {
  const m = ID_RE.exec(id);
  return m ? { full: m[1]!, kind: m[2] as "file" | "issue" | "pull" | "wiki", rest: m[3]! } : null;
}

/** Wiki page names linked from a page: [[Page]], [[Text|Page]] and relative markdown links. */
function wikiLinks(md: string): string[] {
  const out = new Set<string>();
  for (const m of md.matchAll(/\[\[([^\]]+)\]\]/g)) out.add((m[1]!.split("|").pop() ?? "").trim().replace(/\s+/g, "-"));
  for (const m of md.matchAll(/\]\(([^)\s#:]+)\)/g)) if (!m[1]!.includes("/")) out.add(m[1]!.replace(/\.md$/i, ""));
  return [...out].filter((p) => /^[\w.-]{1,200}$/.test(p) && p !== "Home");
}

export function githubConnector(env: ConnectorEnv): Connector {
  const globs = (strList(env.config.paths).length ? strList(env.config.paths) : DEFAULT_PATHS).map(globToRegex);
  const wantIssues = env.config.issues === true;
  const wantPulls = env.config.pulls === true;
  const wantWiki = env.config.wiki === true;
  const overrides = Object.fromEntries(Object.entries((env.config.memberEmails as Record<string, unknown> | undefined) ?? {})
    .filter(([, v]) => typeof v === "string").map(([k, v]) => [k.toLowerCase(), (v as string).toLowerCase()]));
  const repoCache = new Map<string, GithubRepo>();
  const aclCache = new Map<string, SourceAcl>();
  const orgMembers = new Map<string, Set<string> | null>();
  const emailCache = new Map<string, string | null>();

  async function scope() {
    const rs = await githubRepos(env);
    for (const r of rs) repoCache.set(r.full_name.toLowerCase(), r);
    return rs;
  }
  async function repo(full: string): Promise<GithubRepo | null> {
    const k = full.toLowerCase();
    if (!repoCache.has(k)) {
      try { repoCache.set(k, await getJson<GithubRepo>(env, `${GITHUB_API}/repos/${enc(full)}`)); }
      catch (e) { if ([403, 404].includes((e as ConnectorError).status ?? 0)) return null; throw e; }
    }
    return repoCache.get(k)!;
  }
  async function members(org: string) {
    if (!orgMembers.has(org)) {
      try { orgMembers.set(org, new Set((await pages<{ login: string }>(env, `${GITHUB_API}/orgs/${encodeURIComponent(org)}/members`)).map((m) => m.login.toLowerCase()))); }
      catch (e) { if (![403, 404].includes((e as ConnectorError).status ?? 0)) throw e; orgMembers.set(org, null); } // a user account, not an org
    }
    return orgMembers.get(org)!;
  }
  async function emailOf(login: string, org: Set<string> | null): Promise<string | null> {
    const l = login.toLowerCase();
    if (overrides[l]) return overrides[l]!;
    if (org && !org.has(l)) return null; // outside collaborators: no trusted mapping
    if (!emailCache.has(l)) {
      const u = await getJson<{ email?: string | null }>(env, `${GITHUB_API}/users/${encodeURIComponent(login)}`).catch(() => ({ email: null }));
      emailCache.set(l, u.email?.toLowerCase() ?? null);
    }
    return emailCache.get(l)!;
  }
  async function repoAcl(full: string): Promise<SourceAcl> {
    const k = full.toLowerCase();
    if (aclCache.has(k)) return aclCache.get(k)!;
    const r = await repo(full);
    let acl: SourceAcl;
    if (!r) acl = { publicInOrg: false, users: [], groups: [] };
    else if (!r.private) acl = { publicInOrg: true, users: [], groups: [] };
    else {
      const owner = r.owner.login;
      const org = await members(owner);
      const collabs = await pages<{ login: string }>(env, `${GITHUB_API}/repos/${enc(r.full_name)}/collaborators?affiliation=all`);
      const users = new Set<string>();
      for (const c of collabs) { const e = await emailOf(c.login, org); if (e) users.add(e); }
      const groups = new Set<string>();
      if (org) {
        const teams = await pages<{ slug: string }>(env, `${GITHUB_API}/repos/${enc(r.full_name)}/teams`).catch(() => [] as Array<{ slug: string }>);
        for (const t of teams) { groups.add(t.slug.toLowerCase()); groups.add(`github:${owner.toLowerCase()}/${t.slug.toLowerCase()}`); }
      }
      acl = { publicInOrg: false, users: [...users].sort(), groups: [...groups].sort() };
    }
    aclCache.set(k, acl);
    return acl;
  }

  async function issuesSince(full: string, since?: string): Promise<Issue[]> {
    return pages<Issue>(env, `${GITHUB_API}/repos/${enc(full)}/issues?state=all&sort=updated&direction=asc${since ? `&since=${encodeURIComponent(since)}` : ""}`);
  }
  async function wikiPage(full: string, page: string): Promise<string | null> {
    try { return await getText(env, `${RAW}/wiki/${enc(full)}/${encodeURIComponent(page)}.md`); }
    catch (e) { if ((e as ConnectorError).status === 404) return null; throw e; }
  }

  return {
    provider: "github",
    async listChanges(cursor) {
      const prev = (cursor?.repos as Record<string, RepoState> | undefined) ?? {};
      const next: Record<string, RepoState> = {};
      const items: SourceItem[] = [];
      const repos = await scope();
      for (const r of repos) {
        const full = r.full_name;
        const p = prev[full] ?? {};
        const st: RepoState = { ...p };
        const base = { url: r.html_url ?? `https://github.com/${full}`, meta: { repo: full, private: r.private } };
        // Docs: only blobs whose sha changed since the last tree.
        const t = await treeOf(env, full, r.default_branch);
        if (t.sha !== p.sha) {
          const files: Record<string, string> = {};
          for (const e of t.tree) if (e.type === "blob" && (e.size ?? 0) <= MAX_BLOB && globs.some((g) => g.test(e.path))) files[e.path] = e.sha;
          for (const [path, sha] of Object.entries(files)) {
            if (p.files?.[path] === sha) continue;
            items.push({ ...base, externalId: `repo:${full}:file:${path}`, title: `${full}: ${path}`, mime: "text/markdown",
              url: `https://github.com/${full}/blob/${r.default_branch}/${encPath(path)}`, meta: { ...base.meta, kind: "file", path, ref: r.default_branch } });
          }
          for (const path of Object.keys(p.files ?? {})) if (!(path in files)) items.push({ externalId: `repo:${full}:file:${path}`, title: path, deleted: true });
          st.sha = t.sha; st.files = files;
        }
        if (wantIssues || wantPulls) {
          const issues = new Set(p.issues ?? []);
          const pulls = new Set(p.pulls ?? []);
          let since = p.since;
          for (const i of await issuesSince(full, p.since)) {
            if (!since || i.updated_at > since) since = i.updated_at;
            const isPull = !!i.pull_request;
            if (isPull ? !wantPulls : !wantIssues) continue;
            (isPull ? pulls : issues).add(i.number);
            items.push({ ...base, externalId: `repo:${full}:${isPull ? "pull" : "issue"}:${i.number}`, title: `${full}#${i.number}: ${i.title}`,
              url: i.html_url, mime: "text/markdown", updatedAt: new Date(i.updated_at), meta: { ...base.meta, kind: isPull ? "pull" : "issue", number: i.number } });
          }
          st.since = since; st.issues = [...issues].sort((a, b) => a - b); st.pulls = [...pulls].sort((a, b) => a - b);
        }
        if (wantWiki) {
          const wiki: Record<string, string> = {};
          const home = await wikiPage(full, "Home");
          const texts = new Map<string, string>();
          if (home !== null) {
            texts.set("Home", home);
            for (const page of wikiLinks(home).slice(0, 50)) { const t2 = await wikiPage(full, page); if (t2 !== null) texts.set(page, t2); }
          }
          for (const [page, text] of texts) {
            const h = createHash("sha256").update(text).digest("hex");
            wiki[page] = h;
            if (p.wiki?.[page] === h) continue;
            items.push({ ...base, externalId: `repo:${full}:wiki:${page}`, title: `${full} wiki: ${page.replace(/-/g, " ")}`, mime: "text/markdown",
              url: `https://github.com/${full}/wiki/${encodeURIComponent(page)}`, meta: { ...base.meta, kind: "wiki", page, text } });
          }
          for (const page of Object.keys(p.wiki ?? {})) if (!(page in wiki)) items.push({ externalId: `repo:${full}:wiki:${page}`, title: page, deleted: true });
          st.wiki = wiki;
        }
        next[full] = st;
      }
      // Repos that left the scope (or were deleted): drop everything we listed from them.
      for (const [full, p] of Object.entries(prev)) {
        if (full in next) continue;
        for (const path of Object.keys(p.files ?? {})) items.push({ externalId: `repo:${full}:file:${path}`, title: path, deleted: true });
        for (const n of p.issues ?? []) items.push({ externalId: `repo:${full}:issue:${n}`, title: `#${n}`, deleted: true });
        for (const n of p.pulls ?? []) items.push({ externalId: `repo:${full}:pull:${n}`, title: `#${n}`, deleted: true });
        for (const page of Object.keys(p.wiki ?? {})) items.push({ externalId: `repo:${full}:wiki:${page}`, title: page, deleted: true });
      }
      return { items, cursor: { repos: next }, more: false };
    },
    async fetch(doc) {
      const id = parseGithubId(doc.externalId);
      if (!id) throw new ConnectorError("not a GitHub item");
      if (id.kind === "file") return { text: await githubRaw(env, id.full, id.rest, typeof doc.meta?.ref === "string" ? doc.meta.ref : null) };
      if (id.kind === "wiki") return { text: typeof doc.meta?.text === "string" ? doc.meta.text : (await wikiPage(id.full, id.rest)) ?? "" };
      const n = encodeURIComponent(id.rest);
      const i = await getJson<Issue>(env, `${GITHUB_API}/repos/${enc(id.full)}/issues/${n}`);
      const comments = await pages<{ body?: string; user?: { login: string } }>(env, `${GITHUB_API}/repos/${enc(id.full)}/issues/${n}/comments`);
      const lines = [`# ${i.title}`, "", `${id.kind === "pull" ? "Pull request" : "Issue"} #${i.number} · ${i.state}${i.user ? ` · by @${i.user.login}` : ""}`, "", i.body ?? ""];
      if (comments.length) { lines.push("", "## Comments", ""); for (const c of comments) lines.push(`@${c.user?.login ?? "ghost"}: ${c.body ?? ""}`, ""); }
      return { text: lines.join("\n").trim() };
    },
    async acl(doc) {
      const id = parseGithubId(doc.externalId);
      return id ? repoAcl(id.full) : { publicInOrg: false, users: [], groups: [] };
    },
    async recheck(doc) {
      const id = parseGithubId(doc.externalId);
      if (!id) return false;
      const r = await repo(id.full);
      if (!r) return false;
      return r.private ? null : true;
    },
    async bulkAcl() {
      const out: Array<{ prefix: string; acl: SourceAcl }> = [];
      for (const r of repoCache.size ? [...repoCache.values()] : await scope()) out.push({ prefix: `repo:${r.full_name}:`, acl: await repoAcl(r.full_name) });
      return out;
    },
    async watch({ url, secret }) {
      const hooks: Record<string, number> = {};
      const body = { name: "web", active: true, events: ["push", "issues", "issue_comment", "pull_request", "gollum", "repository", "member", "team_add"], config: { url, content_type: "json", secret, insecure_ssl: "0" } };
      for (const r of await scope()) {
        const base = `${GITHUB_API}/repos/${enc(r.full_name)}/hooks`;
        try { hooks[r.full_name] = (await getJson<{ id: number }>(env, base, { method: "POST", body: JSON.stringify(body) })).id; }
        catch (e) {
          if ((e as ConnectorError).status !== 422) throw e;
          const existing = (await getJson<Array<{ id: number; config?: { url?: string } }>>(env, base)).find((h) => h.config?.url === url);
          if (!existing) throw e;
          await getJson(env, `${base}/${existing.id}`, { method: "PATCH", body: JSON.stringify({ active: true, events: body.events, config: body.config }) });
          hooks[r.full_name] = existing.id;
        }
      }
      return { hooks };
    },
  };
}
