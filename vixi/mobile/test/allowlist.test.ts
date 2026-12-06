import { describe, expect, it } from 'vitest'
import { allowNavigationEntries, appOrigin, resolveEnv } from '../src/config/env'
import { agentSlug, classifyUrl, isAllowedInApp, isOwnAgentUrl, normaliseAgentUrl } from '../src/core/allowlist'

const prod = resolveEnv({ env: 'production' })
const staging = resolveEnv({ env: 'staging' })
const dev = resolveEnv({ env: 'dev' })
const lan = resolveEnv({ env: 'dev', baseDomain: '192.168.1.20.nip.io:8080' })

describe('resolveEnv', () => {
  it('uses the CONTRACT hosts', () => {
    expect(appOrigin(prod)).toBe('https://app.tavix.dev')
    expect(appOrigin(staging)).toBe('https://staging-app.tavix.dev')
    expect(appOrigin(dev)).toBe('http://app.localhost:8787')
    expect(appOrigin(lan)).toBe('http://app.192.168.1.20.nip.io:8080')
  })

  it('defaults to production and rejects unknown names', () => {
    expect(resolveEnv().name).toBe('production')
    expect(() => resolveEnv({ env: 'prod' })).toThrow(/Unknown VIXI_ENV/)
    expect(() => resolveEnv({ env: 'dev', baseDomain: 'bad host:x' })).toThrow(/Invalid/)
  })

  it('lets dev use https', () => {
    expect(appOrigin(resolveEnv({ env: 'dev', baseDomain: 'vixi.test', devScheme: 'https' }))).toBe('https://app.vixi.test')
  })

  it('builds native allowNavigation entries', () => {
    expect(allowNavigationEntries(prod)).toEqual(['app.tavix.dev', '*.agents.tavix.dev'])
    expect(allowNavigationEntries(staging)).toEqual(['staging-app.tavix.dev', '*.agents.tavix.dev'])
    expect(allowNavigationEntries(dev)).toEqual([
      'app.localhost',
      '*.agents.localhost',
      'http://app.localhost:8787',
      'http://*.agents.localhost:8787',
    ])
  })
})

describe('allowlist', () => {
  it.each([
    ['https://app.tavix.dev/', 'app'],
    ['https://app.tavix.dev/oauth2/authorize?x=1', 'app'],
    ['https://arad.agents.tavix.dev/', 'agent'],
    ['https://ARAD.agents.tavix.dev/sessions/1', 'agent'],
    ['https://a-1.agents.tavix.dev', 'agent'],
    ['http://arad.agents.tavix.dev/', 'other'],
    ['https://arad.agents.tavix.dev:8443/', 'other'],
    ['https://arad.agents.tavix.dev:443/', 'agent'],
    ['https://agents.tavix.dev/', 'other'],
    ['https://x.y.agents.tavix.dev/', 'other'],
    ['https://-bad.agents.tavix.dev/', 'other'],
    ['https://staging-arad.agents.tavix.dev/', 'other'],
    ['https://tavix.dev/', 'other'],
    ['https://app.tavix.dev.evil.com/', 'other'],
    ['https://evilagents.tavix.dev/', 'other'],
    ['https://user:pw@app.tavix.dev/', 'other'],
    ['javascript:alert(1)', 'other'],
    ['vixi://open?url=x', 'other'],
    ['not a url', 'other'],
  ])('production %s → %s', (url, kind) => {
    expect(classifyUrl(url, prod)).toBe(kind)
  })

  it('applies the staging prefix', () => {
    expect(classifyUrl('https://staging-app.tavix.dev/', staging)).toBe('app')
    expect(classifyUrl('https://staging-arad.agents.tavix.dev/', staging)).toBe('agent')
    expect(classifyUrl('https://arad.agents.tavix.dev/', staging)).toBe('other')
    expect(classifyUrl('https://app.tavix.dev/', staging)).toBe('other')
  })

  it('matches dev hosts with their port', () => {
    expect(isAllowedInApp('http://app.localhost:8787/x', dev)).toBe(true)
    expect(isAllowedInApp('http://demo.agents.localhost:8787/', dev)).toBe(true)
    expect(isAllowedInApp('http://demo.agents.localhost:9999/', dev)).toBe(false)
    expect(isAllowedInApp('http://demo.agents.localhost/', dev)).toBe(false)
    expect(isAllowedInApp('https://demo.agents.localhost:8787/', dev)).toBe(false)
  })

  it('extracts slugs', () => {
    expect(agentSlug('arad.agents.tavix.dev', prod)).toBe('arad')
    expect(agentSlug('staging-arad.agents.tavix.dev', staging)).toBe('arad')
    expect(agentSlug('arad.agents.tavix.dev.evil', prod)).toBeNull()
  })

  it('checks the own agent origin', () => {
    const own = 'https://arad.agents.tavix.dev/'
    expect(isOwnAgentUrl('https://arad.agents.tavix.dev/sessions/2', own, prod)).toBe(true)
    expect(isOwnAgentUrl('https://bob.agents.tavix.dev/', own, prod)).toBe(false)
    expect(isOwnAgentUrl('https://app.tavix.dev/', own, prod)).toBe(false)
  })

  it('normalises agent URLs from the API', () => {
    expect(normaliseAgentUrl('https://arad.agents.tavix.dev', prod)).toBe('https://arad.agents.tavix.dev/')
    expect(normaliseAgentUrl('https://arad.agents.tavix.dev/#x', prod)).toBe('https://arad.agents.tavix.dev/')
    expect(normaliseAgentUrl('https://evil.example/', prod)).toBeNull()
    expect(normaliseAgentUrl(42, prod)).toBeNull()
  })
})
