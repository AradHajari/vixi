// @vitest-environment jsdom
// The Nous services Vixi builds switch off or serve from Vixi, read through the upstream seams that honour the switches.
import { isHermesCloudUrl } from '@hermes/shared'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { VIXI_PROVIDER_ID, VIXI_SWITCHES } from '@vixi/services'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { $apiRequestScope } from '@/api/client'
import { openConnectorsAdmin } from '@/app/capabilities/connectors/data/portal'
import { hostedPhase } from '@/app/capabilities/connectors/derive'
import { HostedNotice } from '@/app/capabilities/connectors/hosted-notice'
import { PROVIDER_GROUPS } from '@/app/settings/constants'
import { SharedMetricsConsentStrip } from '@/components/shared-metrics/consent-strip'
import { en } from '@/i18n/en'
import * as externalLink from '@/lib/external-link'
import { transferAvailable } from '@/lib/hermes-cloud-agents'
import { providerDisplayName } from '@/lib/model-status-label'
import { bindDesktopMetrics, resetDesktopMetricsForTests } from '@/store/desktop-metrics'
import { $freeTierSignIn } from '@/store/free-tier-sign-in'
import type * as GatewayStore from '@/store/gateway'
import * as onboarding from '@/store/onboarding'
import { $activeGatewayProfile } from '@/store/profile'
import { $sharedMetricsConsent, sharedMetricsOfferPending } from '@/store/shared-metrics'

import { rebrandRuntimeText } from './catalog-copy'
import { $vixiSignedIn, connectorsSignIn } from './connectors'

const vixiAccount = vi.hoisted(() => ({ signed_in: false }))

const requestGateway = vi.hoisted(() => vi.fn())

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<typeof GatewayStore>()),
  requestGatewayForAgent: (...args: unknown[]) => requestGateway(...args)
}))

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
  it('asks the usage-stats question for Vixi, and shares only after the person opts in', async () => {
    // 'vixi': upstream's opt-in offer, sent to Vixi's ingest (app.tavix.dev/v1/telemetry, the backend's
    // DEFAULT_ENDPOINT; tests/vixi_nous_off/test_shared_metrics_defaults.py) instead of Nous's.
    expect(VIXI_SWITCHES.nousTelemetry).toBe('vixi')
    expect(sharedMetricsOfferPending({ enabled: false, send: false, decided: false })).toBe(true)
    expect(sharedMetricsOfferPending({ enabled: false, send: false, decided: true })).toBe(false)

    let stored = { enabled: false, send: false, decided: false }
    requestGateway.mockImplementation(async (_c: unknown, _p: unknown, method: string, params?: Record<string, unknown>) => {
      if (method === 'shared_metrics.set') {
        stored = { enabled: params?.enabled === true, send: params?.enabled === true && params.send === true, decided: true }
      }

      return stored
    })
    $apiRequestScope.set({ connectionId: null, profile: 'vixi' })
    resetDesktopMetricsForTests()
    bindDesktopMetrics(null, '|vixi')
    $activeGatewayProfile.set('vixi')
    $sharedMetricsConsent.set({ ...stored })

    // The words people see: the build's brand rules (off under vitest) turn upstream's copy into Vixi's.
    const copy = en.sharedMetrics
    expect(rebrandRuntimeText(copy.stripChoices.share)).toBe('Share with Vixi')
    expect(rebrandRuntimeText(copy.sendLabel)).toBe('Share usage stats with Vixi')
    expect(rebrandRuntimeText(copy.sending)).toMatch(/^If you share, Vixi sends stats to the Vixi team once a day/)
    for (const text of [copy.consentBody, copy.sending, copy.share, copy.sendLabel, copy.stripChoices.share]) {
      expect(rebrandRuntimeText(text)).not.toMatch(/Nous|Hermes/)
    }

    render(<SharedMetricsConsentStrip />)
    const share = await screen.findByRole('button', { name: copy.stripChoices.share })
    // Showing the question sends nothing and records no choice.
    expect(requestGateway.mock.calls.filter(([, , method]) => method === 'shared_metrics.set')).toEqual([])

    fireEvent.click(share)
    await waitFor(() =>
      expect(requestGateway).toHaveBeenCalledWith(null, 'vixi', 'shared_metrics.set', expect.objectContaining({ enabled: true, send: true }))
    )
    await waitFor(() => expect(sharedMetricsOfferPending($sharedMetricsConsent.get())).toBe(false))
    resetDesktopMetricsForTests()
    $sharedMetricsConsent.set(null)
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
