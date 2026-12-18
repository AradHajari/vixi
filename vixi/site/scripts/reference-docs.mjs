#!/usr/bin/env node
/**
 * The reference docs at tavix.dev/docs/<path>: upstream's documentation (website/docs, Markdown in this repo),
 * rendered at build time through the same brand rules as the app, so every docs link the app, CLI and agent send
 * people to resolves on tavix.dev.
 *
 *   - Copy: vixi/brand/copy-rules.json groups 'all' + 'python' (Hermes → Vixi, `hermes x` → `vixi x`; Nous Portal
 *     stays a third-party provider) after the app's URL rewrites (vixi/desktop/services.ts VIXI_URL_REWRITES).
 *   - Links: relative .md links and upstream docs URLs become /docs/<path>; GitHub links to upstream's repo become
 *     github.com/AradHajari/vixi; any other link to a Nous host becomes plain text, except on the Nous Portal
 *     provider pages (Nous Portal is an ordinary provider in Vixi).
 *   - Pages about Nous-only services (EXCLUDED) are not rendered: their path shows a short "not part of Vixi" page.
 *   - Notes that advertise a Nous subscription are dropped; screenshots of upstream's UI are dropped.
 *
 * Writes .generated/docs/<slug>.json (one per page), .generated/docs-index.json (sections, titles, aliases),
 * public/docs/search-index.json (the docs search loads it on first open) and
 * public/docs/llms.txt. Runs before `dev` and `build`. The site's own guide pages (app/docs/<page>) win over an
 * upstream page with the same path. Used by vixi/links (link check) through listReferenceRoutes().
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = import.meta.dirname;
export const SITE_DIR = path.resolve(here, "..");
export const REPO_ROOT = path.resolve(SITE_DIR, "../..");
export const UPSTREAM_DOCS = path.join(REPO_ROOT, "apps/docs/content/en");
const DOCUSAURUS_CONFIG = path.join(REPO_ROOT, "website/docusaurus.config.ts");
const OUT_DIR = path.join(SITE_DIR, ".generated");
const LLMS_TXT = path.join(SITE_DIR, "public/docs/llms.txt");
const SEARCH_INDEX = path.join(SITE_DIR, "public/docs/search-index.json");

/** Upstream pages about Nous-only services Vixi does not ship (slug → why). Their URL still answers. */
export const EXCLUDED = {
  "index": "The site's own /docs overview replaces upstream's landing page.",
  "user-stories": "Upstream's community showcase.",
  "user-guide/features/tool-gateway": "Nous Tool Gateway: a Nous Portal subscription service.",
  "user-guide/features/subscription-proxy": "Proxies a Nous Portal subscription.",
  "guides/manage-hermes-cloud-with-mcp": "Hermes Cloud is Nous's hosting; Vixi Cloud replaces it.",
  "guides/run-nemotron-3-ultra-free": "Nous free-tier promotion.",
  "getting-started/official-domains": "Lists Nous Research's domains.",
  "developer-guide/billing-lifecycle": "Nous Portal billing internals.",
  "developer-guide/relay-shared-metrics": "Telemetry sent to Nous; Vixi sends none.",
  "reference/automation-blueprints-catalog": "Rendered by a Docusaurus component from a generated feed.",
};

/** Pages where a Nous Portal link is the provider's own sign-up or key page (kept as a link). */
const NOUS_PROVIDER_PAGES = new Set(["integrations/nous-portal", "guides/run-hermes-with-nous-portal", "integrations/providers"]);
const NOUS_HOST = /^https?:\/\/(?:[\w-]+\.)*(?:nousresearch\.com|nousresearch\.github\.io)(?:[/?#:]|$)|^https?:\/\/discord\.gg\/NousResearch/i;
/** A note promoting a Nous subscription or service (dropped outside the provider pages). */
const NOUS_PROMO = /Nous Portal|Tool Gateway|Nous subscription|portal\.nousresearch|Hermes Cloud|Nous Cloud/;

/** Top-level sections, in sidebar order: path prefix → title. */
export const SECTIONS = [
  ["getting-started", "Installation and setup"],
  ["user-guide/features", "Features"],
  ["user-guide/messaging", "Messaging"],
  ["user-guide", "User guide"],
  ["guides", "Guides"],
  ["integrations", "Providers and integrations"],
  ["reference", "Reference"],
  ["developer-guide", "Developer guide"],
];
/** Prefixes rendered and searchable but kept out of the sidebar (hundreds of generated skill pages). */
const UNLISTED = ["user-guide/skills/"];

const isMarkdown = (f) => /\.mdx?$/.test(f);

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (isMarkdown(entry.name)) out.push(p);
  }
  return out;
}

