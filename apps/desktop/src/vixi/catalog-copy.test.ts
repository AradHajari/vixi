import { describe, expect, it } from 'vitest'

import { catalogLabel, parseCatalog } from '@/app/capabilities/catalog/catalog-data'

import copyCases from '../../../../vixi/brand/copy-cases.json'

import { rebrandRuntimeText } from './catalog-copy'

interface CaseEntry {
  title: string
  maintainer: string
  tier: string
  description: string
}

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

  it('names the Vixi release and the vixi CLI in catalog prose, and leaves paths and ids alone', () => {
    expect(rebrandRuntimeText('Needs Hermes 0.22.5 or newer; Hermes 0.22.0 to 0.22.4 refuses it.')).toBe(
      'Needs Vixi 0.22.5 or newer; Vixi 0.22.0 to 0.22.4 refuses it.'
    )
    expect(rebrandRuntimeText('Uses the Hermes 4 model family.')).toBe('Uses the Hermes 4 model family.')
    expect(rebrandRuntimeText('Run hermes fish speak --out, or hermes model.')).toBe('Run vixi fish speak --out, or vixi model.')
    expect(rebrandRuntimeText('Installs into ~/.cognee-plugin/hermes/runtime with plugins.entries.hermes-security')).toBe(
      'Installs into ~/.cognee-plugin/hermes/runtime with plugins.entries.hermes-security'
    )
  })

  it('keeps the third-party provider name whole', () => {
    expect(rebrandRuntimeText('Nous Portal')).toBe('Nous Portal')
    expect(rebrandRuntimeText('Plain text')).toBe('Plain text')
  })
})

// Shared with the dashboard API (tests/vixi_brand/test_dashboard_api_copy.py): the product's own entries are
// branded whole; a third-party entry keeps its name, author and the proper names they give it.
describe('official and third-party catalog entries', () => {
  for (const [entry, title, description] of copyCases.catalog.entries as [CaseEntry, string, string][]) {
    it(`${entry.tier}: ${entry.title}`, () => {
      const row = { name: entry.title, description: entry.description, maintainer: entry.maintainer, tier: entry.tier, identifier: 'case' }
      const [parsed] = parseCatalog('plugins', [row])

      expect([parsed.name, parsed.description]).toEqual([title, description])
    })
  }
})
