import { describe, expect, it } from 'vitest'
import { resolveEnv } from '../src/config/env'
import { parseDeepLink, routeFromPush } from '../src/core/deeplink'
import { describeReminder, parseReminder, REMINDER_RADIUS } from '../src/core/reminder'

const prod = resolveEnv({ env: 'production' })
const enc = encodeURIComponent

describe('new chat, ask and scan links', () => {
  it('opens an empty new chat', () => {
    expect(parseDeepLink('vixi://new', prod)).toEqual({ kind: 'share', share: {} })
  })

  it('sends the question for vixi://ask', () => {
    expect(parseDeepLink(`vixi://ask?text=${enc(' What is on today? ')}`, prod)).toEqual({
      kind: 'share',
      share: { text: 'What is on today?', send: true },
    })
    // No question: just a new chat, nothing sent.
    expect(parseDeepLink('vixi://ask', prod)).toEqual({ kind: 'share', share: {} })
    expect(parseDeepLink('vixi://ask?text=%20%20', prod)).toEqual({ kind: 'share', share: {} })
  })

  it('opens the scanner', () => {
    expect(parseDeepLink('vixi://scan', prod)).toEqual({ kind: 'scan' })
  })

  it('treats the share-extension wake-up link as nothing to route', () => {
    // The files travel natively; the link only brings the app forward.
    expect(parseDeepLink('vixi://share?inbox=3F2A', prod)).toBeNull()
  })
})

describe('location reminders', () => {
  it('parses a reminder by place', () => {
    expect(parseDeepLink(`vixi://remind?title=${enc('Buy milk')}&place=${enc('Safeway, 123 Main St')}`, prod)).toEqual({
      kind: 'remind',
      reminder: { title: 'Buy milk', place: 'Safeway, 123 Main St', radius: REMINDER_RADIUS.default, when: 'arrive' },
    })
  })

  it('parses coordinates, body, radius and leave', () => {
    const r = parseReminder(new URLSearchParams('title=Lock+up&body=Check+the+back+door&lat=49.28&lon=-123.12&radius=50&when=LEAVE'))
    expect(r).toEqual({
      title: 'Lock up',
      body: 'Check the back door',
      latitude: 49.28,
      longitude: -123.12,
      radius: REMINDER_RADIUS.min,
      when: 'leave',
    })
    expect(parseReminder(new URLSearchParams('title=x&lat=1&lon=2&radius=999999'))?.radius).toBe(REMINDER_RADIUS.max)
    expect(parseReminder(new URLSearchParams('title=x&lat=1&lon=2&radius=abc'))?.radius).toBe(REMINDER_RADIUS.default)
  })

  it('needs a title and a place or both coordinates', () => {
    expect(parseReminder(new URLSearchParams('place=Home'))).toBeNull()
    expect(parseReminder(new URLSearchParams('title=x'))).toBeNull()
    expect(parseReminder(new URLSearchParams('title=x&lat=10'))).toBeNull()
    expect(parseReminder(new URLSearchParams('title=x&lat=91&lon=0'))).toBeNull()
    expect(parseReminder(new URLSearchParams('title=x&lat=0&lon=-181'))).toBeNull()
    expect(parseReminder(new URLSearchParams('title=x&lat=NaN&lon=0'))).toBeNull()
    expect(parseDeepLink('vixi://remind?title=x', prod)).toBeNull()
  })

  it('caps lengths and collapses whitespace', () => {
    const r = parseReminder(new URLSearchParams({ title: `  a\n\nb ${'t'.repeat(500)}`, place: 'p'.repeat(1000) }))
    expect(r?.title.startsWith('a b ')).toBe(true)
    expect(r?.title.length).toBe(120)
    expect(r?.place?.length).toBe(300)
  })

  it('arrives as a push url from the agent', () => {
    expect(routeFromPush({ url: `vixi://remind?title=Gym&place=${enc('The gym')}`, category: 'location_reminder' }, prod)).toEqual({
      kind: 'remind',
      reminder: { title: 'Gym', place: 'The gym', radius: 200, when: 'arrive' },
    })
  })

  it('describes when it fires', () => {
    expect(describeReminder({ when: 'arrive', place: 'Safeway', radius: 200 })).toBe('When you arrive at Safeway')
    expect(describeReminder({ when: 'leave', place: 'home', radius: 200 })).toBe('When you leave home')
  })
})