/** Docusaurus front matter: the flat `key: value` fields the docs use. */
function frontMatter(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(src);
  if (!m) return { data: {}, body: src };
  const data = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1).replace(/\\"/g, '"');
    data[kv[1]] = v;
  }
  return { data, body: src.slice(m[0].length) };
}

/** A file's docs path, as Docusaurus routes it (`slug:` front matter, `index.md` = its folder). */
function slugOf(file, data) {
  if (data.slug) return data.slug.replace(/^\/+|\/+$/g, "") || "index";
  const rel = path.relative(UPSTREAM_DOCS, file).replace(/\\/g, "/").replace(/\.mdx?$/, "");
  if (rel === "index") return "index";
  return rel.replace(/\/index$/, "");
}

/** Upstream's renamed-page redirects (docusaurus.config.ts plugin-client-redirects): alias → slug. */
function upstreamAliases() {
  if (!fs.existsSync(DOCUSAURUS_CONFIG)) return {};
  const src = fs.readFileSync(DOCUSAURUS_CONFIG, "utf8");
  const out = {};
  for (const m of src.matchAll(/from:\s*'([^']+)',\s*to:\s*'([^']+)'/g)) out[m[1].replace(/^\/+|\/+$/g, "")] = m[2].replace(/^\/+|\/+$/g, "");
  return out;
}

/** Every upstream page: { slug, file, data, body }. */
export function readUpstreamPages() {
  if (!fs.existsSync(UPSTREAM_DOCS)) throw new Error(`upstream docs not found at ${UPSTREAM_DOCS}`);
  return walk(UPSTREAM_DOCS).sort().map((file) => {
    const { data, body } = frontMatter(fs.readFileSync(file, "utf8"));
    return { slug: slugOf(file, data), file, data, body };
  });
}

/**
 * Every /docs/<path> the reference docs answer (rendered pages, excluded-page notices and upstream aliases),
 * without rendering anything: the link check (vixi/links) uses this.
 */
export function listReferenceRoutes() {
  const pages = readUpstreamPages();
  const slugs = new Set(pages.map((p) => p.slug));
  for (const [from, to] of Object.entries(upstreamAliases())) if (slugs.has(to)) slugs.add(from);
  for (const from of Object.keys(folderAliases(pages))) slugs.add(from);
  slugs.delete("index");
  return [...slugs].map((s) => `/docs/${s}`);
}

/**
 * Folders without an index page (`/docs/user-guide`, `/docs/guides`): each answers with its first page, so a link to
 * a section root resolves. The guide pages the site writes itself (app/docs/<page>) are not overridden.
 */
function folderAliases(pages) {
  const slugs = new Set(pages.map((p) => p.slug));
  const ownPages = new Set(fs.readdirSync(path.join(SITE_DIR, "app/docs"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name));
  const order = (p) => Number(p.data.sidebar_position ?? 999);
  const out = {};
  for (const p of [...pages].sort((a, b) => order(a) - order(b) || a.slug.localeCompare(b.slug))) {
    if (EXCLUDED[p.slug] || p.slug === "index") continue;
    const parts = p.slug.split("/");
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join("/");
      if (!slugs.has(folder) && !out[folder] && !ownPages.has(folder)) out[folder] = p.slug;
    }
  }
  return out;
}

