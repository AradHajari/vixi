// Hosted connectors in a Vixi build. Nous's hosted connectors are switched off (VIXI_SWITCHES.nousConnectors);
// the backend runs the same Connectors surface against Vixi's own broker on the account host instead
// (vixi/backend/connectors.py). The page, cards and dialogs are upstream's; only the sign-in they ask for
// and the web page they link to are Vixi's.
import { VIXI_HOSTS, VIXI_PROVIDER_ID, VIXI_SWITCHES } from '@vixi/services'

import type { HostedPhase } from '@/app/capabilities/connectors/types'
import { openFreeTierSignIn } from '@/store/free-tier-sign-in'
import { startManualProviderOAuth } from '@/store/onboarding'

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

/**
 * The phase the notice shows. The backend reports hosted connectors unavailable until there is a Vixi
 * credential (there is no guest identity), so on the desktop "unavailable" means "sign in to Vixi".
 */
export function vixiNoticePhase(phase: HostedPhase): HostedPhase {
  return vixiConnectors() && phase === 'unavailable' ? 'signedOut' : phase
}
