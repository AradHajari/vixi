#!/usr/bin/env node
// Every URL the shipped products send people to, and whether it resolves where Vixi wants it to.
//
// Scans the sources each product ships (desktop app and webapp renderer, Electron main, terminal UI, the Python
// CLI/gateway/agent, Vixi's own apps and the site), takes each http(s) URL as the user gets it (the renderer and TUI
// after the brand transform's URL rewrites, vixi/desktop/services.ts VIXI_URL_REWRITES; everything else as written)
// and classifies it:
//
//   site      tavix.dev/<path>: <path> must be a route of vixi/site (page, redirect, rendered reference doc or file)
//   repo      github.com/AradHajari/vixi
//   upstream  a Nous host or upstream repository link: an error unless allowlist.json names it (provider flows,
//             data feeds, request headers) with the reason
//   other     anything else (third-party sites, Vixi's account/model/agent hosts, localhost)
//
// `node vixi/links/links.mjs` prints the inventory (file:line, URL, class, visibility). links.test.mjs asserts
// there are no unresolved site links and no unallowlisted upstream links.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { URL_RULES } from '../desktop/brand-transform.mjs'
import { INSTALLERS, servedInstaller } from '../site/scripts/sync-installers.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
export const ROOT = path.resolve(here, '../..')
const SITE = path.join(ROOT, 'vixi/site')

/** Shipped sources: directory (or file), and how their URLs reach people. */
export const SOURCES = [
  // Renderer, webapp, Electron main, terminal UI: URL rewrites apply at build time.
  ...['apps/desktop/src', 'apps/desktop/electron', 'apps/shared/src', 'ui-tui/src'].map(dir => ({ dir, layer: 'renderer' })),
  // Python: what the CLI, gateway and agent print, show and send, as written.
  ...['hermes_cli', 'gateway', 'agent', 'tools', 'tui_gateway', 'plugins', 'providers', 'cron', 'persistence',
    'session_rules', 'acp_adapter', 'vixi/backend', 'vixi/plugins'].map(dir => ({ dir, layer: 'python' })),
  { dir: '.', layer: 'python', topLevelOnly: true },
  // Vixi's own apps and the site.
  ...['vixi/mobile/src', 'vixi/cloud/accounts/src', 'vixi/site/app', 'vixi/site/components', 'vixi/site/lib', 'vixi/site/messages']
    .map(dir => ({ dir, layer: 'vixi' })),
  // The CLI installers the site serves (scripts/install.* through vixi/site/scripts/sync-installers.mjs).
  ...INSTALLERS.map(file => ({ dir: `vixi/site/public/${file}`, layer: 'installer', served: file }))
]

/** Listed in the inventory but not enforced: owned by other work (legacy web dashboard) or model-facing skill text. */
export const INVENTORY_ONLY = ['web/src', 'skills', 'optional-skills'].map(dir => ({ dir, layer: 'inventory' }))

const CODE = /\.(?:[mc]?[jt]sx?|py|json|sh|ps1|cmd|md)$/
const SKIP_DIR = /(?:^|\/)(?:node_modules|__pycache__|dist|build|out|\.next|\.generated|tests?|__tests__|__fixtures__|fixtures|e2e|test-results)(?:\/|$)/
const SKIP_FILE = /(?:\.(?:test|spec|stories)\.[mc]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.py$|\.generated\.ts$|\.d\.ts$|openrpc\.json$)/

function* files(entry) {
  if (entry.served) { yield path.join(ROOT, entry.dir); return }
  const abs = path.join(ROOT, entry.dir)
  if (!fs.existsSync(abs)) {
    if (!entry.optional) throw new Error(`missing source ${entry.dir}`)
    return
  }
  if (fs.statSync(abs).isFile()) { yield abs; return }
  const stack = [abs]
  while (stack.length) {
    const dir = stack.pop()
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name)
      const rel = path.relative(ROOT, p).replaceAll('\\', '/')
      if (d.isDirectory()) {
        if (!entry.topLevelOnly && !SKIP_DIR.test(rel) && !d.name.startsWith('.')) stack.push(p)
      } else if (CODE.test(d.name) && !SKIP_FILE.test(rel) && (!entry.topLevelOnly || d.name.endsWith('.py'))) {
        yield p
      }
    }
  }
}

