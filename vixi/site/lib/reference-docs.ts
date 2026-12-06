/**
 * The reference docs (/docs/<path>): upstream's documentation rendered at build time by scripts/reference-docs.mjs
 * into .generated/. This module only reads that output; it runs on the server during the static export.
 */
import fs from "node:fs";
import path from "node:path";

export type ReferencePage = {
  slug: string;
  title: string;
  description: string;
  /** Set when the page covers a Nous-only service Vixi does not ship: why. */
  excluded?: string;
  html: string;
  toc: Array<[id: string, title: string]>;
  section: string;
  prefix: string;
};

export type ReferenceIndex = {
  sections: Array<{ prefix: string; title: string; pages: Array<{ slug: string; label: string }> }>;
  pages: Array<{ slug: string; title: string; description: string; excluded: boolean }>;
  /** Upstream's renamed-page aliases: old slug → current slug. */
  aliases: Record<string, string>;
};

const GENERATED = path.join(process.cwd(), ".generated");

let cachedIndex: ReferenceIndex | null = null;
export function referenceIndex(): ReferenceIndex {
  cachedIndex ??= JSON.parse(fs.readFileSync(path.join(GENERATED, "docs-index.json"), "utf8")) as ReferenceIndex;
  return cachedIndex;
}

/** One page by slug (an alias resolves to its current page). */
export function referencePage(slug: string): ReferencePage | null {
  const target = referenceIndex().aliases[slug] ?? slug;
  const file = path.join(GENERATED, "docs", `${target.replace(/\//g, "__")}.json`);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as ReferencePage;
}

/** Every slug the catch-all route renders: pages and aliases. */
export function referenceSlugs(): string[] {
  const { pages, aliases } = referenceIndex();
  return [...pages.map((p) => p.slug), ...Object.keys(aliases)];
}
