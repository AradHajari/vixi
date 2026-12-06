import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { it } from 'node:test'

const require = createRequire(import.meta.url)
const tokens = require('../brand/tokens.json')

const identityFor = (variant) => {
  const file = require.resolve('../../apps/desktop/product-identity.cjs')
  const saved = { ...process.env }
  try {
    for (const key of ['HERMES_DESKTOP_VARIANT', 'HERMES_PAYLOAD_TAG', 'HERMES_BUILD_COMMIT']) delete process.env[key]
    if (variant) process.env.HERMES_DESKTOP_VARIANT = variant
    delete require.cache[file]
    return require(file)
  } finally {
    process.env = saved
    delete require.cache[file]
  }
}

it('the shipped (bundled) identity matches the brand tokens', () => {
  const id = identityFor('bundled')
  assert.equal(id.displayName, tokens.identity.pascal)
  assert.equal(id.appId, tokens.identity.appId)
  assert.match(id.msixAppIdWithOrg, /^VixiAI\.Vixi/)
  // cliName stays upstream's: it keys the update channel identity (an installed canary compares it across
  // versions), names suffixed Windows executables and the canonical payload command, and gateway checks
  // match it. `vixi` is published beside it from the same payload (launchers.test.mjs).
  assert.equal(id.cliName, 'hermes')
})

it('source checkouts are Vixi Dev, never sharing an install identity', () => {
  const dev = identityFor('')
  assert.equal(dev.displayName, `${tokens.identity.pascal} Dev`)
  assert.notEqual(dev.appId, identityFor('bundled').appId)
})

it('the packaging values match the brand tokens', async () => {
  const { readFile } = await import('node:fs/promises')
  const config = await readFile(new URL('../../apps/desktop/electron-builder.config.cjs', import.meta.url), 'utf8')
  assert.match(config, new RegExp(`company: '${tokens.name.company}'`))
  assert.match(config, new RegExp(`supportEmail: '${tokens.identity.supportEmail}'`))
  const msix = await readFile(new URL('../../scripts/msix-shared.mjs', import.meta.url), 'utf8')
  assert.match(msix, new RegExp(`\\|\\| 'CN=${tokens.name.company}'`))
})