// --- Copy and links -------------------------------------------------------------------------------------------

let brand = null;
async function loadBrand() {
  if (brand) return brand;
  const transform = await import(pathToFileURL(path.join(REPO_ROOT, "vixi/desktop/brand-transform.mjs")).href);
  const rules = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "vixi/brand/copy-rules.json"), "utf8"));
  const groups = rules.groups
    .filter((g) => g.scope === "all" || g.scope === "python")
    .map((g) => ({ name: g.name, scope: g.scope, rules: g.rules.map(([p, r]) => [new RegExp(p, "g"), r]) }));
  brand = { rebrand: (text) => transform.rebrandText(text, groups) };
  return brand;
}

/** GitHub-style heading id, as Docusaurus makes them. */
export function slugify(text) {
  return text.toLowerCase().trim()
    .replace(/<[^>]+>/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/** Resolve one link target in a page: a docs path, a kept external URL, or null (render the text only). */
function resolveHref(href, slug, ctx) {
  const raw = href.trim();
  if (!raw || raw.startsWith("#")) return raw;
  if (raw.startsWith("pathname://")) return raw.slice("pathname://".length);
  if (/^mailto:/i.test(raw)) return raw;
  if (/^https?:\/\//i.test(raw)) {
    const site = /^https?:\/\/(?:www\.)?tavix\.dev(\/[^\s]*)?$/i.exec(raw);
    if (site) return site[1] || "/";
    if (NOUS_HOST.test(raw)) return ctx.keepNous ? raw : null;
    return raw;
  }
  if (raw.startsWith("/img/") || /\.(png|jpe?g|gif|webp|svg)$/i.test(raw)) return null;
  const [p, hash = ""] = raw.split("#");
  let target;
  if (p.startsWith("/docs/")) target = p.slice("/docs/".length);
  else if (p.startsWith("/")) target = p.slice(1);
  else {
    // Relative to the page's file: a page `a/b` (file a/b.md) resolves `c.md` as `a/c`; an index page as its own folder.
    const base = ctx.isIndex ? slug : slug.split("/").slice(0, -1).join("/");
    target = path.posix.normalize(path.posix.join(base || ".", p));
  }
  target = target.replace(/\.mdx?$/, "").replace(/\/index$/, "").replace(/\/+$/, "").replace(/^\.\/?/, "");
  if (target === "" || target === "index" || target === ".") return `/docs${hash ? `#${hash}` : ""}`;
  return `/docs/${target}${hash ? `#${hash}` : ""}`;
}

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// Raw HTML the docs may keep; anything else (JSX components, placeholders like <name>) is shown as text.
const SAFE_TAGS = new Set(["details", "summary", "br", "sup", "sub", "kbd", "b", "i", "em", "strong", "code", "p", "ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td", "div", "span", "hr", "a", "pre", "blockquote"]);

function cleanHtml(html) {
  return html.replace(/<\/?([A-Za-z][\w-]*)\b[^>]*>|<!--[\s\S]*?-->/g, (tag, name) => {
    if (!name) return "";
    if (!SAFE_TAGS.has(name)) return escapeHtml(tag);
    if (name.toLowerCase() === "a") return tag.startsWith("</") ? tag : "<a>";
    // Keep the tag, drop attributes (style, on*, class): the site styles docs itself.
    return tag.startsWith("</") ? `</${name}>` : `<${name}>`;
  });
}

/** MDX → Markdown: drop imports, JSX comments and components; Tabs become labelled paragraphs. */
function demdx(body) {
  return body
    .replace(/^import\s.+?from\s+['"].+?['"];?\s*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/<TabItem\b[^>]*\blabel="([^"]+)"[^>]*>/g, "\n**$1**\n")
    .replace(/<\/?(?:Tabs|TabItem)\b[^>]*>/g, "")
    .replace(/<Link\b[^>]*\bto="([^"]+)"[^>]*>([\s\S]*?)<\/Link>/g, "[$2]($1)")
    .replace(/^\s*<[A-Z][\w.]*\b[^>]*\/>\s*$/gm, "");
}

const decodeEntities = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

/** A heading of a section about a Nous-run service (Hermes Cloud, Nous Portal accounts, Tool Gateway). */
const NOUS_SECTION = /Hermes Cloud|Nous Portal|Nous Cloud|Tool Gateway|Team Gateway|Nous Subscription|Nous subscription/;

/** Drop `##`–`####` sections whose heading names a Nous-run service, up to the next heading of the same or a higher level. */
function dropNousSections(md) {
  const lines = md.split("\n");
  const out = [];
  let dropLevel = 0;
  let fence = null;
  for (const line of lines) {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) { if (!fence) fence = f[1]; else if (line.trim().startsWith(fence)) fence = null; }
    const h = !fence && !f && /^(#{2,4})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1].length;
      if (dropLevel && level <= dropLevel) dropLevel = 0;
      if (!dropLevel && NOUS_SECTION.test(h[2])) dropLevel = level;
    }
    if (!dropLevel) out.push(line);
  }
  return out.join("\n");
}

const ADMONITION_OPEN =/^(\s*):::(\w+)(?:\[(.*)\]|[ \t]+(.*))?\s*$/;
const ADMONITION_CLOSE = /^\s*:::\s*$/;
const ADMONITION_TITLE = { note: "Note", tip: "Tip", info: "Info", warning: "Warning", caution: "Caution", danger: "Danger", important: "Important" };

/** Split admonitions out of a Markdown body: returns the text with placeholders and the blocks. */
function extractAdmonitions(md) {
  const lines = md.split("\n");
  const out = [];
  const blocks = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) { if (!fence) fence = f[1]; else if (line.trim().startsWith(fence)) fence = null; out.push(line); continue; }
    const open = !fence && ADMONITION_OPEN.exec(line);
    if (!open) { out.push(line); continue; }
    // Find the matching close, counting nested admonitions and skipping fenced code.
    let depth = 1, j = i + 1, inner = null;
    for (; j < lines.length; j++) {
      const g = /^\s*(```+|~~~+)/.exec(lines[j]);
      if (g) { if (!inner) inner = g[1]; else if (lines[j].trim().startsWith(inner)) inner = null; continue; }
      if (inner) continue;
      if (ADMONITION_OPEN.test(lines[j])) depth++;
      else if (ADMONITION_CLOSE.test(lines[j]) && --depth === 0) break;
    }
    const indent = open[1];
    const content = lines.slice(i + 1, j).map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l)).join("\n");
    blocks.push({ kind: open[2].toLowerCase(), title: (open[3] ?? open[4] ?? "").trim(), content });
    out.push(`${indent}VIXIADMONITION${blocks.length - 1}X`);
    i = j;
  }
  return { md: out.join("\n"), blocks };
}

async function markdownRenderer() {
  const { Marked } = await import("marked");
  return (ctx) => {
    const marked = new Marked({ gfm: true, async: false });
    marked.use({
      renderer: {
        heading({ tokens, depth, text }) {
          let label = this.parser.parseInline(tokens);
          let id;
          const explicit = /\s*\{#([\w-]+)\}\s*$/.exec(label);
          if (explicit) { id = explicit[1]; label = label.slice(0, explicit.index); }
          else id = slugify(text.replace(/\s*\{#[\w-]+\}\s*$/, "").replace(/`/g, ""));
          const base = id; let n = 1;
          while (ctx.ids.has(id)) id = `${base}-${n++}`;
          ctx.ids.add(id);
          const level = Math.min(Math.max(depth, 2), 4);
          if (level === 2) ctx.toc.push([id, decodeEntities(label.replace(/<[^>]+>/g, ""))]);
          return `<h${level} id="${id}"><a href="#${id}" class="docs-anchor">${label}</a></h${level}>\n`;
        },
        code({ text, lang }) {
          const language = (lang ?? "").split(/\s+/)[0] || "text";
          return `<div dir="ltr" class="docs-code"><div class="docs-code-bar"><span>${escapeHtml(language)}</span></div><pre tabindex="0"><code>${escapeHtml(text)}</code></pre></div>\n`;
        },
        link({ href, title, tokens }) {
          const label = this.parser.parseInline(tokens);
          const to = resolveHref(href, ctx.slug, ctx);
          if (to == null) return label;
          const external = /^https?:\/\//.test(to);
          return `<a href="${escapeHtml(to)}"${title ? ` title="${escapeHtml(title)}"` : ""}${external ? ' rel="noopener"' : ""}>${label}</a>`;
        },
        image() { return ""; },
        html({ text }) { return cleanHtml(text); },
        table(token) {
          const head = token.header.map((c) => `<th>${this.parser.parseInline(c.tokens)}</th>`).join("");
          const rows = token.rows.map((r) => `<tr>${r.map((c) => `<td>${this.parser.parseInline(c.tokens)}</td>`).join("")}</tr>`).join("");
          return `<div class="docs-table"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>\n`;
        },
      },
    });
    return (md) => marked.parse(md);
  };
}

