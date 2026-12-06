// The desktop's Vixi hosts (services.ts) and the backend provider's (services.py) are two copies of
// one contract: this fails when they drift.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { isVixiCloudHost, VIXI_HOSTS, VIXI_LINKS, VIXI_PROVIDER_ID, VIXI_SWITCHES } from './services.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const python = readFileSync(path.join(here, '../plugins/model_providers/vixi/services.py'), 'utf8')
const pythonSwitches = readFileSync(path.join(here, '../backend/switches.py'), 'utf8')

const pyConstant = name => {
  const match = new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, 'm').exec(python)
  assert.ok(match, `${name} is missing from services.py`)

  return match[1]
}

describe('Vixi services', () => {
  it('agrees with the backend provider on every host', () => {
    assert.equal(VIXI_HOSTS.account, pyConstant('ACCOUNT_URL'))
    assert.equal(VIXI_HOSTS.models, pyConstant('MODELS_URL'))
    assert.equal(VIXI_HOSTS.site, pyConstant('SITE_URL'))
    assert.equal(VIXI_HOSTS.agentsDomain, pyConstant('AGENTS_DOMAIN'))
    assert.equal(VIXI_PROVIDER_ID, pyConstant('PROVIDER_ID'))
  })

  it('links only to Vixi hosts over https', () => {
    for (const url of Object.values(VIXI_LINKS)) {
      const { hostname, protocol } = new URL(url)
      assert.equal(protocol, 'https:', url)
      assert.ok(hostname === 'tavix.dev' || hostname.endsWith('.tavix.dev'), url)
    }
  })

  it('runs no Nous service (each is off or served by Vixi)', () => {
    for (const [name, on] of Object.entries(VIXI_SWITCHES)) assert.ok(on === false || on === 'vixi', name)
  })

  it('agrees with the backend on every switch', () => {
    const block = /^SWITCHES[^=]*=\s*\{([^}]*)\}/m.exec(pythonSwitches)
    assert.ok(block, 'SWITCHES is missing from vixi/backend/switches.py')
    const py = Object.fromEntries([...block[1].matchAll(/"(\w+)":\s*(True|False|"vixi")/g)].map(m => [m[1], m[2] === '"vixi"' ? 'vixi' : m[2] === 'True']))
    assert.deepEqual(py, { ...VIXI_SWITCHES })
  })

  it('recognises Vixi cloud agent hosts only', () => {
    assert.equal(isVixiCloudHost('ares.agents.tavix.dev'), true)
    assert.equal(isVixiCloudHost('ARES.agents.tavix.dev.'), true)
    assert.equal(isVixiCloudHost('agents.tavix.dev'), false)
    assert.equal(isVixiCloudHost('evilagents.tavix.dev'), false)
    assert.equal(isVixiCloudHost('ares.agents.tavix.dev.example.com'), false)
  })
})
