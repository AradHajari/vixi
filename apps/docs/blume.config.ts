import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { defineConfig } from "blume";

const DOCS_ROOT = NodePath.resolve(import.meta.dirname, "../../docs/user");

// The sidebar follows the "Documentation index" section of README.md.
function sidebarFromReadme() {
  const readme = NodeFS.readFileSync(NodePath.join(DOCS_ROOT, "README.md"), "utf8");
  const groups: { label: string; items: (string | { label: string; href: string })[] }[] = [];
  let inIndex = false;
  for (const rawLine of readme.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^##\s+Documentation index$/i.test(line)) {
      inIndex = true;
      continue;
    }
    if (!inIndex) continue;
    if (/^##\s/.test(line)) break;
    const heading = /^###\s+(.+)$/.exec(line);
    if (heading?.[1]) {
      groups.push({ label: heading[1], items: [] });
      continue;
    }
    const slug = /^-\s+\[[^\]]+\]\(\.\/([^)#]+)\.md/.exec(line)?.[1];
    if (slug) groups.at(-1)?.items.push(`/${slug}`);
    const [, label, href] = /^-\s+\[([^\]]+)\]\((https:[^)]+)\)/.exec(line) ?? [];
    if (label && href) groups.at(-1)?.items.push({ label, href });
  }
  return ["/", ...groups];
}

export default defineConfig({
  title: "Vixi Docs",
  description:
    "How to install, use, and run Vixi, the open-source workspace for all your AI coding agents.",
  logo: {
    image: { light: "/logo.svg", dark: "/logo-dark.svg", alt: "Vixi" },
    text: "",
    href: "https://tavix.dev",
  },
  github: { owner: "AradHajari", repo: "vixi", dir: "apps/docs" },
  theme: { mode: "system", toggle: true, fonts: { display: "inter-tight" } },
  content: { root: DOCS_ROOT },
  navigation: {
    sidebar: sidebarFromReadme(),
    actions: [{ href: "https://tavix.dev/download", label: "Download" }],
    repo: false,
  },
  footer: {
    copyright: `© ${new Date().getFullYear()} Vixi AI · Licensed under MITNC-1.0 · Built on T3 Code`,
    links: [
      { label: "GitHub", href: "https://github.com/AradHajari/vixi" },
      { label: "Download", href: "https://tavix.dev/download" },
      { label: "Terms", href: "https://tavix.dev/terms-of-service" },
      { label: "Privacy", href: "https://tavix.dev/privacy-policy" },
      { label: "Security", href: "https://tavix.dev/security-policy" },
    ],
  },
  // Pages that are gone and that others still link to.
  redirects: [
    { from: "/vixi-memory", to: "/nightbook" },
    { from: "/vixi-memory-paper", to: "/nightbook-paper" },
    { from: "/vixi-memory-security", to: "/nightbook-security" },
  ],
  ai: { openInChat: false },
  feedback: false,
  seo: { robots: false },
  deployment: { site: "https://tavix.dev", base: "/docs" },
});
