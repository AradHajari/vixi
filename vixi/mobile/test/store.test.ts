import { describe, expect, it } from 'vitest'
import { parseStoreState, planView, type StoreState } from '../src/core/store'

const products = [
  { id: 'vixi_plus_monthly', plan: 'plus', interval: 'month' as const },
  { id: 'vixi_plus_yearly', plan: 'plus', interval: 'year' as const },
  { id: 'vixi_pro_monthly', plan: 'pro', interval: 'month' as const },
  { id: 'vixi_pro_yearly', plan: 'pro', interval: 'year' as const },
]

function state(patch: Partial<StoreState> = {}): StoreState {
  return { apple: true, google: true, accountToken: 'tok', products, plan: 'free', billedBy: 'none', status: null, renews: null, ...patch }
}

const local = products.map((p) => ({ id: p.id, title: p.id, price: `$${p.id.length}` }))

describe('parseStoreState', () => {
  it('reads the server answer and drops malformed products', () => {
    const parsed = parseStoreState({
      apple: true,
      google: 'yes',
      accountToken: 'a-b',
      products: [...products, { id: 1 }, null, { id: 'x', plan: 'plus', interval: 'week' }],
      plan: 'plus',
      billedBy: 'paypal',
    })
    expect(parsed).toEqual(state({ google: false, accountToken: 'a-b', plan: 'plus' }))
  })

  it('rejects answers without a token', () => {
    expect(parseStoreState(null)).toBeNull()
    expect(parseStoreState({ products: [] })).toBeNull()
  })
})

describe('planView', () => {
  it('offers higher plans in this store only when the server turned it on', () => {
    const view = planView(state({ google: false }), 'apple', local)
    expect(view.kind).toBe('offer')
    expect(view.kind === 'offer' && view.offers.map((o) => o.productId)).toEqual(products.map((p) => p.id))
    expect(planView(state({ apple: false }), 'apple', local)).toEqual({ kind: 'plan', plan: 'free', note: null })
    expect(planView(state(), null, local)).toEqual({ kind: 'plan', plan: 'free', note: null })
  })

  it('offers only upgrades and only products the store knows', () => {
    const view = planView(state({ plan: 'plus' }), 'google', local.slice(0, 3))
    expect(view.kind === 'offer' && view.offers.map((o) => o.productId)).toEqual(['vixi_pro_monthly'])
    expect(planView(state({ plan: 'pro' }), 'google', local).kind).toBe('plan')
    expect(planView(state(), 'apple', []).kind).toBe('plan')
  })

  it('never sells to someone billed elsewhere, and never points elsewhere to buy', () => {
    const stripe = planView(state({ plan: 'plus', billedBy: 'stripe' }), 'apple', local)
    expect(stripe.kind).toBe('plan')
    expect(stripe.kind === 'plan' && stripe.note).not.toMatch(/https?:|tavix|web/i)
    expect(planView(state({ plan: 'plus', billedBy: 'google' }), 'apple', local)).toEqual({
      kind: 'plan',
      plan: 'plus',
      note: 'Your plan is billed through Google Play.',
    })
    // An organization's Team plan: nothing to buy.
    const team = parseStoreState({ ...state(), plan: 'team', billedBy: 'team' })
    expect(team && planView(team, 'apple', local)).toEqual({
      kind: 'plan',
      plan: 'team',
      note: 'Your organization provides your plan.',
    })
  })

  it('lets this store manage its own subscription', () => {
    expect(planView(state({ plan: 'pro', billedBy: 'apple', renews: '2027-01-01T00:00:00Z', status: 'active' }), 'apple', local)).toEqual({
      kind: 'managed',
      plan: 'pro',
      renews: '2027-01-01T00:00:00Z',
      status: 'active',
    })
  })
})
