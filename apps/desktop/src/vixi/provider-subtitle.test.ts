import { describe, expect, it } from 'vitest'

import { providerSubtitle } from '@/components/onboarding/providers'
import { makeOAuthProvider } from '@/test/oauth-provider'

const t = {
  onboarding: { featuredPitch: 'Ton compte Vixi', flowSubtitles: { pkce: 'Sign in in your browser' } }
} as unknown as Parameters<typeof providerSubtitle>[1]

describe('providerSubtitle', () => {
  it("shows the Vixi account's localized pitch, not the backend's English card subtitle", () => {
    const vixi = { ...makeOAuthProvider('vixi', 'Vixi'), subtitle: 'Sign in with your Vixi account' }

    expect(providerSubtitle(vixi, t)).toBe('Ton compte Vixi')
  })

  it("keeps every other provider's subtitle, then the flow's", () => {
    expect(providerSubtitle({ ...makeOAuthProvider('xai-oauth'), subtitle: 'Grok' }, t)).toBe('Grok')
    expect(providerSubtitle(makeOAuthProvider('xai-oauth'), t)).toBe('Sign in in your browser')
  })
})
