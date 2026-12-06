import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { resolveEnv } from './src/config/env.ts'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

/** Same inputs as capacitor.config.ts; validated here so a bad value fails the build. */
export function buildDefine(): Record<string, string> {
  const input = {
    env: process.env.VIXI_ENV ?? 'production',
    baseDomain: process.env.VIXI_BASE_DOMAIN ?? '',
    devScheme: process.env.VIXI_DEV_SCHEME ?? '',
  }
  resolveEnv(input)
  return { __VIXI_BUILD__: JSON.stringify({ ...input, version: pkg.version }) }
}

// The bootstrap: sign-in, onboarding, waiting, offline and settings screens.
export default defineConfig({
  define: buildDefine(),
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: ['safari16', 'chrome110'],
    rolldownOptions: {
      input: {
        index: resolve(import.meta.dirname, 'index.html'),
        error: resolve(import.meta.dirname, 'error.html'),
      },
    },
  },
  server: { fs: { allow: ['..'] } },
})
