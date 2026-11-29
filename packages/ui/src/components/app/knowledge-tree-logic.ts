// Pure helpers behind the "What Vixi knows" trees (memory and skills share them). Path = position: "people/dana".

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
  // Paths normally nest by prefix; fall back to a full walk for trees that don't.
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

/**
 * Keeps the nodes matching `keep` plus every ancestor branch they need, nothing else ("Learned with you" filter).
 * A kept node keeps only its kept descendants.
 */
export function filterTree<T extends TreeNode>(tree: T[], keep: (n: T) => boolean): T[] {
  const out: T[] = [];
  for (const n of tree) {
    const kids = filterTree(n.children as T[], keep);
    if (keep(n) || kids.length) out.push({ ...n, children: kids });
  }
  return out;
}

/**
 * A branch laid out as one section: the nodes under `root` (itself first, depth first) that have something to show.
 * Folder-only nodes below the root are skipped; their children carry the folder in their `crumb` ("projects / atlas").
 */
export interface Block<T> { node: T; crumb: string }
export function sectionBlocks<T extends TreeNode>(root: T, hasContent: (n: T) => boolean): Block<T>[] {
  const out: Block<T>[] = [{ node: root, crumb: "" }];
  const walk = (ns: T[]) => {
    for (const n of ns) {
      if (hasContent(n)) out.push({ node: n, crumb: n.path.slice(root.path.length + 1).split("/").join(" / ") });
      walk(n.children as T[]);
    }
  };
  walk(root.children as T[]);
  return out;
}

/** What the memory API adds to a fact on newer instances (older ones omit all of it). */
export interface FactMeta { tier?: "short" | "long"; sensitivity?: "normal" | "personal" | "sensitive"; mention_count?: number }

/**
 * The memory tree narrowed to search hits: only nodes with a hit stay (plus the branches above them), and a node keeps
 * only the facts that were hit (all of them when the hit was its summary). `count` becomes the facts left under it.
 */
export function narrowToHits<T extends TreeNode & { facts: Array<{ text: string }>; count: number }>(tree: T[], hits: Array<{ path: string; text: string }>): T[] {
  const byPath = new Map<string, Set<string>>();
  for (const h of hits) byPath.set(h.path, (byPath.get(h.path) ?? new Set()).add(h.text));
  const walk = (ns: T[]): T[] => {
    const out: T[] = [];
    for (const n of ns) {
      const texts = byPath.get(n.path);
      const children = walk(n.children as T[]);
      if (!texts && !children.length) continue;
      const hit = texts ? n.facts.filter((f) => texts.has(f.text)) : [];
      const facts = texts ? (hit.length ? hit : n.facts) : [];
      out.push({ ...n, facts, children, count: facts.length + children.reduce((s, c) => s + c.count, 0) });
    }
    return out;
  };
  return walk(tree);
}

/** The skills tree as sections: one per top-level branch with every leaf under it (`crumb` = the branches between). */
export interface SkillSection<T> { path: string; name: string; leaves: Block<T>[] }
export function skillSections<T extends TreeNode & { kind: "branch" | "leaf" }>(tree: T[]): SkillSection<T>[] {
  const out: SkillSection<T>[] = [];
  const loose: Block<T>[] = [];
  for (const top of tree) {
    if (top.kind === "leaf") { loose.push({ node: top, crumb: "" }); continue; }
    const leaves: Block<T>[] = [];
    const walk = (ns: T[], names: string[]) => {
      for (const n of ns) {
        if (n.kind === "leaf") leaves.push({ node: n, crumb: names.join(" / ") });
        else walk(n.children as T[], [...names, n.name]);
      }
    };
    walk(top.children as T[], []);
    if (leaves.length) out.push({ path: top.path, name: top.name, leaves });
  }
  if (loose.length) out.unshift({ path: "", name: "", leaves: loose });
  return out;
}

/** Whole days from an ISO date ("2026-10-29") to today, never negative; null when it is not a date. */
export function daysSince(isoDate: string | null | undefined, now = new Date()): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate ?? "");
  if (!m) return null;
  const then = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today - then) / 86_400_000));
}

/** Tidies a typed path: trims, lower-cases, spaces -> "-", no empty or leading/trailing segments. "" when unusable. */
export function cleanPath(input: string): string {
  return input.split("/").map((s) => s.trim().toLowerCase().replace(/\s+/g, "-")).filter(Boolean).join("/");
}

/** True when `path` is `of` or sits under it (cannot move or merge a node into itself / its own subtree). */
export const isWithin = (path: string, of: string) => path === of || path.startsWith(`${of}/`);

/**
 * The reset button is enabled only when the user typed the confirm word (app.knows.memory.resetWord, "RESET" in English):
 * spaces around it and letter case are forgiven, compared with the UI locale's case rules (Turkish dotted İ) on the final
 * value, so an IME mid-composition never matches early with a partial word.
 */
export const RESET_WORD = "RESET";
export function resetConfirmed(typed: string, word: string = RESET_WORD, locale?: string): boolean {
  const norm = (s: string) => s.normalize("NFC").trim().toLocaleUpperCase(locale);
  return !!word.trim() && norm(typed) === norm(word);
}

/** "vixi-memory-2026-10-29.md" from a content-disposition header, else a dated default. */
export function exportFileName(disposition: string | null | undefined, format: "md" | "json", now = new Date()): string {
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition ?? "");
  if (m?.[1]) return decodeURIComponent(m[1]);
  return `vixi-memory-${now.toISOString().slice(0, 10)}.${format}`;
}
