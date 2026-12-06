import type { StorePurchase } from '../core/store'
import { VixiShell } from '../native/vixi-shell'
import type { VixiApi } from './api'
import { HttpError } from './http'

/**
 * In-app purchases on the device side. The server decides the plan: every purchase goes to it
 * (it checks the purchase with Apple or Google), and only then is it finished with the store. A
 * purchase the server could not take yet stays unfinished, so the store hands it back on the next
 * launch and nobody pays without getting the plan.
 */

/** Confirm one purchase with the server and finish it. False when it should be retried later. */
export async function confirmAndFinish(api: VixiApi, purchase: StorePurchase): Promise<{ ok: boolean; plan?: string }> {
  try {
    const { plan } = await api.confirmPurchase(purchase)
    await VixiShell.storeFinish({ id: purchase.id }).catch(() => undefined)
    return { ok: true, plan }
  } catch (e) {
    // A purchase the server rejects for good (not this account's, not a Vixi product) is
    // finished too, or the store would hand it back forever. Anything else is retried.
    if (e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) {
      await VixiShell.storeFinish({ id: purchase.id }).catch(() => undefined)
    }
    return { ok: false }
  }
}

let syncing: Promise<void> | null = null

/** Send purchases the server has not seen (renewals, interrupted purchases, Ask to Buy). */
export function syncPendingPurchases(api: VixiApi): Promise<void> {
  syncing ??= (async () => {
    try {
      const { purchases } = await VixiShell.storePending()
      for (const p of purchases) await confirmAndFinish(api, p)
    } catch {
      // No store on this device, or it is unreachable: try again next launch.
    } finally {
      syncing = null
    }
  })()
  return syncing
}

export type PurchaseOutcome = { kind: 'done'; plan: string } | { kind: 'cancelled' } | { kind: 'pending' } | { kind: 'failed'; message: string }

export async function buy(api: VixiApi, productId: string, accountToken: string): Promise<PurchaseOutcome> {
  let purchase: StorePurchase | null
  try {
    ;({ purchase } = await VixiShell.storePurchase({ productId, accountToken }))
  } catch (e) {
    const code = (e as { code?: string }).code
    if (code === 'CANCELLED') return { kind: 'cancelled' }
    return { kind: 'failed', message: (e as Error).message || 'The purchase did not go through.' }
  }
  if (!purchase) return { kind: 'pending' }
  const result = await confirmAndFinish(api, purchase)
  return result.ok
    ? { kind: 'done', plan: result.plan ?? 'free' }
    : { kind: 'failed', message: 'Your purchase went through, but Vixi could not confirm it yet. It is applied automatically when you next open the app.' }
}

/** Restore purchases: every current subscription goes to the server again. */
export async function restore(api: VixiApi): Promise<{ restored: number }> {
  const { purchases } = await VixiShell.storeRestore()
  let restored = 0
  for (const p of purchases) if ((await confirmAndFinish(api, p)).ok) restored++
  return { restored }
}
