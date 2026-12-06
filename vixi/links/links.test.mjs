// Every Vixi link resolves: the URLs the shipped products send people to (vixi/links/links.mjs) are checked
// statically against vixi/site's routes and the upstream-link allowlist. No build needed (the installers the site
// generates are checked when present: run `npm run prebuild` in vixi/site, or its build).
import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'

import { ALLOWLIST, allowedBy, classify, rewrite, scan, sitePath, siteRoutes } from './links.mjs'

let hits
let routes
before(async () => {
  hits = scan()
  routes = await siteRoutes()
})

const where = h => `${h.file}:${h.line} ${h.raw}${h.raw === h.url ? '' : ` -> ${h.url}`}`

describe('links the products send people to', () => {
  it('finds the links (the scan reads the shipped sources)', () => {
    assert.ok(hits.length > 500, `only ${hits.length} URLs found`)
    assert.ok(hits.some(h => h.cls === 'site' && h.layer === 'renderer'))
    assert.ok(hits.some(h => h.cls === 'site' && h.layer === 'python'))
  })

  it('every tavix.dev link is a route of the site', () => {
    const missing = hits.filter(h => h.cls === 'site' && !routes.has(sitePath(h.url)))
    assert.deepEqual(missing.map(where), [])
  })

  it('every link to Vixi source points at github.com/AradHajari/vixi', () => {
    const repoLinks = hits.filter(h => /github(usercontent)?\.com\/(AradHajari|NousResearch)\/(vixi|hermes-agent)\b/i.test(h.url))
    const wrong = repoLinks.filter(h => classify(h.url) !== 'repo' && !allowedBy(h))
    assert.deepEqual(wrong.map(where), [])
  })

  it('no Nous or upstream link remains outside the allowlist', () => {
    const left = hits.filter(h => h.cls === 'upstream' && !allowedBy(h))
    assert.deepEqual(left.map(where), [])
  })

  it('every allowlist entry is still used', () => {
    const used = new Set(hits.map(allowedBy).filter(Boolean))
    assert.deepEqual(ALLOWLIST.filter(e => !used.has(e)).map(e => `${e.category}: ${e.url}`), [])
  })
})

describe('the rules the check relies on', () => {
  it('reads links as the renderer ships them', () => {
    assert.equal(rewrite('https://hermes-agent.nousresearch.com/docs/user-guide/messaging/telegram'),
      'https://tavix.dev/docs/user-guide/messaging/telegram')
    assert.equal(rewrite('https://github.com/NousResearch/hermes-agent/issues'), 'https://github.com/AradHajari/vixi/issues')
  })

  it('classifies hosts', () => {
    assert.equal(classify('https://tavix.dev/docs'), 'site')
    assert.equal(classify('https://github.com/AradHajari/vixi/releases'), 'repo')
    assert.equal(classify('https://portal.nousresearch.com/billing'), 'upstream')
    assert.equal(classify('https://github.com/NousResearch/hermes-official-plugins'), 'upstream')
    assert.equal(classify('https://discord.gg/NousResearch'), 'upstream')
    assert.equal(classify('https://openrouter.ai/settings'), 'other')
  })

  it('knows the site serves the docs, legal, status and installer paths the app links to', () => {
    for (const p of ['/docs', '/docs/desktop', '/docs/user-guide/messaging/telegram', '/docs/reference/cli-commands',
      '/status', '/privacy', '/terms', '/support', '/install.sh', '/install.ps1', '/downloads', '/download/mac']) {
      assert.ok(routes.has(p), p)
    }
  })
})
