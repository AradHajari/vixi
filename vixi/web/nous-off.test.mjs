// The legacy web dashboard's Channels page and Telegram QR setup (vite-plugin.mjs, hook 6): served by Vixi's pairing
// service it renders as upstream's; switched off, the QR panel never renders and Telegram gets the Configure button
// (the BotFather token form) like every channel.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { VIXI_SWITCHES } from '../desktop/services.ts'
import { hideTelegramQr } from './vite-plugin.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const channels = readFileSync(path.join(here, '../../web/src/pages/ChannelsPage.tsx'), 'utf8')

describe('web dashboard: Telegram QR setup', () => {
  it('is served by Vixi', () => assert.equal(VIXI_SWITCHES.nousTelegramSetup, 'vixi'))

  it('keeps upstream\'s QR panel while Vixi serves it', () => assert.equal(hideTelegramQr(channels), channels))

  it('fails loudly when upstream moves the anchors', () => {
    assert.throws(() => hideTelegramQr('export function ChannelsPage() {}'), /Telegram QR panel/)
  })
})
