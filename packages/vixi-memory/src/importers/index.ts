/**
 * One-shot importers from other agents' instruction files and memory exports, and a one-way
 * Obsidian mirror. Imports go through `MemoryStore.remember`, so the secret scrubber, length
 * limit and novelty gate apply exactly as they do to anything else.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { MemoryKind } from "../core/ops.ts";
import { repoForCwd } from "../core/scope.ts";
import { containsSecret } from "../core/scrub.ts";
import { MAX_MEMORY_TEXT, MemoryInputError, type MemoryStore } from "../core/store.ts";
import { jaccard, trigrams } from "../core/views.ts";
import { expandImports, extractRules } from "./markdown.ts";

export { extractRules } from "./markdown.ts";
export { MIRROR_MANIFEST, mirrorVault, type VaultSource } from "./vault.ts";

export type ImportSource = "claude-md" | "agents-md" | "cursor-rules" | "mem0" | "chatgpt";

export interface ImportCandidate {
  readonly statement: string;
  readonly kind: MemoryKind;
  readonly source: ImportSource;
  readonly path: string;
  /** Full scope id (`repo:…`) for project files; personal when absent. */
  readonly scope?: string | undefined;
}

export interface ImportCounts {
  readonly added: number;
  readonly reinforced: number;
  readonly skipped: number;
}

const isFile = (path: string) => {
  try {
    return NodeFS.statSync(path).isFile();
  } catch {
    return false;
  }
};

const listMdc = (dir: string): ReadonlyArray<string> => {
  try {
    return NodeFS.readdirSync(dir)
      .filter((name) => name.endsWith(".mdc"))
      .sort()
      .map((name) => NodePath.join(dir, name))
      .filter(isFile);
  } catch {
    return [];
  }
};

/**
 * Existence checks only, confined to `home` and `cwd`: nothing is read. A repo's own docs are
 * left out by default, because agents already load them from git.
 */
export const detectImportSources = (options: {
  readonly home: string;
  readonly cwd?: string | undefined;
  readonly includeRepoDocs?: boolean | undefined;
}): ReadonlyArray<{ readonly source: ImportSource; readonly path: string }> => {
  const found: Array<{ source: ImportSource; path: string }> = [];
  const add = (source: ImportSource, path: string) => {
    if (isFile(path) && !found.some((entry) => entry.path === path)) found.push({ source, path });
  };
  add("claude-md", NodePath.join(options.home, ".claude", "CLAUDE.md"));
  add("agents-md", NodePath.join(options.home, ".codex", "AGENTS.md"));
  const cwd = options.cwd;
  if (
    options.includeRepoDocs === true &&
    cwd !== undefined &&
    NodePath.resolve(cwd) !== NodePath.resolve(options.home)
  ) {
    add("claude-md", NodePath.join(cwd, "CLAUDE.md"));
    add("claude-md", NodePath.join(cwd, ".claude", "CLAUDE.md"));
    add("agents-md", NodePath.join(cwd, "AGENTS.md"));
    add("cursor-rules", NodePath.join(cwd, ".cursorrules"));
    for (const path of listMdc(NodePath.join(cwd, ".cursor", "rules"))) add("cursor-rules", path);
  }
  return found;
};

const PREFERENCE = /\b(prefers?|preferred|likes?|favou?rite|rather)\b/i;

const ruleKind = (text: string): MemoryKind => (PREFERENCE.test(text) ? "preference" : "rule");
const memoryKind = (text: string): MemoryKind => (PREFERENCE.test(text) ? "preference" : "fact");

/** Files under the user's own agent config dirs are personal; anything in a git repo is repo-scoped. */
const scopeOfFile = (path: string): string | undefined => {
  const home = NodeOS.homedir();
  const personalDirs = [".claude", ".codex", ".cursor"].map((dir) => NodePath.join(home, dir));
  if (personalDirs.some((dir) => path.startsWith(`${dir}${NodePath.sep}`))) return undefined;
  return repoForCwd(NodePath.dirname(path))?.id;
};

