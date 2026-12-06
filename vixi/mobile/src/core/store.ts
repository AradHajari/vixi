/**
 * In-app purchases (vixi/CONTRACT.md "In-app purchases"): what the settings screen offers, from
 * the server's `GET /api/me/store` and the products the device's store returns. Pure, so the
 * store rules are tested: no purchase unless the server turned this store on, and none for a
 * plan billed somewhere else.
 */

export type StoreName = 'apple' | 'google'
export type BilledBy = 'none' | 'stripe' | 'team' | StoreName

export interface StoreState {
  apple: boolean
  google: boolean
  accountToken: string
  products: { id: string; plan: string; interval: 'month' | 'year' }[]
  plan: string
  billedBy: BilledBy
  status: string | null
  renews: string | null
}

/** A product as the device's store describes it (localised title and price). */
export interface StoreProduct {
  id: string
  title: string
  price: string
}

export type StorePurchase =
  | { store: 'apple'; id: string; signedTransaction: string }
  | { store: 'google'; id: string; productId: string; purchaseToken: string }

export function parseStoreState(data: unknown): StoreState | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  if (typeof d.accountToken !== 'string' || !Array.isArray(d.products)) return null
  const products = d.products.flatMap((p): StoreState['products'] => {
    if (!p || typeof p !== 'object') return []
    const { id, plan, interval } = p as Record<string, unknown>
    if (typeof id !== 'string' || typeof plan !== 'string' || (interval !== 'month' && interval !== 'year')) return []
    return [{ id, plan, interval }]
  })
  const billedBy = d.billedBy === 'stripe' || d.billedBy === 'team' || d.billedBy === 'apple' || d.billedBy === 'google' ? d.billedBy : 'none'
  return {
    apple: d.apple === true,
    google: d.google === true,
    accountToken: d.accountToken,
    products,
    plan: typeof d.plan === 'string' ? d.plan : 'free',
    billedBy,
    status: typeof d.status === 'string' ? d.status : null,
    renews: typeof d.renews === 'string' ? d.renews : null,
  }
}

export interface PlanOffer {
  productId: string
  plan: string
  interval: 'month' | 'year'
  title: string
  price: string
}

export type PlanView =
  /** Show the plan only: this store is off, or the device cannot buy. */
  | { kind: 'plan'; plan: string; note: string | null }
  /** Billed by this device's store: a Manage button, no purchase. */
  | { kind: 'managed'; plan: string; renews: string | null; status: string | null }
  /** Offer the plans this store sells. */
  | { kind: 'offer'; plan: string; offers: PlanOffer[] }

const PLAN_ORDER = ['free', 'plus', 'pro']

/**
 * What to show for plans in the app. `device` is the store this build can use (null: none).
 * Never a link or mention of buying elsewhere: store rules forbid steering to other payment.
 */
export function planView(state: StoreState, device: StoreName | null, products: StoreProduct[]): PlanView {
  const plan = state.plan
  if (state.billedBy === 'stripe') return { kind: 'plan', plan, note: 'Your plan is billed through your Vixi account.' }
  if (state.billedBy === 'team') return { kind: 'plan', plan, note: 'Your organization provides your plan.' }
  if (state.billedBy !== 'none') {
    if (state.billedBy === device) return { kind: 'managed', plan, renews: state.renews, status: state.status }
    return {
      kind: 'plan',
      plan,
      note: state.billedBy === 'apple' ? 'Your plan is billed through the App Store.' : 'Your plan is billed through Google Play.',
    }
  }
  if (!device || !state[device]) return { kind: 'plan', plan, note: null }
  const rank = PLAN_ORDER.indexOf(plan)
  const offers = state.products.flatMap((p) => {
    const product = products.find((x) => x.id === p.id)
    if (!product || PLAN_ORDER.indexOf(p.plan) <= rank) return []
    return [{ productId: p.id, plan: p.plan, interval: p.interval, title: product.title, price: product.price }]
  })
  return offers.length ? { kind: 'offer', plan, offers } : { kind: 'plan', plan, note: null }
}

export function planName(plan: string): string {
  return plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : 'Free'
}
