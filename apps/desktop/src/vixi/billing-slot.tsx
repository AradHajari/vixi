// The Settings billing slot: Vixi Account (plans live on app.tavix.dev), or upstream's Nous billing page when
// VIXI_SWITCHES.nousBilling is on (off in builds; tests of the Nous page turn it on). vixi/UPSTREAM-EDITS.md.
import { VIXI_SWITCHES } from '@vixi/services'

import { BillingSettings } from '@/app/settings/billing'
import { deriveBillingView, useBillingState, useSubscriptionState } from '@/app/settings/billing/use-billing-state'
import { VixiAccountSettings } from '@/vixi/account-settings'

const nousBilling = (): boolean => VIXI_SWITCHES.nousBilling === true

/** Whether the in-app plan catalog is reachable. Without Nous billing there is none and nothing is read. */
export function useCanViewPlans(): boolean {
  const on = nousBilling()
  const billing = useBillingState(on)
  const subscription = useSubscriptionState(on)
  const view = deriveBillingView(billing.data, subscription.data)

  return on && view.status === 'normal' && Boolean(view.plan?.action)
}

export function BillingSlot() {
  return nousBilling() ? <BillingSettings /> : <VixiAccountSettings />
}
