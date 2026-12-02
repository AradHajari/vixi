// GitHub for the software factory: the person's existing GitHub connection (Connections > GitHub, OAuth) used for
// repos (list, search, create), branches, pull requests (create, view, merge, review comments), issues and CI status.
// The git operations themselves (clone, branch, commit, push) run on the computer (hermes_node git_ops / projects.clone):
// the token is handed over once as an http.extraHeader and never stored or logged. Works for a paired computer and the cloud
// computer alike, because every call here is REST.
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../context";
import { connections } from "../db/schema";
import { HttpError, invalid, upstream } from "../lib/errors";

const API = process.env.GITHUB_API_URL || "https://api.github.com"; // GITHUB_API_URL: a mock GitHub for local QA only
const NAME = /^(?!\.\.?$)[\w.-]{1,100}$/; // "." and ".." would walk to another API path

export async function githubToken(ctx: Ctx, userId: string): Promise<string> {
  const [row] = await ctx.db.select({ v: connections.vaultItemId, s: connections.state }).from(connections)
    .where(and(eq(connections.userId, userId), eq(connections.connectionId, "github")));
  const item = row?.v && row.s === "connected" ? await ctx.vault.get(userId, row.v, { kinds: ["user"] }).catch(() => null) : null;
  const t = item?.values?.access_token;
  if (typeof t !== "string" || !t) throw new HttpError(409, "not_linked", "Connect GitHub first (Connections > GitHub).");
  return t;
}

