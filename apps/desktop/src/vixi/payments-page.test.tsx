// @vitest-environment jsdom
// The Vixi Payments ledger page (vixi/desktop/plugins/vixi-payments/plugin.js): off by default,
// adds its stylesheet only once rendered, shows limits, month spend and purchases from the agent
// plugin's routes, saves edited limits, and says where to turn it on when the routes are missing.
import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { isValidElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// @ts-expect-error -- a plain-JS plugin module, outside the renderer's typed sources
import { LOCALES as PLUGIN_LOCALES } from '../../../../vixi/desktop/plugins/vixi-payments/plugin.js'
import { discoverBundledPlugins } from '../contrib/plugins'
import { $pluginDecisions, $pluginRecords, setPluginEnabled } from '../contrib/plugins-store'
import { registry } from '../contrib/registry'
import { BUNDLED_LOCALES } from '../i18n'
import { queryClient } from '../lib/query-client'

const rest = vi.hoisted(() => vi.fn())

vi.mock('../contrib/runtime-loader', () => ({ watchRuntimePlugins: vi.fn() }))
vi.mock('@/hermes', async importOriginal => ({
  ...(await importOriginal<object>()),
  pluginRest: (pluginId: string, path: string, opts?: unknown) => rest(pluginId, path, opts)
}))

const OVERVIEW = {
  mode: 'test',
  currency: 'USD',
  month: { spent: '62.40 USD', limit: '300.00 USD', left: '237.60 USD', fraction: 0.208, blocked: false },
  per_purchase_limit: '100.00 USD',
  merchants: [{ domain: 'amazon.com', spent: '42.40 USD', limit: '50.00 USD', left: '7.60 USD', fraction: 0.848, blocked: false }],
  categories: [{ category: 'travel', spent: '0.00 USD', limit: '0.00 USD', left: '0.00 USD', fraction: null, blocked: true }],
  category_choices: ['groceries', 'travel', 'other'],
  settings: { per_purchase_limit: '100', monthly_limit: '300', merchant_limits: { 'amazon.com': '50' }, category_limits: { travel: '0' } },
  purchases: [
    { id: 'pur_1', created_at: '2026-12-05T15:00:00+00:00', status: 'completed', route: 'card', merchant: 'Amazon', domain: 'amazon.com',
      category: 'shopping', purpose: 'USB-C cable', amount: '42.40 USD', charged: '42.40 USD', reference: '113-55', receipt_url: null, reason: null, approved_until: null },
    { id: 'pur_2', created_at: '2026-12-06T09:00:00+00:00', status: 'refused', route: 'card', merchant: 'Air Example', domain: 'air.example',
      category: 'travel', purpose: 'Flight', amount: '20.00 USD', charged: null, reference: null, receipt_url: null,
      reason: "Purchases in the 'travel' category are blocked by your spending settings.", approved_until: null }
  ]
}

function page(): ReactElement {
  const contribution = registry.getArea('routes').find(item => item.source === 'plugin:vixi-payments')
  const element = contribution?.render?.()

  if (!isValidElement(element)) {
    throw new Error('Vixi Payments did not contribute its page')
  }

  return <QueryClientProvider client={queryClient}>{element}</QueryClientProvider>
}

beforeEach(() => {
  queryClient.clear()
  rest.mockReset()
  $pluginDecisions.set({ accent: false, kanban: false, 'hermes-bots': false, radio: false })
})

afterEach(async () => {
  cleanup()
  await setPluginEnabled('vixi-payments', false)
})

describe('Vixi Payments page', () => {
  it('is off by default and leaves the document alone until its page renders', async () => {
    const styles = window.document.head.querySelectorAll('style').length
    discoverBundledPlugins()
    expect($pluginRecords.get()['vixi-payments']).toMatchObject({ kind: 'bundled', status: 'disabled' })
    expect(registry.getArea('routes').some(item => item.source === 'plugin:vixi-payments')).toBe(false)

    await setPluginEnabled('vixi-payments', true)
    expect(registry.getArea('sidebar.nav').some(item => item.source === 'plugin:vixi-payments')).toBe(true)
    expect(window.document.head.querySelectorAll('style').length).toBe(styles)

    rest.mockResolvedValue(OVERVIEW)
    render(page())
    expect(await screen.findByText('62.40 USD of 300.00 USD')).toBeTruthy()
    expect(window.document.head.querySelectorAll('style').length).toBe(styles + 1)

    cleanup() // the route unmounts when the plugin's page goes away
    await setPluginEnabled('vixi-payments', false)
    expect(window.document.head.querySelectorAll('style').length).toBe(styles)
  })

  it('shows limits, month spend and purchases, and saves edited limits', async () => {
    discoverBundledPlugins()
    await setPluginEnabled('vixi-payments', true)
    rest.mockImplementation(async (_id: string, path: string) => (path === '/overview' ? OVERVIEW : OVERVIEW))
    render(page())

    expect(await screen.findByText('Test mode')).toBeTruthy()
    expect(screen.getByText('42.40 USD of 50.00 USD')).toBeTruthy()
    expect(screen.getByText('7.60 USD left')).toBeTruthy()
    expect(screen.getByText('Blocked')).toBeTruthy()
    expect(screen.getByText('Amazon — USB-C cable')).toBeTruthy()
    expect(screen.getByText('Paid')).toBeTruthy()
    expect(screen.getByText('Over limit')).toBeTruthy()

    fireEvent.click(screen.getByText('Edit limits'))
    const monthly = await screen.findByLabelText('Monthly')
    fireEvent.change(monthly, { target: { value: '250' } })
    fireEvent.click(screen.getByText('Save limits'))
    await waitFor(() => expect(rest).toHaveBeenCalledWith('vixi-payments', '/limits', expect.anything()))
    const [, , opts] = rest.mock.calls.find(call => call[1] === '/limits')!
    expect(opts).toEqual({ method: 'PUT', body: {
      per_purchase_limit: '100', monthly_limit: '250', merchant_limits: { 'amazon.com': '50' }, category_limits: { travel: '0' }
    } })
  })

  it('shows the server refusal of a bad limit inside the dialog', async () => {
    discoverBundledPlugins()
    await setPluginEnabled('vixi-payments', true)
    rest.mockImplementation(async (_id: string, path: string) => {
      if (path === '/limits') {
        throw new Error('400: {"detail":"Monthly limit: amount must be a number, got \'x\'"}')
      }

      return OVERVIEW
    })
    render(page())
    fireEvent.click(await screen.findByText('Edit limits'))
    fireEvent.change(await screen.findByLabelText('Monthly'), { target: { value: 'x' } })
    fireEvent.click(screen.getByText('Save limits'))
    expect((await screen.findByRole('alert')).textContent).toBe("Monthly limit: amount must be a number, got 'x'")
  })

  it('is translated into every bundled locale, key for key', async () => {
    const LOCALES = PLUGIN_LOCALES as Record<string, Record<string, unknown>>
    const shape = (tree: Record<string, unknown>, prefix = ''): string[] =>
      Object.entries(tree).flatMap(([key, value]) =>
        value && typeof value === 'object' ? shape(value as Record<string, unknown>, `${prefix}${key}.`) : [`${prefix}${key}`]
      )
    const english = shape(LOCALES.en).sort()
    expect(Object.keys(LOCALES).sort()).toEqual([...BUNDLED_LOCALES].sort())
    for (const locale of BUNDLED_LOCALES) {
      expect(shape(LOCALES[locale]).sort()).toEqual(english)
      if (locale !== 'en') {
        // The sentences are the locale's own, not English carried over by the spread (single words
        // such as "Restaurants" or "Software" may legitimately match).
        for (const key of english.filter(key => !key.startsWith('cat.') && !['liveMode', 'software'].includes(key))) {
          const pick = (tree: Record<string, unknown>) => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], tree)
          const mine = pick(LOCALES[locale])
          const en = pick(LOCALES.en)
          expect(typeof mine === 'function' ? (mine as (...a: string[]) => string)('A', 'B') : mine, `${locale}.${key}`)
            .not.toBe(typeof en === 'function' ? (en as (...a: string[]) => string)('A', 'B') : en)
        }
      }
    }
  })

  it('says how to turn payments on when the agent plugin is off', async () => {
    discoverBundledPlugins()
    await setPluginEnabled('vixi-payments', true)
    rest.mockRejectedValue(new Error('404: {"detail":"Not Found"}'))
    render(page())
    expect(await screen.findByText('Payments are off here')).toBeTruthy()
    expect(screen.queryByText('Edit limits')).toBeNull()
  })
})
