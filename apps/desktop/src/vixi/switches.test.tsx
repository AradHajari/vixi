// @vitest-environment jsdom
// The Nous services Vixi builds switch off, read through the upstream seams that honour the switches.
import { isHermesCloudUrl } from '@hermes/shared'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { hostedPhase } from '@/app/capabilities/connectors/derive'
import { HostedNotice } from '@/app/capabilities/connectors/hosted-notice'
import { PROVIDER_GROUPS } from '@/app/settings/constants'
import { transferAvailable } from '@/lib/hermes-cloud-agents'
import { providerDisplayName } from '@/lib/model-status-label'
import { sharedMetricsOfferPending } from '@/store/shared-metrics'

afterEach(cleanup)

describe('Nous services in a Vixi build', () => {
  it('never asks the usage-stats question', () => {
    expect(sharedMetricsOfferPending({ decided: false } as Parameters<typeof sharedMetricsOfferPending>[0])).toBe(false)
  })

  it('treats hosted connectors as unavailable and says nothing about them', () => {
    expect(hostedPhase({ available: true, errored: false, pending: false, reason: null })).toBe('unavailable')
    expect(render(<HostedNotice hasGuest phase="signedOut" />).container.textContent).toBe('')
  })

  it('offers no Backup to Cloud transfer', () => {
    expect(transferAvailable()).toBe(false)
  })

  it('reads a Vixi cloud agent as a cloud host', () => {
    expect(isHermesCloudUrl('https://ada.agents.tavix.dev')).toBe(true)
    expect(isHermesCloudUrl('https://agents.tavix.dev.example.com')).toBe(false)
  })

  it('lists Vixi ahead of Nous Portal, which keeps only its provider name', () => {
    const vixi = PROVIDER_GROUPS.find(group => group.prefix === 'VIXI_')
    const nous = PROVIDER_GROUPS.find(group => group.prefix === 'NOUS_')

    expect(vixi && nous && vixi.priority < nous.priority).toBe(true)
    expect(nous?.description).not.toMatch(/Nous|Hermes/)
    expect(providerDisplayName('vixi')).toBe('Vixi')
  })
})