/** Render one page body (Markdown, already branded) to HTML, admonitions included. */
function renderBody(md, ctx, makeParser) {
  const { md: text, blocks } = extractAdmonitions(md);
  const parse = makeParser(ctx);
  let html = parse(text);
  html = html.replace(/(?:<p>)?\s*VIXIADMONITION(\d+)X\s*(?:<\/p>)?/g, (_m, i) => {
    const b = blocks[Number(i)];
    if (!ctx.keepNous && NOUS_PROMO.test(b.content + b.title)) return "";
    const title = b.title || ADMONITION_TITLE[b.kind] || "Note";
    const inner = renderBody(b.content, ctx, makeParser);
    return `<aside class="docs-note docs-note-${escapeHtml(b.kind)}"><div class="min-w-0"><p class="docs-note-title">${escapeHtml(title)}</p>${inner}</div></aside>`;
  });
  return html;
}

/** Brand one page's Markdown: the app's URL rewrites and copy rules, outside link targets' paths. */
function brandMarkdown(md, rebrand) {
  // Relative link targets (`../x/hermes-y.md`) are paths, never copy: shield them from the product rules.
  const shielded = [];
  const text = md.replace(/\]\((?!https?:)([^)\s]+)/g, (_m, target) => { shielded.push(target); return `](VIXILINK${shielded.length - 1}X`; });
  return rebrand(text).replace(/VIXILINK(\d+)X/g, (_m, i) => shielded[Number(i)]);
}

