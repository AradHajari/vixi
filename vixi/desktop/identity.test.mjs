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

it('the build-time identity names Vixi AI', () => {
  const build = require('./identity.cjs')
  assert.equal(build.company, tokens.name.company)
  assert.equal(build.releaseRepo.split('/').length, 2)
})
