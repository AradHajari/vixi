// The Nous Portal row in the desktop app: the Vixi account sits exactly in upstream's Nous slot (featured, with
// the "Recommended" badge) and the Nous Portal is offered nowhere (vixi/backend/nous_portal.py on the backend).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { VIXI_PROVIDER_ID, VIXI_SWITCHES } from './services.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const onboarding = path.join(here, '../../apps/desktop/src/components/onboarding')
const providersSource = readFileSync(path.join(onboarding, 'providers.tsx'), 'utf8')
const indexSource = readFileSync(path.join(onboarding, 'index.tsx'), 'utf8')

// Upstream's PROVIDER_ORDER (apps/desktop/src/components/onboarding/providers.tsx before Vixi's edit).
const UPSTREAM_ORDER = ['nous', 'openai-codex', 'minimax-oauth', 'qwen-oauth', 'xai-oauth', 'anthropic', 'claude-code']

function providerOrder() {
  const block = /const PROVIDER_ORDER[^=]*=\s*\{([^}]*)\}/.exec(providersSource)
  assert.ok(block, 'PROVIDER_ORDER is missing from onboarding/providers.tsx')

  return [...block[1].matchAll(/['"]?([\w-]+)['"]?\s*:\s*(\d+)/g)]
    .map(m => [m[1], Number(m[2])])
    .sort((a, b) => a[1] - b[1])
}

describe('Nous Portal row', () => {
  it('is off', () => {
    assert.equal(VIXI_SWITCHES.nousPortal, false)
  })

  it('puts Vixi exactly where upstream puts Nous, and lists no Nous', () => {
    const order = providerOrder()
    assert.deepEqual(
      order.map(([id]) => id),
      UPSTREAM_ORDER.map(id => (id === 'nous' ? VIXI_PROVIDER_ID : id))
    )
    assert.deepEqual(
      order.map(([, rank]) => rank),
      UPSTREAM_ORDER.map((_, i) => i)
    )
  })

  it('features the Vixi account with the Recommended badge', () => {
    assert.match(indexSource, /export const FEATURED_ID = VIXI_PROVIDER_ID/)
    assert.match(providersSource, /t\.onboarding\.recommended/)
    assert.match(providersSource, /<ProviderLogo providerId=\{provider\.id\} \/>/)
  })

  it('drops the Nous row from every sorted provider list unless the switch is on or it is signed in', () => {
    assert.match(
      providersSource,
      /p\.id !== 'nous' \|\| VIXI_SWITCHES\.nousPortal \|\| Boolean\(p\.status\?\.logged_in\)/
    )
    assert.match(providersSource, /providers\.filter\(offered\)\.sort/)
  })
})