const textOf = (entry: unknown): string | undefined => {
  if (typeof entry === "string") return entry;
  if (typeof entry !== "object" || entry === null) return undefined;
  for (const key of ["memory", "content", "text"] as const) {
    const value = (entry as Record<string, unknown>)[key];
    if (typeof value === "string") return value;
  }
  return undefined;
};

/** mem0 exports and ChatGPT saved memories: a list, or `{results|memories: [...]}`. */
export const extractMemoryTexts = (json: unknown): ReadonlyArray<string> => {
  const list = Array.isArray(json)
    ? json
    : typeof json === "object" && json !== null
      ? ((json as Record<string, unknown>).results ?? (json as Record<string, unknown>).memories)
      : undefined;
  if (!Array.isArray(list)) {
    throw new Error("Expected a list of memories or an object with `results` or `memories`.");
  }
  return list.flatMap((entry) => {
    const text = textOf(entry)?.replace(/\s+/g, " ").trim();
    return text === undefined || text === "" ? [] : [text];
  });
};

export const parseImportFile = async (
  source: ImportSource,
  path: string,
): Promise<ReadonlyArray<ImportCandidate>> => {
  const raw = await NodeFS.promises.readFile(path, "utf8");
  if (source === "mem0" || source === "chatgpt") {
    return extractMemoryTexts(JSON.parse(raw)).map((statement) => ({
      statement,
      kind: memoryKind(statement),
      source,
      path,
    }));
  }
  const text = source === "claude-md" ? expandImports(raw, path, NodeOS.homedir()) : raw;
  const scope = scopeOfFile(path);
  return extractRules(text).map((statement) => ({
    statement,
    kind: ruleKind(statement),
    source,
    path,
    ...(scope === undefined ? {} : { scope }),
  }));
};

const NOVELTY_JACCARD = 0.8;

/** Read-only approximation of the store's novelty gate, for dry runs. */
const knownAlready = (store: MemoryStore, statement: string, scope: string): boolean => {
  const grams = trigrams(statement);
  return store
    .list({ query: statement, scope, limit: 20 })
    .items.some((item) => jaccard(grams, trigrams(item.text)) >= NOVELTY_JACCARD);
};

/**
 * Remembers each candidate with origin `import`. A candidate the novelty gate merges into an
 * existing memory counts as reinforced; secrets, empty and over-long statements are skipped.
 * `dryRun` writes nothing and estimates the same counts.
 */
export const importCandidates = (
  store: MemoryStore,
  candidates: ReadonlyArray<ImportCandidate>,
  options: { readonly dryRun?: boolean | undefined } = {},
): ImportCounts => {
  let added = 0;
  let reinforced = 0;
  let skipped = 0;
  const planned: Array<{ readonly scope: string; readonly grams: ReadonlySet<string> }> = [];
  for (const candidate of candidates) {
    const scope = candidate.scope ?? "personal";
    if (options.dryRun === true) {
      const text = candidate.statement.replace(/\s+/g, " ").trim();
      const grams = trigrams(text);
      if (text === "" || text.length > MAX_MEMORY_TEXT || containsSecret(text)) skipped += 1;
      else if (
        planned.some(
          (entry) => entry.scope === scope && jaccard(grams, entry.grams) >= NOVELTY_JACCARD,
        ) ||
        knownAlready(store, text, scope)
      ) {
        reinforced += 1;
      } else {
        added += 1;
        planned.push({ scope, grams });
      }
      continue;
    }
    try {
      const result = store.remember(
        { statement: candidate.statement, origin: "import", kind: candidate.kind, scope },
        scope.startsWith("repo:") ? { repo: scope } : {},
        { sourceKind: "import", provider: candidate.source },
      );
      if (result.status === "reinforced") reinforced += 1;
      else if (result.status === "rejected") skipped += 1;
      else added += 1;
    } catch (error) {
      if (!(error instanceof MemoryInputError)) throw error;
      skipped += 1;
    }
  }
  return { added, reinforced, skipped };
};
