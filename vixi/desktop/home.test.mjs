// The desktop app's home is Vixi's own (~/.vixi, %LOCALAPPDATA%\vixi), never a Hermes install's ~/.hermes.
// Resolver: apps/desktop/electron/data-paths.mjs; boot: apps/desktop/electron/main-hermes-home.ts.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  hermesInstallHome,
  platformDefaultHermesHome,
  resolveDesktopHermesHome
} from '../../apps/desktop/electron/data-paths.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const electron = path.join(here, '../../apps/desktop/electron')

const PLATFORMS = {
  darwin: { home: '/Users/test', paths: path.posix },
  linux: { home: '/home/test', paths: path.posix },
  win32: { home: 'C:\\Users\\test', paths: path.win32, LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' }
}

function setup(platform) {
  const { home, paths, LOCALAPPDATA } = PLATFORMS[platform]
  const env = LOCALAPPDATA ? { LOCALAPPDATA } : {}
  const hermes = platform === 'win32' ? paths.join(LOCALAPPDATA, 'hermes') : paths.join(home, '.hermes')
  const vixi = platform === 'win32' ? paths.join(LOCALAPPDATA, 'vixi') : paths.join(home, '.vixi')
  return { env, hermes, home, paths, vixi }
}

function insideHermes(resolved, { hermes, home, paths }) {
  const fold = paths === path.win32 ? v => v.toLowerCase() : v => v
  return [hermes, paths.join(home, '.hermes')].some(root => {
    const rel = paths.relative(fold(root), fold(resolved))
    return rel === '' || (!rel.startsWith('..') && !paths.isAbsolute(rel))
  })
}

for (const platform of Object.keys(PLATFORMS)) {
  test(`${platform}: the default home is Vixi's own`, () => {
    const { env, hermes, home, vixi } = setup(platform)
    assert.equal(platformDefaultHermesHome(home, env, platform), vixi)
    assert.equal(hermesInstallHome(home, env, platform), hermes)
    for (const packaged of [true, false]) {
      assert.equal(resolveDesktopHermesHome({ home, env, platform, packaged }), vixi)
    }
  })

  test(`${platform}: a packaged app never resolves a Hermes install's home`, () => {
    const { env, hermes, home, paths, vixi } = setup(platform)
    const inherited = [hermes, paths.join(hermes, 'profiles', 'default'), paths.join(home, '.hermes'), '~/.hermes']
    for (const HERMES_HOME of inherited) {
      // Inherited env (a shell profile, `hermes desktop`, or Windows' setx copied into the environment).
      const resolved = resolveDesktopHermesHome({ home, env: { ...env, HERMES_HOME }, platform, packaged: true })
      assert.equal(resolved, vixi, `HERMES_HOME=${HERMES_HOME}`)
      assert.ok(!insideHermes(resolved, setup(platform)))
    }
    // The registry HERMES_HOME (Windows) and the legacy ~/.hermes fallback are never consulted.
    const resolved = resolveDesktopHermesHome({
      home, env, platform, packaged: true, directoryExists: () => true, readWindowsHome: () => hermes
    })
    assert.equal(resolved, vixi)
  })

  test(`${platform}: VIXI_HOME overrides, and a profile inside Vixi's home is kept`, () => {
    const { env, hermes, home, paths, vixi } = setup(platform)
    const custom = paths.join(home, 'elsewhere', 'vixi-data')
    for (const packaged of [true, false]) {
      assert.equal(resolveDesktopHermesHome({ home, env: { ...env, VIXI_HOME: custom, HERMES_HOME: hermes }, platform, packaged }), custom)
      assert.equal(
        resolveDesktopHermesHome({ home, env: { ...env, HERMES_HOME: paths.join(vixi, 'profiles', 'work') }, platform, packaged }),
        vixi
      )
    }
  })

  test(`${platform}: dev runs keep an explicit HERMES_HOME, rehearsals keep their own`, () => {
    const { env, hermes, home, paths, vixi } = setup(platform)
    const dev = paths.join(home, 'src', 'vixi', '.dev-home')
    assert.equal(resolveDesktopHermesHome({ home, env: { ...env, HERMES_HOME: dev }, platform }), dev)
    assert.equal(resolveDesktopHermesHome({ home, env: { ...env, HERMES_HOME: dev }, platform, packaged: true }), vixi)
    const rehearsal = paths.join(home, 'rehearsal')
    for (const packaged of [true, false]) {
      const rehearsalEnv = { ...env, HERMES_DESKTOP_USER_DATA_DIR: rehearsal, ...(packaged ? { HERMES_HOME: hermes } : {}) }
      assert.equal(resolveDesktopHermesHome({ home, env: rehearsalEnv, platform, packaged }), paths.join(rehearsal, 'hermes-home'))
    }
    // Channel builds keep their literal suffix, on Vixi's home.
    assert.equal(resolveDesktopHermesHome({ home, env: { ...env, HERMES_DATA_DIR_SUFFIX: '-canary' }, platform, packaged: true }), `${vixi}-canary`)
  })
}

test('the app resolves its home as packaged when it is, and hands it to every child', () => {
  const source = readFileSync(path.join(electron, 'main-hermes-home.ts'), 'utf8')
  assert.match(source, /app\.isPackaged \|\| Boolean\(process\.env\.HERMES_DESKTOP_IS_PACKAGED\)/)
  assert.match(source, /resolveDesktopHermesHome\(\{ home, packaged \}\)/)
  assert.match(source, /process\.env\.HERMES_HOME = hermesHome/)
  assert.doesNotMatch(source, /readWindowsUserEnvVar/, 'the registry HERMES_HOME belongs to a Hermes install')
  assert.match(source, /setSensitiveHermesHome\(hermesHome, \[hermesInstallHome\(home\)\]\)/)
})
