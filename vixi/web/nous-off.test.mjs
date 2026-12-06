// The legacy web dashboard's Channels page without Nous's Telegram QR setup (vite-plugin.mjs, hook 6): the QR
// panel never renders and Telegram gets the Configure button (the BotFather token form) like every channel.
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
  it('is off', () => assert.equal(VIXI_SWITCHES.nousTelegramSetup, false))

  it('hides the QR panel and gives Telegram the Configure button', () => {
    const out = hideTelegramQr(channels)
    assert.match(out, /\{false && platform\.id === "telegram" && !viaRelay && \(\s*<TelegramOnboardingPanel/)
    assert.match(out, /\{\(true \|\| platform\.id !== "telegram"\) && \(\s*<Button/)
  })

  it('fails loudly when upstream moves the anchors', () => {
    assert.throws(() => hideTelegramQr('export function ChannelsPage() {}'), /Telegram QR panel/)
  })
})
