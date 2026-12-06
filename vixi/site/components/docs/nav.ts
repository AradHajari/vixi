/**
 * The docs map: groups, pages and their order. Titles, leads and section text live in messages/en/docs.json under
 * docs.groups.<group> and docs.pages.<page>; this file holds only structure, so the sidebar, search, prev/next and
 * the index always agree.
 */
import type { IconName } from "@/components/marketing/icons";

export const DOC_PAGES = ["overview", "getting-started", "desktop", "mobile", "cloud", "self-host", "privacy-security"] as const;
export type DocKey = (typeof DOC_PAGES)[number];

export const docHref = (key: DocKey) => (key === "overview" ? "/docs" : `/docs/${key}`);

export const DOC_GROUPS: ReadonlyArray<{ key: string; icon: IconName; pages: readonly DocKey[] }> = [
  { key: "start", icon: "spark", pages: ["overview", "getting-started"] },
  { key: "apps", icon: "devices", pages: ["desktop", "mobile"] },
  { key: "running", icon: "server", pages: ["cloud", "self-host"] },
  { key: "trust", icon: "shield", pages: ["privacy-security"] },
];

/** The subpages (everything except the overview), in reading order. */
export const DOC_SUBPAGES = DOC_PAGES.filter((k): k is Exclude<DocKey, "overview"> => k !== "overview");
export type DocSubKey = (typeof DOC_SUBPAGES)[number];

/** Copy shape of one page in docs.json. */
export type DocBlock =
  | { p: string }
  | { ul: string[] }
  | { ol: string[] }
  | { code: string; lang?: string }
  | { note: { title: string; text: string } };
export type DocSection = { id: string; title: string; blocks: DocBlock[] };
export type DocPageCopy = { nav: string; title: string; description: string; lead: string; sections: DocSection[] };
