#!/usr/bin/env node
// Build the restyle review page: before/after screenshots of every captured screen, light and dark.
//
//   node vixi/desktop/inventory/page.mjs <docs-dir>
//
// Reads <docs-dir>/before/*.png and <docs-dir>/after/*.png (capture.ts output), writes
// <docs-dir>/index.html with relative image paths, so the folder can be opened or shared as is.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const SCREENS = [
  ['onboarding', 'First run: setup'],
  ['onboarding-provider', 'First run: choose a model'],
  ['onboarding-providers', 'First run: provider picker (Vixi recommended first)'],
  ['onboarding-providers-all', 'First run: every provider'],
  ['first-run-welcome', 'First run: welcome'],
  ['chat-empty', 'Chat, empty'],
  ['composer', 'Composer with a draft'],
  ['model-picker', 'Model picker open'],
  ['chat-messages', 'Chat with a tool call and a reply'],
  ['sidebar', 'Sidebar with machines and agents'],
  ['approval', 'Approval prompt'],
  ['settings-providers', 'Settings: Providers'],
  ['settings-model', 'Settings: Models'],
  ['settings-gateway', 'Settings: Machines (gateways)'],
  ['settings-cloud', 'Settings: Machines, Vixi Cloud card (paired computers list once signed in)'],
  ['settings-appearance', 'Settings: Appearance'],
  ['settings-notifications', 'Settings: Notifications (phone approvals)'],
  ['settings-billing', 'Settings: Vixi Account'],
  ['chrome-mac', 'Window chrome: macOS'],
  ['chrome-windows', 'Window chrome: Windows'],
  ['chrome-linux', 'Window chrome: Linux (renderer-drawn controls)']
]

const dir = path.resolve(process.argv[2] ?? 'vixi/docs/restyle')
const has = (side, file) => existsSync(path.join(dir, side, file))
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

const known = new Set(SCREENS.map(([id]) => id))
const extra = [...new Set(readdirSync(path.join(dir, 'after')).filter(f => f.endsWith('.png')).map(f => f.replace(/-(light|dark)\.png$/, '')))]
  .filter(id => !known.has(id))
  .map(id => [id, id])

const diffPath = path.join(dir, 'inventory-diff.md')
const verdict = existsSync(diffPath) ? (readFileSync(diffPath, 'utf8').match(/\*\*Result: ([^*]+)\*\*/)?.[1] ?? '') : ''

const sections = [...SCREENS, ...extra]
  .filter(([id]) => ['light', 'dark'].some(m => has('after', `${id}-${m}.png`) || has('before', `${id}-${m}.png`)))
  .map(([id, title]) => {
    const rows = ['light', 'dark']
      .map(mode => {
        const file = `${id}-${mode}.png`
        const cell = side =>
          has(side, file)
            ? `<a href="${side}/${file}"><img loading="lazy" src="${side}/${file}" alt="${esc(`${title}, ${mode}, ${side}`)}"></a>`
            : '<div class="none">not captured</div>'
        return `<div class="pair"><div><span class="tag">Before · ${mode}</span>${cell('before')}</div><div><span class="tag after">After · ${mode}</span>${cell('after')}</div></div>`
      })
      .join('\n')
    return `<section id="${id}"><h2>${esc(title)}</h2>\n${rows}\n</section>`
  })

const nav = [...SCREENS, ...extra].map(([id, title]) => `<a href="#${id}">${esc(title)}</a>`).join('')

writeFileSync(
  path.join(dir, 'index.html'),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vixi restyle: before and after</title>
<style>
  :root { color-scheme: light dark; --ink: #0b0b10; --paper: #fff; --mist: #f5f5f7; --line: #e6e6eb; --muted: #6e6e73; --iris: #5b4ff5; }
  @media (prefers-color-scheme: dark) { :root { --ink: #f5f5f7; --paper: #000; --mist: #0f0f13; --line: #26262e; --muted: #a1a1aa; --iris: #9d90ff; } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.5 Inter, system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--mist); color: var(--ink); }
  header { padding: 40px 32px 16px; max-width: 1600px; margin: 0 auto; }
  h1 { font: 600 32px/1.15 "Inter Tight", Inter, system-ui, sans-serif; letter-spacing: -0.03em; margin: 0 0 8px; }
  header p { color: var(--muted); margin: 0 0 12px; max-width: 70ch; }
  .verdict { display: inline-block; padding: 4px 12px; border-radius: 999px; background: color-mix(in srgb, var(--iris) 14%, transparent); color: var(--iris); font-weight: 500; }
  nav { display: flex; flex-wrap: wrap; gap: 6px; max-width: 1600px; margin: 0 auto; padding: 0 32px 24px; }
  nav a { padding: 4px 12px; border-radius: 999px; background: var(--paper); color: var(--ink); text-decoration: none; font-size: 13px; box-shadow: 0 0 0 0.5px var(--line); }
  nav a:hover { color: var(--iris); }
  main { max-width: 1600px; margin: 0 auto; padding: 0 32px 64px; display: grid; gap: 24px; }
  section { background: var(--paper); border-radius: 24px; padding: 20px 24px 24px; box-shadow: 0 0 0 0.5px var(--line), 0 10px 28px -16px rgb(11 11 16 / 0.16); }
  h2 { font: 600 18px/1.3 "Inter Tight", Inter, system-ui, sans-serif; letter-spacing: -0.02em; margin: 0 0 12px; }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 12px; }
  .pair img { display: block; width: 100%; border-radius: 12px; box-shadow: 0 0 0 0.5px var(--line); }
  .tag { display: inline-block; font-size: 12px; color: var(--muted); margin-bottom: 6px; }
  .tag.after { color: var(--iris); font-weight: 500; }
  .none { padding: 32px; border-radius: 12px; background: var(--mist); color: var(--muted); text-align: center; }
</style>
</head>
<body>
<header>
  <h1>Vixi restyle: before and after</h1>
  <p>Every main screen of the desktop app (the web app and the cloud agent UI share this renderer), captured from the running app against the e2e mock backend: before on unmodified main, after on the restyle. Light and dark. Click an image for full size. Window chrome shots emulate each platform's window facts; the Mac lights and Windows caption buttons are stand-ins the OS draws for real.</p>
  ${verdict ? `<span class="verdict">Inventory diff: ${esc(verdict)} (<a href="inventory-diff.md">report</a>)</span>` : ''}
</header>
<nav>${nav}</nav>
<main>
${sections.join('\n')}
</main>
</body>
</html>
`
)
console.log(`wrote ${path.join(dir, 'index.html')} (${sections.length} screens)`)
