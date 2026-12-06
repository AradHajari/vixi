import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { it } from 'node:test'

const require = createRequire(import.meta.url)
const tokens = require('../brand/tokens.json')

it('the shipped product identity matches the brand tokens', () => {
  const id = require('../../apps/desktop/product-identity.cjs')
  assert.equal(id.displayName, tokens.identity.pascal)
  assert.equal(id.appId, tokens.identity.appId)
  assert.match(id.msixAppIdWithOrg, /^VixiAI\.Vixi/)
  assert.equal(id.cliName, 'hermes') // the CLI keeps upstream's command name (vixi/UPSTREAM-EDITS.md)
})

it('the packaging values match the brand tokens', async () => {
  const { readFile } = await import('node:fs/promises')
  const config = await readFile(new URL('../../apps/desktop/electron-builder.config.cjs', import.meta.url), 'utf8')
  assert.match(config, new RegExp(`company: '${tokens.name.company}'`))
  assert.match(config, new RegExp(`supportEmail: '${tokens.identity.supportEmail}'`))
  const msix = await readFile(new URL('../../scripts/msix-shared.mjs', import.meta.url), 'utf8')
  assert.match(msix, new RegExp(`\\|\\| 'CN=${tokens.name.company}'`))
})
