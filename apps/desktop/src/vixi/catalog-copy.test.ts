import { describe, expect, it } from 'vitest'

import { catalogLabel, parseCatalog } from '@/app/capabilities/catalog/catalog-data'

import { rebrandRuntimeText } from './catalog-copy'

// Rows shaped like the published snapshots (skills.json / plugins.json) the galleries download.
const PLUGIN_ROW = {
  name: 'Hermes Memory Wiki',
  description: 'OKLCH accent colour picker for the Hermes Desktop status bar: Hermes drafts replies.',
  maintainer: 'NousResearch',
  tier: 'official',
  repo: 'https://github.com/NousResearch/hermes-official-plugins',
  identifier: 'hermes-memory-wiki'
}

const SKILL_ROW = {
  name: 'Hermes Agent',
  description: 'Use, configure, theme, extend, and orchestrate Hermes Agent.',
  author: 'Hermes Agent + Teknium',
  source: 'builtin',
  identifier: 'hermes-agent'
}

describe('downloaded catalog prose', () => {
  it('names Vixi in place of the product, in every field people read', () => {
    const [plugin] = parseCatalog('plugins', [PLUGIN_ROW])
    const [skill] = parseCatalog('skills', [SKILL_ROW])

    expect(plugin.name).toBe('Vixi Memory Wiki')
    expect(plugin.description).toBe('OKLCH accent colour picker for the Vixi status bar: Vixi drafts replies.')
    expect(skill.name).toBe('Vixi')
    expect(skill.description).toBe('Use, configure, theme, extend, and orchestrate Vixi.')
    expect(skill.author).toBe('Vixi + Teknium')
  })

  it('keeps ids, repos and a third party attribution verbatim, and finds the branded words', () => {
    const [plugin] = parseCatalog('plugins', [PLUGIN_ROW])

    expect(plugin.identifier).toBe('hermes-memory-wiki')
    expect(plugin.repo).toBe('https://github.com/NousResearch/hermes-official-plugins')
    expect(plugin.author).toBe('NousResearch')
    expect(plugin.search).toContain('vixi memory wiki')
  })

  it('names Vixi on the cards that title an entry from its slug', () => {
    expect(catalogLabel('hermes-memory-wiki')).toBe('Vixi Memory Wiki')
    expect(catalogLabel('hermes-agent')).toBe('Vixi')
    expect(catalogLabel('software-development')).toBe('Software Development')
  })

  it('keeps the third-party provider name whole', () => {
    expect(rebrandRuntimeText('Nous Portal')).toBe('Nous Portal')
    expect(rebrandRuntimeText('Plain text')).toBe('Plain text')
  })
})
