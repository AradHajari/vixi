// @vitest-environment jsdom
// Vixi's bundled renderer plugins (vixi/desktop/plugins/<name>/plugin.js) are compiled in beside
// upstream's src/plugins/* (apps/desktop/src/contrib/plugins.ts; vixi/UPSTREAM-EDITS.md): every folder
// there is published as a `bundled` plugin under its default export's id, with upstream's live
// enable/disable contract.
import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { discoverBundledPlugins } from '../contrib/plugins'
import { $pluginRecords } from '../contrib/plugins-store'

vi.mock('../contrib/runtime-loader', () => ({ watchRuntimePlugins: vi.fn() }))

const ROOT = path.resolve(__dirname, '../../../../vixi/desktop/plugins')

async function vixiPlugins(): Promise<{ id: string; defaultEnabled?: boolean }[]> {
  const folders = fs.existsSync(ROOT)
    ? fs.readdirSync(ROOT).filter(name => fs.existsSync(path.join(ROOT, name, 'plugin.js')))
    : []

  return Promise.all(
    folders.map(async name => (await import(/* @vite-ignore */ path.join(ROOT, name, 'plugin.js'))).default)
  )
}

describe('Vixi bundled renderer plugins', () => {
  it('publishes every vixi/desktop/plugins folder as a bundled plugin', async () => {
    const expected = await vixiPlugins()

    discoverBundledPlugins()
    const records = $pluginRecords.get()

    for (const plugin of expected) {
      expect(records[plugin.id]).toMatchObject({ kind: 'bundled' })
      expect(records[plugin.id].status).toBe(plugin.defaultEnabled === false ? 'disabled' : 'loaded')
    }
  })
})
