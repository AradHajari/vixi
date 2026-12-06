// Hosted connectors in a Vixi build. Nous's hosted connectors are switched off (VIXI_SWITCHES.nousConnectors);
// the backend runs the same Connectors surface against Vixi's own broker on the account host instead
// (vixi/backend/connectors.py). The page, cards and dialogs are upstream's; only the sign-in they ask for
// and the web page they link to are Vixi's.
import { useStore } from '@nanostores/react'
import { VIXI_HOSTS, VIXI_PROVIDER_ID, VIXI_SWITCHES } from '@vixi/services'
import { atom } from 'nanostores'
import { useEffect } from 'react'

import type { HostedPhase } from '@/app/capabilities/connectors/types'
import { openFreeTierSignIn } from '@/store/free-tier-sign-in'
import { $desktopOnboarding, startManualProviderOAuth } from '@/store/onboarding'

import { getVixiAccount } from './api'

/** True when hosted connectors run against Vixi's broker. */
export function vixiConnectors(): boolean {
  return !VIXI_SWITCHES.nousConnectors
}

/** The sign-in a hosted connector needs: the Vixi account, or upstream's Nous sign-in. */
export function connectorsSignIn(): void {
  if (vixiConnectors()) {
    startManualProviderOAuth(VIXI_PROVIDER_ID)
  } else {
    openFreeTierSignIn()
  }
}

/** The account page listing the connected apps (upstream opens the Nous portal's). */
export const VIXI_CONNECTIONS_URL = `${VIXI_HOSTS.account}/connections`

/** Whether this backend is signed in to Vixi; null until read (the notice then shows upstream's phase). */
export const $vixiSignedIn = atom<boolean | null>(null)

export async function refreshVixiSignedIn(): Promise<void> {
  try {
    $vixiSignedIn.set((await getVixiAccount()).signed_in === true)
  } catch {
    $vixiSignedIn.set(null)
  }
}

/**
 * The phase the notice shows. The backend reports hosted connectors unavailable until there is a Vixi
 * credential (there is no guest identity), so signed out of Vixi "unavailable" means "sign in to Vixi".
 * Signed in, it is upstream's unavailable state (connectors turned off in config).
 */
export function vixiNoticePhase(phase: HostedPhase, signedIn: boolean | null): HostedPhase {
  return vixiConnectors() && phase === 'unavailable' && signedIn === false ? 'signedOut' : phase
}

/** `vixiNoticePhase` with the sign-in state read (and re-read after the sign-in overlay closes). */
export function useVixiNoticePhase(phase: HostedPhase): HostedPhase {
  const signedIn = useStore($vixiSignedIn)
  const on = vixiConnectors()

  useEffect(() => {
    if (!on) {
      return
    }

    void refreshVixiSignedIn()
    let manual = $desktopOnboarding.get().manual

    return $desktopOnboarding.listen(next => {
      if (manual && !next.manual) {
        void refreshVixiSignedIn()
      }

      manual = next.manual
    })
  }, [on])

  return vixiNoticePhase(phase, signedIn)
}
