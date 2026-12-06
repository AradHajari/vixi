import { describe, expect, it } from 'vitest'

import { normalizeHermesOpenString } from './hermes-open-target'
import {
  isVixiCloudAgentHost,
  isVixiOpenLink,
  resolveVixiOpenLink,
  VIXI_OPEN_URL_MAX_LENGTH,
  type VixiOpenConnection
} from './vixi-open-link'

const connections: VixiOpenConnection[] = [
  { id: 'local', kind: 'local' },
  { id: 'cloud-1', kind: 'cloud', url: 'https://alice.agents.tavix.dev' },
  { id: 'homelab', kind: 'remote', url: 'http://homelab.lan:9119/' },
  { id: 'proxied', kind: 'remote', url: 'https://box.example.com/hermes/' },
  { id: 'ssh-1', kind: 'ssh' }
]

describe('vixi:// in-app targets', () => {
  it('maps vixi:// plugin and open links like hermes:// ones', () => {
    expect(normalizeHermesOpenString('vixi://index-network/intent/1?focus=true')).toBe(
      '/index-network/intent/1?focus=true'
    )
    expect(normalizeHermesOpenString('vixi://open/settings/plugins')).toBe('/settings/plugins')
    expect(normalizeHermesOpenString('vixi://blueprint/morning-brief')).toBeNull()
    expect(normalizeHermesOpenString('hermes://open/settings/plugins')).toBe('/settings/plugins')
  })
})

describe('isVixiOpenLink', () => {
  it('claims only the bare open host with a url param', () => {
    expect(isVixiOpenLink({ kind: 'open', name: '', params: { url: 'https://x' } })).toBe(true)
    expect(isVixiOpenLink({ kind: 'open', name: '', params: { url: '' } })).toBe(true)
    expect(isVixiOpenLink({ kind: 'open', name: 'settings', params: { url: 'https://x' } })).toBe(false)
    expect(isVixiOpenLink({ kind: 'open', name: '', params: {} })).toBe(false)
    expect(isVixiOpenLink({ kind: 'plugin', name: '', params: { url: 'https://x' } })).toBe(false)
  })
})

describe('resolveVixiOpenLink', () => {
  it('opens the saved cloud agent and keeps the hash route', () => {
    expect(resolveVixiOpenLink('https://alice.agents.tavix.dev/#/settings?tab=vault', connections)).toEqual({
      type: 'open',
      connectionId: 'cloud-1',
      path: '/settings?tab=vault'
    })
  })

  it('keeps a plain path and query, and the root', () => {
    expect(resolveVixiOpenLink('https://alice.agents.tavix.dev/session/abc?x=1', connections)).toEqual({
      type: 'open',
      connectionId: 'cloud-1',
      path: '/session/abc?x=1'
    })
    expect(resolveVixiOpenLink('https://ALICE.agents.tavix.dev', connections)).toEqual({
      type: 'open',
      connectionId: 'cloud-1',
      path: '/'
    })
  })

  it('opens any saved remote connection, below its base path', () => {
    expect(resolveVixiOpenLink('http://homelab.lan:9119/#/agents', connections)).toEqual({
      type: 'open',
      connectionId: 'homelab',
      path: '/agents'
    })
    expect(resolveVixiOpenLink('https://box.example.com/hermes/settings', connections)).toEqual({
      type: 'open',
      connectionId: 'proxied',
      path: '/settings'
    })
  })

  it('refuses hosts that are not saved connections', () => {
    expect(resolveVixiOpenLink('https://evil.example.com/#/settings', connections)).toEqual({
      type: 'refused',
      reason: 'not-allowed'
    })
    // Same host, different scheme or port: not the saved origin.
    expect(resolveVixiOpenLink('https://homelab.lan:9119/', connections).type).toBe('refused')
    expect(resolveVixiOpenLink('http://alice.agents.tavix.dev/', connections).type).toBe('refused')
    expect(resolveVixiOpenLink('https://alice.agents.tavix.dev:8443/', connections).type).toBe('refused')
    // Look-alike hosts.
    expect(resolveVixiOpenLink('https://alice.agents.tavix.dev.evil.com/', connections)).toEqual({
      type: 'refused',
      reason: 'not-allowed'
    })
  })

  it('says a Vixi cloud agent that is not connected yet is not connected', () => {
    expect(resolveVixiOpenLink('https://bob.agents.tavix.dev/#/', connections)).toEqual({
      type: 'refused',
      reason: 'not-connected'
    })
    expect(resolveVixiOpenLink('https://bob.agents.localhost/', connections)).toEqual({
      type: 'refused',
      reason: 'not-allowed'
    })
    expect(resolveVixiOpenLink('https://bob.agents.localhost/', connections, { dev: true })).toEqual({
      type: 'refused',
      reason: 'not-connected'
    })
    expect(isVixiCloudAgentHost('.agents.tavix.dev')).toBe(false)
  })

  it('refuses malformed and unsafe links', () => {
    for (const raw of [
      undefined,
      '',
      '   ',
      'not a url',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'vixi://open?url=https://alice.agents.tavix.dev',
      `https://alice.agents.tavix.dev/#/${'a'.repeat(VIXI_OPEN_URL_MAX_LENGTH)}`
    ]) {
      expect(resolveVixiOpenLink(raw, connections), String(raw)).toEqual({ type: 'refused', reason: 'malformed' })
    }

    // An allowed host with a route that smuggles a scheme or traversal.
    expect(resolveVixiOpenLink('https://alice.agents.tavix.dev/#//evil.com', connections)).toEqual({
      type: 'refused',
      reason: 'malformed'
    })
    expect(resolveVixiOpenLink('https://alice.agents.tavix.dev/#/a/../b', connections).type).toBe('refused')
    expect(resolveVixiOpenLink('https://alice.agents.tavix.dev/#/x:y', connections).type).toBe('refused')
    // Credentials are never forwarded.
    expect(resolveVixiOpenLink('https://u:p@alice.agents.tavix.dev/', connections)).toEqual({
      type: 'refused',
      reason: 'not-allowed'
    })
  })
})
