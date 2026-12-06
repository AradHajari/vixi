import type { Plugin } from 'vite'

/** Vixi brand layer for the legacy web dashboard (see vite-plugin.mjs). */
export function vixiWebBrand(options: { appDir: string }): Plugin

/** Channels page source with the Telegram QR panel behind VIXI_SWITCHES.nousTelegramSetup (see vite-plugin.mjs). */
export function hideTelegramQr(code: string): string
