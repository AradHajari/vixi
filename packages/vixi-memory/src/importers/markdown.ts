import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { MAX_MEMORY_TEXT } from "../core/store.ts";

const MIN_CHARS = 12;
const MIN_WORDS = 3;
const MAX_IMPORT_BYTES = 1_000_000;

export const stripFrontmatter = (text: string): string =>
  text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");

const FENCE = /^\s*(```|~~~)/;
const LIST_MARKER = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
const LINK_ONLY = /^(?:(?:\[[^\]]*\]\([^)]*\)|<?https?:\/\/\S+>?|@\S+)[\s,;|]*)+$/;
const IMPORT_TOKEN = /(?:^|\s)@((?:~\/|\.{1,2}\/|\/)?[\w.-][\w./-]*)/g;

const readSmall = (path: string): string | undefined => {
  try {
    const stat = NodeFS.statSync(path);
    if (!stat.isFile() || stat.size > MAX_IMPORT_BYTES) return undefined;
    return NodeFS.readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const resolveImport = (reference: string, baseDir: string, home: string): string =>
  reference.startsWith("~/")
    ? NodePath.join(home, reference.slice(2))
    : NodePath.resolve(baseDir, reference);

/**
 * Expands CLAUDE.md `@path` imports one level deep (imports inside imported files stay as
 * text). References inside code fences are left alone, as Claude Code does.
 */
export const expandImports = (text: string, file: string, home: string): string => {
  const baseDir = NodePath.dirname(file);
  let inFence = false;
  const out: Array<string> = [];
  for (const line of text.split(/\r?\n/)) {
    if (FENCE.test(line)) inFence = !inFence;
    out.push(line);
    if (inFence) continue;
    for (const match of line.replace(/`[^`]*`/g, "").matchAll(IMPORT_TOKEN)) {
      const target = resolveImport(match[1]!, baseDir, home);
      if (target === file) continue;
      const imported = readSmall(target);
      if (imported !== undefined) out.push("", stripFrontmatter(imported), "");
    }
  }
  return out.join("\n");
};

const cleanInline = (text: string): string =>
  text
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, "$1$2")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

const isStatement = (text: string): boolean =>
  text.length >= MIN_CHARS &&
  text.length <= MAX_MEMORY_TEXT &&
  text.split(" ").length >= MIN_WORDS &&
  !text.endsWith(":") &&
  !LINK_ONLY.test(text) &&
  /\p{L}/u.test(text);

const statementsOf = (block: string): ReadonlyArray<string> => {
  const text = cleanInline(block);
  if (text.length <= MAX_MEMORY_TEXT) return isStatement(text) ? [text] : [];
  return text.split(/(?<=[.!?])\s+/).filter(isStatement);
};

/**
 * One candidate per bullet or paragraph (wrapped lines joined). Headings, tables, HTML, code
 * blocks, link-only lines and fragments are dropped; long paragraphs are split into sentences.
 */
export const extractRules = (markdown: string): ReadonlyArray<string> => {
  const blocks: Array<string> = [];
  let current: string | undefined;
  let inFence = false;
  const flush = () => {
    if (current !== undefined) blocks.push(current);
    current = undefined;
  };
  for (const raw of stripFrontmatter(markdown).split(/\r?\n/)) {
    if (FENCE.test(raw)) {
      flush();
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const line = raw.trim().replace(/^(?:>\s?)+/, "");
    if (
      line === "" ||
      line.startsWith("#") ||
      line.startsWith("|") ||
      line.startsWith("<") ||
      LINK_ONLY.test(line) ||
      /^(?:[-*_=]\s*){3,}$/.test(line)
    ) {
      flush();
      continue;
    }
    if (LIST_MARKER.test(line)) {
      flush();
      current = line.replace(LIST_MARKER, "");
    } else {
      current = current === undefined ? line : `${current} ${line}`;
    }
  }
  flush();
  const seen = new Set<string>();
  return blocks
    .flatMap(statementsOf)
    .filter((text) => !seen.has(text.toLowerCase()) && seen.add(text.toLowerCase()));
};
