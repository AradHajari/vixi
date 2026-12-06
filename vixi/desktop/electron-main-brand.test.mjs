// Guard: the built Electron main/preload bundles carry no user-visible "Hermes", no "Nous" copy and no
// `[hermes]` log tag (console lines and every desktop.log line, desktop-log-line.ts).
//
// Bundles main exactly as packaging does (apps/desktop/scripts/bundle-electron-main.mjs, dev mode so no
// install stamp is needed), then re-runs the brand transform over the output: any literal it would still
// change is copy the build-time layer missed. "Nous" is checked separately, against an allowlist.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { ELECTRON_MAIN_RULE_GROUPS, rebrandSource } from './brand-transform.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const appDir = path.join(repo, 'apps/desktop')
const hasToolchain = existsSync(path.join(appDir, 'node_modules/esbuild'))

// "Nous" a user may legitimately see from the main process: a third-party provider name. Each entry is a
// substring of the literal, with the reason. Empty today: main shows no Nous copy at all.
const NOUS_ALLOWED = []

describe('Electron main bundle', { skip: !hasToolchain && 'run `pnpm install` first (needs apps/desktop esbuild)' }, () => {
  let out
  let files

  before(async () => {
    out = mkdtempSync(path.join(tmpdir(), 'vixi-electron-main-'))
    const { bundleElectronMain } = await import(pathToFileURL(path.join(appDir, 'scripts/bundle-electron-main.mjs')).href)
    await bundleElectronMain({ source: repo, out, dev: true })
    files = readdirSync(out).filter(name => /\.(m?js)$/.test(name))
  })

  after(() => out && rmSync(out, { recursive: true, force: true }))

  it('bundles main and both preloads', () => {
    for (const name of ['electron-main.mjs', 'electron-preload.js', 'preview-guest-preload.js']) {
      assert.ok(files.includes(name), `${name} missing from ${files.join(', ')}`)
    }
  })

  it('has no copy the brand rules would still rename', () => {
    const missed = []
    for (const name of files) {
      const code = readFileSync(path.join(out, name), 'utf8')
      const branded = rebrandSource(code, name, appDir, ELECTRON_MAIN_RULE_GROUPS)
      if (branded === null) continue
      let i = 0
      while (code[i] === branded[i]) i++
      missed.push(`${name}: …${code.slice(Math.max(0, i - 80), i + 80)}…`)
    }
    assert.deepEqual(missed, [])
  })

  it('tags its log lines [vixi], never [hermes]', () => {
    const tagged = []
    for (const name of files) {
      const code = readFileSync(path.join(out, name), 'utf8')
      for (const match of code.matchAll(/.{0,60}\[hermes\] .{0,60}/g)) tagged.push(`${name}: ${match[0]}`)
    }
    assert.deepEqual(tagged, [])
    const main = readFileSync(path.join(out, 'electron-main.mjs'), 'utf8')
    assert.match(main, /\[vixi\] /, 'the desktop.log line format lost its tag')
  })

  it('names Nous only where allowed', () => {
    const found = []
    for (const name of files) {
      const code = readFileSync(path.join(out, name), 'utf8')
      for (const match of code.matchAll(/["'`][^"'`\n]{0,120}\bNous\b[^"'`\n]{0,120}["'`]/g)) {
        if (!NOUS_ALLOWED.some(allowed => match[0].includes(allowed))) found.push(`${name}: ${match[0]}`)
      }
    }
    assert.deepEqual(found, [])
  })
})