export async function gh<T = unknown>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${API}${path}`, {
    method, signal: AbortSignal.timeout(20_000), body: body === undefined ? undefined : JSON.stringify(body),
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "VixiAI", ...(body === undefined ? {} : { "content-type": "application/json" }) },
  });
  if (r.status === 204) return undefined as T;
  const j = (await r.json().catch(() => ({}))) as { message?: string };
  if (r.ok) return j as T;
  if (r.status === 401) throw new HttpError(409, "reauth_required", "GitHub needs you to reconnect (Connections > GitHub).");
  if (r.status === 403 || r.status === 404) throw new HttpError(r.status, r.status === 403 ? "forbidden" : "not_found", `GitHub said no: ${j.message ?? r.status}. If this is a private repo, reconnect GitHub and allow repo access.`);
  if (r.status === 422 || r.status === 405 || r.status === 409) throw invalid(`GitHub: ${j.message ?? r.status}`);
  throw upstream(`GitHub is not answering (${r.status}). Try again in a minute.`);
}

export function repoRef(owner: string, repo: string): string {
  if (!NAME.test(owner) || !NAME.test(repo)) throw invalid("Not a valid repository name");
  return `/repos/${owner}/${repo}`;
}

/** https://github.com/o/r(.git) or o/r -> {owner, repo}; null for anything else (only github.com is cloned with this token). */
export function parseRepoUrl(url: string): { owner: string; repo: string } | null {
  const m = /^(?:https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m && NAME.test(m[1]!) && NAME.test(m[2]!) ? { owner: m[1]!, repo: m[2]! } : null;
}

export interface RepoLite { fullName: string; private: boolean; defaultBranch: string; cloneUrl: string; htmlUrl: string; description: string | null; updatedAt: string; permissions: { push: boolean } }
const lite = (r: any): RepoLite => ({ fullName: r.full_name, private: !!r.private, defaultBranch: r.default_branch, cloneUrl: r.clone_url, htmlUrl: r.html_url, description: r.description ?? null, updatedAt: r.pushed_at ?? r.updated_at, permissions: { push: !!r.permissions?.push } });

export async function listRepos(token: string, q?: string, page = 1): Promise<RepoLite[]> {
  if (q && q.trim()) {   // the person's own list filtered here: GitHub's search index lags and misses org repos
    const needle = q.trim().toLowerCase(), out: RepoLite[] = [];
    for (let p = 1; p <= 5 && out.length < 30; p++) {
      const rows = (await gh<unknown[]>(token, "GET", `/user/repos?sort=pushed&per_page=100&page=${p}&affiliation=owner,collaborator,organization_member`)).map(lite);
      out.push(...rows.filter((r) => r.fullName.toLowerCase().includes(needle) || (r.description ?? "").toLowerCase().includes(needle)));
      if (rows.length < 100) break;
    }
    return out.slice(0, 30);
  }
  return (await gh<unknown[]>(token, "GET", `/user/repos?sort=pushed&per_page=50&page=${page}&affiliation=owner,collaborator,organization_member`)).map(lite);
}

export const createRepo = async (token: string, b: { name: string; private?: boolean; description?: string }) =>
  lite(await gh(token, "POST", "/user/repos", { name: b.name, private: b.private !== false, description: b.description, auto_init: false }));

export const listBranches = async (token: string, o: string, r: string) =>
  (await gh<{ name: string; protected: boolean; commit: { sha: string } }[]>(token, "GET", `${repoRef(o, r)}/branches?per_page=100`)).map((b) => ({ name: b.name, protected: b.protected, sha: b.commit.sha }));

/** Branch on GitHub from another branch's tip (the computer's own `git branch` is the usual route; this serves the web-only case). */
export async function createBranch(token: string, o: string, r: string, name: string, from: string) {
  if (from.split("/").some((p) => p === "." || p === "..")) throw invalid("Not a valid branch name");
  const base = await gh<{ object: { sha: string } }>(token, "GET", `${repoRef(o, r)}/git/ref/heads/${from.split("/").map(encodeURIComponent).join("/")}`);
  await gh(token, "POST", `${repoRef(o, r)}/git/refs`, { ref: `refs/heads/${name}`, sha: base.object.sha });
  return { name, sha: base.object.sha };
}

const pr = (p: any) => ({ number: p.number, title: p.title, body: p.body ?? null, state: p.merged_at ? "merged" : p.state, draft: !!p.draft, url: p.html_url, head: p.head?.ref, base: p.base?.ref, headSha: p.head?.sha, author: p.user?.login, mergeable: p.mergeable ?? null, additions: p.additions, deletions: p.deletions, changedFiles: p.changed_files, updatedAt: p.updated_at });
export const createPr = async (t: string, o: string, r: string, b: { title: string; head: string; base: string; body?: string; draft?: boolean }) => pr(await gh(t, "POST", `${repoRef(o, r)}/pulls`, b));
export const getPr = async (t: string, o: string, r: string, n: number) => pr(await gh(t, "GET", `${repoRef(o, r)}/pulls/${n}`));
export const listPrs = async (t: string, o: string, r: string, state = "open") => (await gh<unknown[]>(t, "GET", `${repoRef(o, r)}/pulls?state=${state === "closed" ? "closed" : state === "all" ? "all" : "open"}&per_page=30`)).map(pr);
export const mergePr = async (t: string, o: string, r: string, n: number, method: "merge" | "squash" | "rebase" = "squash") => gh<{ merged: boolean; sha: string; message: string }>(t, "PUT", `${repoRef(o, r)}/pulls/${n}/merge`, { merge_method: method });
export const prComments = async (t: string, o: string, r: string, n: number) => {
  const [rev, conv] = await Promise.all([gh<any[]>(t, "GET", `${repoRef(o, r)}/pulls/${n}/comments?per_page=100`), gh<any[]>(t, "GET", `${repoRef(o, r)}/issues/${n}/comments?per_page=100`)]);
  return { review: rev.map((c) => ({ id: c.id, path: c.path, line: c.line ?? c.original_line ?? null, body: c.body, author: c.user?.login, url: c.html_url, at: c.created_at })), conversation: conv.map((c) => ({ id: c.id, body: c.body, author: c.user?.login, url: c.html_url, at: c.created_at })) };
};
export const addPrComment = async (t: string, o: string, r: string, n: number, body: string) => { const c = await gh<any>(t, "POST", `${repoRef(o, r)}/issues/${n}/comments`, { body }); return { id: c.id, url: c.html_url }; };
export const listIssues = async (t: string, o: string, r: string, state = "open") =>
  (await gh<any[]>(t, "GET", `${repoRef(o, r)}/issues?state=${state === "closed" ? "closed" : state === "all" ? "all" : "open"}&per_page=30`)).filter((i) => !i.pull_request).map((i) => ({ number: i.number, title: i.title, state: i.state, url: i.html_url, author: i.user?.login, labels: (i.labels ?? []).map((l: any) => l.name), updatedAt: i.updated_at }));
export const createIssue = async (t: string, o: string, r: string, b: { title: string; body?: string }) => { const i = await gh<any>(t, "POST", `${repoRef(o, r)}/issues`, b); return { number: i.number, url: i.html_url }; };

/** CI for a commit/branch: check runs + legacy statuses folded into one verdict. */
export async function ciStatus(token: string, o: string, r: string, ref: string) {
  const p = `${repoRef(o, r)}/commits/${ref.split("/").map(encodeURIComponent).join("/")}`;
  const [runs, st] = await Promise.all([gh<{ check_runs: any[] }>(token, "GET", `${p}/check-runs?per_page=100`), gh<{ state: string; statuses: any[] }>(token, "GET", `${p}/status`)]);
  const checks = [...runs.check_runs.map((c) => ({ name: c.name, state: c.status !== "completed" ? "pending" : c.conclusion === "success" || c.conclusion === "skipped" || c.conclusion === "neutral" ? "success" : "failure", url: c.html_url })),
    ...st.statuses.map((s) => ({ name: s.context, state: s.state === "success" ? "success" : s.state === "pending" ? "pending" : "failure", url: s.target_url }))];
  const state = !checks.length ? "none" : checks.some((c) => c.state === "failure") ? "failure" : checks.some((c) => c.state === "pending") ? "pending" : "success";
  return { state, checks };
}

/** Registered with projects.setCloneProvider: resolves the person's GitHub connection to a one-shot clone credential. */
export async function githubCloneCredential(ctx: Ctx, userId: string, req: { url: string }): Promise<{ cloneUrl: string; authHeader?: string }> {
  const ref = parseRepoUrl(req.url);
  if (!ref) throw invalid("Only github.com repositories can be imported with your GitHub connection.");
  const cloneUrl = `https://github.com/${ref.owner}/${ref.repo}.git`;
  const token = await githubToken(ctx, userId).catch(() => null);
  return token ? { cloneUrl, authHeader: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` } : { cloneUrl };
}
