// Vixi brand layer for the legacy web dashboard (`web/`, served by `hermes dashboard` from hermes_cli/web_dist).
//
// The same layer as the desktop renderer's (vixi/desktop/vite-plugin.mjs), on the dashboard's own anchors.
// Hooks, all build-time, none editing upstream sources:
//   1. copy:  brand names in string literals / JSX text (vixi/desktop/brand-transform.mjs, shared rules)
//   2. theme: Vixi colours and faces on upstream's built-in dashboard themes (theme.ts)
//   3. css:   brand.css after upstream's index.css (faces, pre-hydration palette)
//   4. html:  page title; upstream's Google-hosted faces give way to Vixi's bundled ones
//   5. mark:  the sidebar's two-line "Hermes / Agent" lockup reads "Vixi / AI"
//   6. nous:  Channels' Telegram "Create with QR" panel shows only with VIXI_SWITCHES.nousTelegramSetup (the
//             pairing runs through Nous's setup service); without it Telegram gets the Configure button (BotFather token)
// Each anchor is asserted: if upstream moves one, the build fails loudly instead of shipping half a brand.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { isBrandedSource, rebrandSource, rebrandText } from '../desktop/brand-transform.mjs'
import { VIXI_SWITCHES } from '../desktop/services.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const posix = p => p.replaceAll('\\', '/')
const THEME_MODULE = posix(path.join(here, 'theme.ts'))
const BRAND_CSS = posix(path.join(here, 'brand.css'))

const PRESETS = /\/web\/src\/themes\/presets\.ts$/
const ENTRY = /\/web\/src\/main\.tsx$/
const APP = /\/web\/src\/App\.tsx$/
const CHANNELS = /\/web\/src\/pages\/ChannelsPage\.tsx$/
// The Telegram QR panel's render condition on the Channels page, and the Configure button it replaces for Telegram
// (the panel's "Manual setup" opens the same form).
const TELEGRAM_QR = /\{platform\.id === "telegram" && !viaRelay && \(\s*<TelegramOnboardingPanel\b/
const CONFIGURE_NOT_TELEGRAM = /\{platform\.id !== "telegram" && \(\s*<Button\b[^]*?onClick=\{\(\) => openConfig\(platform\)\}/
// The sidebar header's product lockup (App.tsx): two uppercase lines, the second a generic "Agent".
// The copy rules alone would leave "Vixi / Agent"; Vixi's product name is "Vixi AI" (vixi/brand/tokens.json).
const LOCKUP = /(>\s*)Hermes(\s*<br\s*\/>\s*)Agent(\s*<)/
// Upstream loads Mona Sans and Oswald from Google Fonts; Vixi's faces ship in the bundle (brand.css).
const GOOGLE_FONTS = /\s*<!--[^>]*-->\s*<link rel="preconnect" href="https:\/\/fonts\.googleapis\.com" \/>\s*<link rel="preconnect" href="https:\/\/fonts\.gstatic\.com" crossorigin \/>\s*<link\s+rel="stylesheet"\s+href="https:\/\/fonts\.googleapis\.com\/css2\?[^"]*"\s*\/>/

/** @param {{ appDir: string }} options */
export function vixiWebBrand({ appDir }) {
  const seen = { theme: false, entry: false, lockup: false, telegramQr: false }
  let isBuild = false

  return {
    name: 'vixi-web-brand',
    enforce: 'pre',
    // Upstream's unit tests assert upstream copy; the brand applies to dev and build only.
    apply: () => !process.env.VITEST,
    configResolved(config) {
      isBuild = config.command === 'build'
    },
    transform(code, id) {
      const file = posix(id.split('?')[0])
      let out = code

      if (PRESETS.test(file)) {
        if (!/export const BUILTIN_THEMES\b/.test(out)) this.error('vixi-web-brand: BUILTIN_THEMES export not found in themes/presets.ts')
        out += `\nimport { applyVixiDashboardTheme as __vixiApplyTheme } from ${JSON.stringify(THEME_MODULE)}\n__vixiApplyTheme(BUILTIN_THEMES)\n`
        seen.theme = true
      }
      if (ENTRY.test(file)) {
        out += `\nimport ${JSON.stringify(BRAND_CSS)}\n`
        seen.entry = true
      }
      if (APP.test(file)) {
        if (!LOCKUP.test(out)) this.error('vixi-web-brand: the sidebar "Hermes / Agent" lockup was not found in App.tsx')
        out = out.replace(LOCKUP, '$1Vixi$2AI$3')
        seen.lockup = true
      }
      if (CHANNELS.test(file)) {
        out = hideTelegramQr(out, this)
        seen.telegramQr = true
      }
      if (isBrandedSource(file)) {
        const branded = rebrandSource(out, file, appDir)
        if (branded !== null) out = branded
      }
      return out === code ? null : { code: out, map: null }
    },
    transformIndexHtml: { order: 'pre', handler(html) {
      // HTML is transformed after buildEnd, so its anchors are asserted here.
      const title = html.match(/<title>([^<]*)<\/title>/)
      if (!title) throw new Error('vixi-web-brand: <title> not found in index.html')
      if (!GOOGLE_FONTS.test(html)) throw new Error('vixi-web-brand: the Google Fonts links were not found in index.html')
      let out = html.replace(title[0], `<title>${rebrandText(title[1])}</title>`)
      const fontsHref = posix(path.relative(appDir, path.join(here, '../brand/fonts')))
      out = out.replace(GOOGLE_FONTS, `\n    <link rel="preload" as="font" type="font/woff2" href="${fontsHref}/InterVariable.woff2" crossorigin />`)
      return out
    } },
    buildEnd(error) {
      if (error || !isBuild) return
      const missing = Object.entries(seen).filter(([, ok]) => !ok).map(([k]) => k)
      if (missing.length) this.error(`vixi-web-brand: anchors not applied: ${missing.join(', ')} (upstream moved them; update vixi/web/vite-plugin.mjs)`)
    }
  }
}

/** Channels page source with the Telegram QR panel behind VIXI_SWITCHES.nousTelegramSetup. */
export function hideTelegramQr(code, ctx = { error: message => { throw new Error(message) } }) {
  if (!TELEGRAM_QR.test(code) || !CONFIGURE_NOT_TELEGRAM.test(code)) {
    ctx.error('vixi-web-brand: the Telegram QR panel or the Configure button was not found in ChannelsPage.tsx')
  }
  if (VIXI_SWITCHES.nousTelegramSetup) return code
  return code
    .replace(TELEGRAM_QR, match => match.replace('{platform.id', '{false && platform.id'))
    .replace(CONFIGURE_NOT_TELEGRAM, match => match.replace('{platform.id !== "telegram" && (', '{(true || platform.id !== "telegram") && ('))
}
