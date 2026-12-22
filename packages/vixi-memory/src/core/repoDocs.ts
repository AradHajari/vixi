/** The instructions and README agents already read each session, split into comparable passages. */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { repoForCwd } from "./scope.ts";

const DOC_FILES = ["AGENTS.md", "CLAUDE.md", "README.md", "README", ".cursorrules"];
const RULES_DIR = NodePath.join(".cursor", "rules");
const BYTE_LIMIT = 256 * 1024;
/** Longer blocks are compared sentence by sentence only. */
const BLOCK_LIMIT = 600;
const CACHE_LIMIT = 32;

interface CachedDocs {
  readonly signature: string;
  readonly passages: ReadonlyArray<string>;
}
const cache = new Map<string, CachedDocs>();

const docFiles = (root: string) => {
  let rules: ReadonlyArray<string> = [];
  try {
    rules = NodeFS.readdirSync(NodePath.join(root, RULES_DIR))
      .filter((name) => /\.mdc?$/.test(name))
      .sort()
      .map((name) => NodePath.join(RULES_DIR, name));
  } catch {}
  return [...DOC_FILES, ...rules].flatMap((name) => {
    const path = NodePath.join(root, name);
    const stat = NodeFS.statSync(path, { throwIfNoEntry: false });
    return stat?.isFile() === true ? [{ path, mtime: stat.mtimeMs, size: stat.size }] : [];
  });
};

const readHead = (path: string, bytes: number) => {
  const file = NodeFS.openSync(path, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    return buffer.toString("utf8", 0, NodeFS.readSync(file, buffer, 0, bytes, 0));
  } finally {
    NodeFS.closeSync(file);
  }
};

/** Blocks (paragraphs and list items, soft wraps joined) and each of their sentences. */
export const splitPassages = (markdown: string): ReadonlyArray<string> => {
  const blocks = markdown
    .split(/\n\s*\n|\n(?=\s*(?:[-*+]|\d+\.)\s)/)
    .map((block) =>
      block
        .replace(/^\s*(?:[-*+]|\d+\.|#+|>)\s+/, "")
        .replace(/[`*_]/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((block) => block !== "");
  return [
    ...new Set(
      blocks.flatMap((block) => [
        ...(block.length <= BLOCK_LIMIT ? [block] : []),
        ...block.split(/(?<=[.!?])\s+/),
      ]),
    ),
  ];
};

/** Re-read only when a file's mtime or size changes. Empty outside a repository. */
export const repoDocPassages = (cwd: string | undefined): ReadonlyArray<string> => {
  const root = repoForCwd(cwd)?.root;
  if (root === undefined) return [];
  const files = docFiles(root);
  const signature = files.map((file) => `${file.path}:${file.mtime}:${file.size}`).join("|");
  const cached = cache.get(root);
  if (cached?.signature === signature) return cached.passages;
  let budget = BYTE_LIMIT;
  const passages: Array<string> = [];
  for (const file of files) {
    if (budget <= 0) break;
    const bytes = Math.min(budget, file.size);
    budget -= bytes;
    try {
      passages.push(...splitPassages(readHead(file.path, bytes)));
    } catch {}
  }
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(root, { signature, passages });
  return passages;
};
