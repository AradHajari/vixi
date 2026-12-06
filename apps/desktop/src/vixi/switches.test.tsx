// @vitest-environment jsdom
// The Nous services Vixi builds switch off, read through the upstream seams that honour the switches.
import { isHermesCloudUrl } from '@hermes/shared'
import { cleanup, render, waitFor } from '@testing-library/react'
import { VIXI_PROVIDER_ID } from '@vixi/services'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { openConnectorsAdmin } from '@/app/capabilities/connectors/data/portal'
import { hostedPhase } from '@/app/capabilities/connectors/derive'
import { HostedNotice } from '@/app/capabilities/connectors/hosted-notice'
import { PROVIDER_GROUPS } from '@/app/settings/constants'
import * as externalLink from '@/lib/external-link'
import { transferAvailable } from '@/lib/hermes-cloud-agents'
import { providerDisplayName } from '@/lib/model-status-label'
import { $freeTierSignIn } from '@/store/free-tier-sign-in'
import * as onboarding from '@/store/onboarding'
import { sharedMetricsOfferPending } from '@/store/shared-metrics'

import { $vixiSignedIn, connectorsSignIn } from './connectors'

const vixiAccount = vi.hoisted(() => ({ signed_in: false }))

vi.mock('./api', async real => ({
  ...((await real()) as object),
  getVixiAccount: async () => ({ ...vixiAccount })
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  $vixiSignedIn.set(null)
})

describe('Nous services in a Vixi build', () => {
  it('never asks the usage-stats question', () => {
    expect(sharedMetricsOfferPending({ decided: false } as Parameters<typeof sharedMetricsOfferPending>[0])).toBe(false)
  })

  it("serves hosted connectors from Vixi's broker, asking for the Vixi sign-in when signed out", async () => {
    expect(hostedPhase({ available: true, errored: false, pending: false, reason: null })).toBe('ready')
    vixiAccount.signed_in = false
    const signedOut = render(<HostedNotice hasGuest={false} phase="unavailable" />)
    await waitFor(() => expect(signedOut.container.textContent).toMatch(/Sign in/))
    signedOut.unmount()
    expect(render(<HostedNotice hasGuest={false} phase="ready" />).container.textContent).toBe('')
  })

  it('shows upstream\'s unavailable state to a signed-in user who turned connectors off', async () => {
    vixiAccount.signed_in = true
    const view = render(<HostedNotice hasGuest={false} phase="unavailable" />)
    await waitFor(() => expect($vixiSignedIn.get()).toBe(true))
    expect(view.container.textContent).not.toMatch(/Sign in/)
    expect(view.container.textContent).toMatch(/not available/)
  })

  it('signs in to Vixi and opens the Vixi account page for connected apps', () => {
    const signIn = vi.spyOn(onboarding, 'startManualProviderOAuth').mockImplementation(() => undefined)
    const open = vi.spyOn(externalLink, 'openExternalLink').mockImplementation(() => undefined)

    connectorsSignIn()
    void openConnectorsAdmin()

    expect(signIn).toHaveBeenCalledWith(VIXI_PROVIDER_ID)
    expect(open).toHaveBeenCalledWith('https://app.tavix.dev/connections')
    expect($freeTierSignIn.get().status).toBe('closed')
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
