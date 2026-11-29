// Pure helpers behind "What Vixi knows" (Settings → What Vixi knows). Copied from packages/ui knowledge-tree-logic.ts
// (apps/mobile does not depend on @hermes/ui) plus a few phone-only bits. Path = position in the tree: "people/dana".
import type { ArchivedFact, Fact } from "@hermes/client";
import { trf } from "@/i18n";

export interface TreeNode { path: string; name: string; children: TreeNode[] }

/** The node at `path`, or null. */
export function findNode<T extends TreeNode>(tree: T[], path: string | null | undefined): T | null {
  if (!path) return null;
  for (const n of tree) {
    if (n.path === path) return n;
    if (path.startsWith(`${n.path}/`)) {
      const hit = findNode(n.children as T[], path);
      if (hit) return hit;
    }
  }
  for (const n of tree) {
    const hit = n.children.length ? findNode(n.children as T[], path) : null;
    if (hit) return hit;
  }
  return null;
}

/** Every path in the tree, depth first. */
export function allPaths(tree: TreeNode[]): string[] {
  const out: string[] = [];
  const walk = (ns: TreeNode[]) => { for (const n of ns) { out.push(n.path); walk(n.children); } };
  walk(tree);
  return out;
}

/** Keeps the nodes matching `keep` plus every ancestor branch they need ("Learned with you" filter). */
export function filterTree<T extends TreeNode>(tree: T[], keep: (n: T) => boolean): T[] {
  const out: T[] = [];
  for (const n of tree) {
    const kids = filterTree(n.children as T[], keep);
    if (keep(n) || kids.length) out.push({ ...n, children: kids });
  }
  return out;
}

/** Tidies a typed path: trims, lower-cases, spaces -> "-", no empty segments. "" when unusable. */
export function cleanPath(input: string): string {
  return input.split("/").map((s) => s.trim().toLowerCase().replace(/\s+/g, "-")).filter(Boolean).join("/");
}

/** True when `path` is `of` or sits under it (cannot move or merge a node into itself / its own subtree). */
export const isWithin = (path: string, of: string) => path === of || path.startsWith(`${of}/`);

export const RESET_WORD = "RESET";
export const resetConfirmed = (typed: string) => typed.trim() === RESET_WORD;

/** "vixi-memory-2026-10-29.md" from a content-disposition header, else a dated default. */
export function exportFileName(disposition: string | null | undefined, format: "md" | "json", now = new Date()): string {
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition ?? "");
  if (m?.[1]) return decodeURIComponent(m[1]);
  return `vixi-memory-${now.toISOString().slice(0, 10)}.${format}`;
}

/** The route param of `knows/memory/[...path]` back to a tree path ("people/dana"). */
export function pathFromParam(p: string | string[] | undefined): string {
  const parts = Array.isArray(p) ? p : p ? p.split("/") : [];
  return parts.map((s) => { try { return decodeURIComponent(s); } catch { return s; } }).filter(Boolean).join("/");
}

/** Where a fact came from, as a short line. */
export function factOrigin(f: Pick<Fact, "source">): string {
  if (f.source === "user") return "Added by you";
  if (f.source === "import") return "Imported";
  if (f.source) return "Learned in a chat";
  return "";
}

export const PRIVATE_HINT = "Only used when you ask about it. Never shown in shared chats.";

/** Local day as "YYYY-MM-DD" (what `until` is compared with). */
export function localDay(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** The small marks of a fact: Private, and Temporary with its day. Both off for an ordinary fact Vixi keeps
 *  (and for facts from an older Vixi that sends neither field). `past` = the day it was for is over. */
export function factMarks(f: Pick<Fact, "tier" | "sensitivity" | "until" | "expired">, today = localDay()): { private: boolean; temporary: string | null; past: boolean } {
  const past = !!f.expired || (!!f.until && f.until < today);
  const temporary = f.tier !== "short" ? null : !f.until ? "Temporary" : past ? `Temporary · was for ${f.until}` : `Temporary · until ${f.until}`;
  return { private: f.sensitivity === "sensitive", temporary, past: temporary !== null && past };
}

/** Why an archived fact left the memory, in plain words. */
export function archiveReason(a: Pick<ArchivedFact, "why" | "replaced_by">): string {
  if (a.why === "expired") return "No longer current";
  if (a.why === "replaced") return a.replaced_by ? `Replaced by: ${a.replaced_by}` : "Replaced by a newer fact";
  if (a.why === "merged") return a.replaced_by ? `Merged into: ${a.replaced_by}` : "Merged with a duplicate";
  if (a.why === "project") return "From a finished project";
  if (a.why === "review") return a.replaced_by ? trf("Corrected in a memory review: {text}", { text: a.replaced_by }) : "Removed in a memory review";
  return "";
}

/** What restore / delete take: the row's id, or its exact text for old rows without one. */
export const archiveKey = (a: Pick<ArchivedFact, "id" | "text">) => a.id || a.text;

/** "3 facts" / "1 fact". */
export const factCount = (n: number) => `${n} ${n === 1 ? "fact" : "facts"}`;

/** Options for a "move to" picker: every place except the node itself and (for nodes) its own subtree. */
export function moveTargets(paths: string[], from: string, kind: "fact" | "node" | "merge"): string[] {
  if (kind === "fact") return paths.filter((p) => p !== from);
  if (kind === "node") return paths.filter((p) => !isWithin(p, from));
  return paths.filter((p) => !isWithin(p, from) && !isWithin(from, p));
}

/** Picker rows matching what was typed (substring, case-insensitive), at most `max`. */
export function matchPaths(options: string[], q: string, max = 60): string[] {
  const needle = q.trim().toLowerCase();
  return options.filter((p) => !needle || p.includes(needle)).slice(0, max);
}

const enc = (path: string) => path.split("/").map(encodeURIComponent).join("/");
/** Drill-down routes (expo-router catch-all `[...path]`). */
export const memoryRoute = (path: string) => `/knows/memory/${enc(path)}`;
export const skillRoute = (path: string, learnedOnly = false) => `/knows/skills/${enc(path)}${learnedOnly ? "?learned=1" : ""}`;
