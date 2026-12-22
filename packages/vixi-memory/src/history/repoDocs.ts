// oxlint-disable effecttsgo/node-builtin-import -- standalone module with no Effect runtime, like the package's CLI and core
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { extractRules } from "../importers/markdown.ts";

const DOCS = ["AGENTS.md", "CLAUDE.md", "README.md", ".cursorrules"];
const RULES_DIR = NodePath.join(".cursor", "rules");
const MAX_BYTES = 256 * 1024;

const passages = (root: string): ReadonlyArray<string> => {
  let budget = MAX_BYTES;
  let rules: ReadonlyArray<string> = [];
  try {
    rules = NodeFS.readdirSync(NodePath.join(root, RULES_DIR)).map((name) =>
      NodePath.join(RULES_DIR, name),
    );
  } catch {}
  return [...DOCS, ...rules].flatMap((name) => {
    try {
      const text = NodeFS.readFileSync(NodePath.join(root, name), "utf8").slice(0, budget);
      budget -= text.length;
      return extractRules(text);
    } catch {
      return [];
    }
  });
};

/** Passages of a repo's own agent docs, read once per batch: agents get those from git already. */
export const createRepoDocs = () => {
  const cache = new Map<string, ReadonlyArray<string>>();
  return (root: string): ReadonlyArray<string> => {
    const known = cache.get(root);
    if (known !== undefined) return known;
    const found = passages(root);
    cache.set(root, found);
    return found;
  };
};