function sectionOf(slug) {
  for (const [prefix, title] of SECTIONS) if (slug === prefix || slug.startsWith(`${prefix}/`)) return { prefix, title };
  return { prefix: "", title: "More" };
}

/** Build every page. Returns { pages, index } and writes them unless `write` is false. */
export async function buildReferenceDocs({ write = true } = {}) {
  const { rebrand } = await loadBrand();
  const makeParser = await markdownRenderer();
  const pages = [];
  const nousLinks = [];
  for (const page of readUpstreamPages()) {
    if (page.slug === "index") continue;
    const sec = sectionOf(page.slug);
    if (EXCLUDED[page.slug]) {
      pages.push({ slug: page.slug, title: rebrand(page.data.title || page.slug), description: "", excluded: EXCLUDED[page.slug], html: "", toc: [], section: sec.title, prefix: sec.prefix });
      continue;
    }
    let body = NOUS_PROVIDER_PAGES.has(page.slug) ? demdx(page.body) : dropNousSections(demdx(page.body));
    let title = page.data.title;
    const h1 = /^\s*#\s+(.+?)\s*$/m.exec(body);
    if (h1 && body.slice(0, h1.index).trim() === "") { title ||= h1[1]; body = body.slice(h1.index + h1[0].length); }
    title = rebrand(title || page.slug.split("/").pop());
    const ctx = { slug: page.slug, isIndex: /\/index\.mdx?$/.test(page.file) || page.file.endsWith(`${path.sep}index.md`), keepNous: NOUS_PROVIDER_PAGES.has(page.slug), ids: new Set(), toc: [] };
    const html = renderBody(brandMarkdown(body, rebrand), ctx, makeParser);
    for (const m of html.matchAll(/href="(https?:\/\/[^"]+)"/g)) if (NOUS_HOST.test(m[1]) && !ctx.keepNous) nousLinks.push(`${page.slug}: ${m[1]}`);
    pages.push({
      slug: page.slug, title, description: rebrand(page.data.description || ""), html, toc: ctx.toc,
      section: sec.title, prefix: sec.prefix, label: rebrand(page.data.sidebar_label || "") || title,
      order: Number(page.data.sidebar_position ?? 999), listed: !UNLISTED.some((u) => page.slug.startsWith(u)),
    });
  }
  if (nousLinks.length) throw new Error(`Nous links left in rendered docs:\n${nousLinks.join("\n")}`);

  const aliases = Object.fromEntries(Object.entries({ ...upstreamAliases(), ...folderAliases(readUpstreamPages()) })
    .filter(([, to]) => pages.some((p) => p.slug === to && !p.excluded)));
  const index = {
    sections: SECTIONS.map(([prefix, title]) => ({
      prefix, title,
      pages: pages.filter((p) => p.prefix === prefix && p.listed && !p.excluded)
        .sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug))
        .map((p) => ({ slug: p.slug, label: p.label })),
    })),
    pages: pages.map((p) => ({ slug: p.slug, title: p.title, description: p.description, excluded: Boolean(p.excluded) })),
    aliases,
  };
  if (write) {
    fs.rmSync(path.join(OUT_DIR, "docs"), { recursive: true, force: true });
    fs.mkdirSync(path.join(OUT_DIR, "docs"), { recursive: true });
    for (const p of pages) {
      const file = path.join(OUT_DIR, "docs", `${p.slug.replace(/\//g, "__")}.json`);
      fs.writeFileSync(file, JSON.stringify(p));
    }
    fs.writeFileSync(path.join(OUT_DIR, "docs-index.json"), JSON.stringify(index));
    fs.mkdirSync(path.dirname(LLMS_TXT), { recursive: true });
    fs.writeFileSync(LLMS_TXT, llmsTxt(index));
    // The docs search loads this the first time it opens (components/docs/docs-nav.tsx moreIndexUrl).
    const search = pages.filter((p) => !p.excluded).map((p) => ({
      href: `/docs/${p.slug}`, title: p.title, where: p.section, text: `${p.title} ${p.description}`.toLowerCase(),
    }));
    fs.writeFileSync(SEARCH_INDEX, JSON.stringify(search));
  }
  return { pages, index };
}

/** /docs/llms.txt: the docs map for agents (the onboarding prompt reads it), llmstxt.org format. */
function llmsTxt(index) {
  const lines = ["# Vixi", "", "> Vixi is a personal AI agent for your computer, your phone and the cloud. These are its docs.", ""];
  lines.push("## Guides", "", ...["getting-started", "desktop", "mobile", "cloud", "self-host", "privacy-security"].map((p) => `- [${p}](https://tavix.dev/docs/${p})`), "");
  const byPrefix = new Map(index.sections.map((s) => [s.prefix, s]));
  for (const s of byPrefix.values()) {
    lines.push(`## ${s.title}`, "");
    for (const p of index.pages.filter((x) => !x.excluded && (x.slug === s.prefix || x.slug.startsWith(`${s.prefix}/`)) && sectionOf(x.slug).prefix === s.prefix)) {
      lines.push(`- [${p.title}](https://tavix.dev/docs/${p.slug})${p.description ? `: ${p.description}` : ""}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const started = Date.now();
  const { pages } = await buildReferenceDocs();
  console.log(`reference docs: ${pages.length} pages in ${Date.now() - started} ms`);
}
