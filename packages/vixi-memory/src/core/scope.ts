/**
 * Scope identity and the lattice thread ⊂ repo ⊂ project ⊂ personal ⊂ global.
 * The repository is read from `.git` on disk with no subprocess (this runs on every turn), and
 * remotes are normalized so every worktree of one repository shares its memory.
 * Ported from vixi/reference-plugins/vixi_scoped/scopes.py.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export type ScopeKind = "thread" | "repo" | "project" | "personal" | "global";

export const PERSONAL_SCOPE = "personal";
export const GLOBAL_SCOPE = "global";

const SLUG = /[^a-z0-9._/@+-]+/g;

export const slugify = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(SLUG, "-")
    .replace(/^[-/]+|[-/]+$/g, "")
    .slice(0, 96);

export const scopeId = (kind: "thread" | "repo" | "project", slug: string): string =>
  `${kind}:${kind === "repo" ? slugify(slug) : slug}`;

export const scopeKind = (scope: string): ScopeKind | undefined => {
  if (scope === PERSONAL_SCOPE) return "personal";
  if (scope === GLOBAL_SCOPE) return "global";
  const head = scope.slice(0, scope.indexOf(":"));
  return head === "thread" || head === "repo" || head === "project" ? head : undefined;
};

/** `git@github.com:Owner/Repo.git` / `https://user@github.com/owner/repo` → `github.com/owner/repo`. */
export const normalizeRemote = (input: string): string => {
  let url = input.trim();
  if (url === "") return "";
  url = url.replace(/^[a-z+]+:\/\//i, "");
  const head = url.split("/", 1)[0] ?? "";
  if (head.includes("@")) url = url.slice(url.indexOf("@") + 1);
  const host = url.split("/", 1)[0] ?? "";
  if (host.includes(":")) {
    const colon = url.indexOf(":");
    const hostName = url.slice(0, colon);
    const path = url.slice(colon + 1);
    const first = path.split("/", 1)[0] ?? "";
    url = /^\d+$/.test(first)
      ? `${hostName}/${path.includes("/") ? path.slice(path.indexOf("/") + 1) : ""}`
      : `${hostName}/${path}`;
  }
  return url
    .replace(/\/+$/, "")
    .replace(/\.git\/?$/, "")
    .toLowerCase();
};

const isDirectory = (path: string) => {
  try {
    return NodeFS.statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const isFile = (path: string) => {
  try {
    return NodeFS.statSync(path).isFile();
  } catch {
    return false;
  }
};

const readText = (path: string): string | undefined => {
  try {
    return NodeFS.readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/** The directory holding `config`: `.git` itself, or a worktree's common dir. */
const gitDir = (root: string): string | undefined => {
  const dot = NodePath.join(root, ".git");
  if (isDirectory(dot)) return dot;
  if (!isFile(dot)) return undefined;
  const line = readText(dot)?.trim();
  if (line === undefined || !line.startsWith("gitdir:")) return undefined;
  const raw = line.slice("gitdir:".length).trim();
  const target = NodePath.isAbsolute(raw) ? raw : NodePath.resolve(root, raw);
  const common = readText(NodePath.join(target, "commondir"))?.trim();
  return common === undefined ? target : NodePath.resolve(target, common);
};

const REMOTE_URL = /^\s*url\s*=\s*(\S+)\s*$/;

const remotesOf = (config: string): Map<string, string> => {
  const remotes = new Map<string, string>();
  let section = "";
  for (const line of config.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      section = trimmed;
      continue;
    }
    if (!section.startsWith("[remote ")) continue;
    const match = REMOTE_URL.exec(line);
    if (match?.[1] !== undefined && !remotes.has(section)) {
      remotes.set(section, normalizeRemote(match[1]));
    }
  }
  return remotes;
};

export interface RepoInfo {
  readonly root: string;
  readonly remote: string;
  readonly name: string;
  /** `repo:<host/owner/name>` with a remote, `repo:<dirname>` without. */
  readonly id: string;
}

const repoCache = new Map<string, RepoInfo | null>();
const REPO_CACHE_LIMIT = 256;

const findRepo = (start: string): RepoInfo | null => {
  let candidate = start;
  for (;;) {
    const dir = gitDir(candidate);
    if (dir !== undefined) {
      const remotes = remotesOf(readText(NodePath.join(dir, "config")) ?? "");
      const remote = remotes.get('[remote "origin"]') ?? remotes.values().next().value ?? "";
      const name =
        remote === "" ? NodePath.basename(candidate) : (remote.split("/").pop() ?? remote);
      return { root: candidate, remote, name, id: scopeId("repo", remote || name) };
    }
    const parent = NodePath.dirname(candidate);
    if (parent === candidate) return null;
    candidate = parent;
  }
};

export const repoForCwd = (cwd: string | undefined | null): RepoInfo | undefined => {
  if (cwd === undefined || cwd === null || cwd === "") return undefined;
  let resolved: string;
  try {
    resolved = NodeFS.realpathSync(NodePath.resolve(cwd));
  } catch {
    resolved = NodePath.resolve(cwd);
  }
  if (resolved === "/" || resolved === NodeOS.homedir()) return undefined;
  const cached = repoCache.get(resolved);
  if (cached !== undefined) return cached ?? undefined;
  const found = findRepo(resolved);
  if (repoCache.size >= REPO_CACHE_LIMIT) repoCache.clear();
  repoCache.set(resolved, found);
  return found ?? undefined;
};

export const clearRepoCache = () => repoCache.clear();

/** Where a turn runs. Missing levels simply aren't in the chain. */
export interface ScopeContext {
  readonly threadId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly cwd?: string | undefined;
  /** Precomputed repo scope; resolved from `cwd` when absent. */
  readonly repo?: string | undefined;
}

export interface ScopeChain {
  readonly thread?: string;
  readonly repo?: string;
  readonly project?: string;
}

export const scopeChain = (context: ScopeContext): ScopeChain => {
  const repo = context.repo ?? repoForCwd(context.cwd)?.id;
  return {
    ...(context.threadId ? { thread: scopeId("thread", context.threadId) } : {}),
    ...(repo ? { repo } : {}),
    ...(context.projectId ? { project: scopeId("project", context.projectId) } : {}),
  };
};

/**
 * 1.0 inside the active chain, 0.7 for personal/global, 0.0 for any other thread, repo or
 * project. Siblings are a hard exclusion, never merely ranked lower.
 */
export const scopeFactor = (scope: string, chain: ScopeChain): number => {
  if (scope === PERSONAL_SCOPE || scope === GLOBAL_SCOPE) return 0.7;
  if (scope === chain.thread || scope === chain.repo || scope === chain.project) return 1.0;
  return 0.0;
};

/** Every scope `scopeFactor` ranks above zero, for filtering in SQL before a LIMIT. */
export const visibleScopes = (chain: ScopeChain): ReadonlyArray<string> =>
  [PERSONAL_SCOPE, GLOBAL_SCOPE, chain.thread, chain.repo, chain.project].filter(
    (scope) => scope !== undefined,
  );

/** Resolves what an agent or person writes ("repo", "personal", "repo:github.com/a/b") to an id. */
export const resolveScope = (
  requested: string | undefined,
  chain: ScopeChain,
  fallback: "repo" | "personal",
): string => {
  const pick = (kind: string | undefined): string | undefined => {
    switch (kind) {
      case "thread":
        return chain.thread;
      case "repo":
        return chain.repo;
      case "project":
        return chain.project;
      case "personal":
        return PERSONAL_SCOPE;
      case "global":
        return GLOBAL_SCOPE;
      default:
        return undefined;
    }
  };
  if (requested !== undefined && requested.includes(":") && scopeKind(requested) !== undefined) {
    return requested;
  }
  return (
    pick(requested) ??
    pick(fallback) ??
    (fallback === "repo" ? (chain.project ?? PERSONAL_SCOPE) : PERSONAL_SCOPE)
  );
};