const URL_RE = /https?:\/\/[^\s"'`)<>\]\\,{}|$*]+/g
const tidy = url => url.replace(/[.;:!?]+$/, '')

/** Apply the renderer's URL rewrites (the brand transform's, applied to string literals). */
export function rewrite(url) {
  let out = url
  for (const [pattern, to] of URL_RULES) out = out.replace(pattern, to)
  return out
}

const NOUS = /^https?:\/\/(?:[\w-]+\.)*(?:nousresearch\.com|nousresearch\.github\.io)(?:[/:?#]|$)|^https?:\/\/discord\.gg\/NousResearch/i
const GITHUB = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)(?:\/([\w.-]+))?/i
const RAW_GITHUB = /^https?:\/\/raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)/i
const SITE_HOST = /^https?:\/\/(?:www\.)?tavix\.dev(?=[/?#]|$)/i

/** One URL's class: site, repo, upstream or other. */
export function classify(url) {
  if (SITE_HOST.test(url)) return 'site'
  if (NOUS.test(url)) return 'upstream'
  const gh = GITHUB.exec(url) ?? RAW_GITHUB.exec(url)
  if (gh) {
    const [owner, repo = ''] = [gh[1].toLowerCase(), gh[2]?.toLowerCase().replace(/\.git$/, '')]
    if (owner === 'aradhajari' && (repo === 'vixi' || repo === '')) return 'repo'
    if (owner === 'nousresearch') return 'upstream'
  }
  return 'other'
}

/** How a person meets the URL: sent in a request header, fetched as data, or shown/opened. */
function visibility(url, line) {
  if (/HTTP-Referer|User[-_]Agent|X-Title|Referer/i.test(line)) return 'header'
  if (/\/docs\/api\/|\.json(?:$|[?#])|client-metadata|\/upstream\/sha256\//.test(url)) return 'data'
  return 'visible'
}

/** Every URL in the given sources: { file, line, raw, url, layer, cls, vis }. */
export function scan(sources = SOURCES) {
  const out = []
  for (const entry of sources) {
    for (const abs of files(entry)) {
      const rel = path.relative(ROOT, abs).replaceAll('\\', '/')
      const text = entry.served ? servedInstaller(entry.served) : fs.readFileSync(abs, 'utf8')
      if (!/https?:\/\//.test(text)) continue
      text.split('\n').forEach((line, i) => {
        for (const m of line.matchAll(URL_RE)) {
          const raw = tidy(m[0])
          if (raw.length < 12) continue
          const url = entry.layer === 'renderer' ? rewrite(raw) : raw
          out.push({ file: rel, line: i + 1, raw, url, layer: entry.layer, cls: classify(url), vis: visibility(url, line) })
        }
      })
    }
  }
  return out
}

// --- Site routes (static: from vixi/site's sources, no build needed) ---------------------------------------------

export async function siteRoutes() {
  const routes = new Set(['/'])
  const appDir = path.join(SITE, 'app')
  const walk = dir => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name)
      if (d.isDirectory()) walk(p)
      else if (/^(page\.tsx|route\.tsx|[\w-]+\.ts)$/.test(d.name)) {
        const rel = path.relative(appDir, dir).replaceAll('\\', '/')
        if (d.name === 'page.tsx' && !rel.includes('[')) routes.add(`/${rel}`.replace(/\/$/, '') || '/')
        if (dir === appDir && /^(sitemap|robots|manifest)\.ts$/.test(d.name)) {
          routes.add({ sitemap: '/sitemap.xml', robots: '/robots.txt', manifest: '/manifest.webmanifest' }[d.name.slice(0, -3)])
        }
      }
    }
  }
  walk(appDir)
  // Use cases (app/use-cases/[slug]): the slugs in lib/use-cases.ts.
  const useCases = fs.readFileSync(path.join(SITE, 'lib/use-cases.ts'), 'utf8')
  for (const m of useCases.matchAll(/slug: "([\w-]+)"/g)) routes.add(`/use-cases/${m[1]}`)
  // Redirects (served by nginx.conf and scripts/serve.mjs).
  const redirects = JSON.parse(fs.readFileSync(path.join(SITE, 'redirects.json'), 'utf8'))
  for (const from of Object.keys(redirects)) if (from.startsWith('/')) routes.add(from)
  // Static files, and those the prebuild generates (installers, llms.txt, search index).
  const pub = path.join(SITE, 'public')
  const walkPublic = dir => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name)
      if (d.isDirectory()) walkPublic(p)
      else routes.add(`/${path.relative(pub, p).replaceAll('\\', '/')}`)
    }
  }
  walkPublic(pub)
  for (const f of INSTALLERS) routes.add(`/${f}`)
  routes.add('/docs/llms.txt')
  routes.add('/docs/search-index.json')
  // Reference docs (app/docs/[...slug], rendered from apps/docs/content/en).
  const { listReferenceRoutes } = await import(pathToFileURL(path.join(SITE, 'scripts/reference-docs.mjs')).href)
  for (const r of listReferenceRoutes()) routes.add(r)
  return routes
}

/** The path of a site URL, without query, hash or trailing slash. */
export function sitePath(url) {
  const u = new URL(url)
  return decodeURIComponent(u.pathname).replace(/\/+$/, '') || '/'
}

// --- Allowlist -------------------------------------------------------------------------------------------------

export const ALLOWLIST = JSON.parse(fs.readFileSync(path.join(here, 'allowlist.json'), 'utf8')).entries.map(e => ({
  ...e, urlRe: new RegExp(e.url), fileRe: new RegExp(e.files ?? '.')
}))

export function allowedBy(hit) {
  return ALLOWLIST.find(e => e.urlRe.test(hit.url) && e.fileRe.test(hit.file)) ?? null
}

// --- CLI: the inventory --------------------------------------------------------------------------------------

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const routes = await siteRoutes()
  const hits = [...scan(), ...scan(INVENTORY_ONLY)]
  const only = process.argv.includes('--problems')
  for (const h of hits) {
    if (h.cls === 'other') continue
    let status = 'ok'
    if (h.cls === 'site') status = routes.has(sitePath(h.url)) ? 'ok' : 'MISSING-ROUTE'
    if (h.cls === 'upstream') status = allowedBy(h) ? `allowed:${allowedBy(h).category}` : h.layer === 'inventory' ? 'not-enforced' : 'UPSTREAM'
    if (only && (status === 'ok' || status.startsWith('allowed') || status === 'not-enforced')) continue
    console.log([`${h.file}:${h.line}`, h.layer, h.cls, h.vis, status, h.url === h.raw ? h.url : `${h.raw} -> ${h.url}`].join('\t'))
  }
}
