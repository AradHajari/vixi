// data-paths.mjs — the pure path-resolution core, shared by the desktop app
// (via data-paths.ts, a typed re-export) and the CI smoke driver (which runs
// under Node's type-stripping and therefore cannot import the app's
// extensionless TypeScript directly). No Electron imports here; only node:path.
//
// data-paths.ts re-exports these names and adds the TypeScript-facing
// `HermesHomeOptions` interface. Keep the two in lockstep: every behavior in
// this file is exercised by data-paths.test.ts through the re-export.

import path from 'node:path'

/** A HERMES_HOME rooted inside a `profiles/` directory names the profile's
 * parent (the home), not the profile directory itself. */
function normalizeHermesHomeRoot(hermesHome, pathModule) {
  if (!hermesHome) {
    return hermesHome
  }
  const resolved = pathModule.resolve(String(hermesHome))
  const parent = pathModule.dirname(resolved)
  if (pathModule.basename(parent).toLowerCase() === 'profiles') {
    return pathModule.dirname(parent)
  }
  return resolved
}

// Vixi (vixi/UPSTREAM-EDITS.md): the app's home is its own, ~/.vixi (macOS, Linux) or
// %LOCALAPPDATA%\vixi (Windows), never a Hermes install's ~/.hermes. VIXI_HOME overrides it. A packaged
// app ignores an inherited HERMES_HOME that is not inside that home, and nothing reads the registry
// HERMES_HOME a Hermes install sets with setx. Inline: the CI smoke driver imports this file alone.
// Tests: vixi/desktop/home.test.mjs.
const VIXI_HOME_NAME = 'vixi'

export function platformDefaultHermesHome(home, env = process.env, platform = process.platform) {
  const suffix = env.HERMES_DATA_DIR_SUFFIX || ''
  if (platform === 'win32') {
    const base = (env.LOCALAPPDATA || '').trim() || path.win32.join(home, 'AppData', 'Local')
    return path.win32.join(base, VIXI_HOME_NAME) + suffix
  }
  return path.posix.join(home, `.${VIXI_HOME_NAME}`) + suffix
}

/** The default home of a Hermes Agent install on this platform (protected, never used by Vixi). */
export function hermesInstallHome(home, env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const base = (env.LOCALAPPDATA || '').trim() || path.win32.join(home, 'AppData', 'Local')
    return path.win32.join(base, 'hermes')
  }
  return path.posix.join(home, '.hermes')
}

function expandHome(value, home, paths) {
  const raw = String(value).trim()
  if (raw === '~' || raw.startsWith('~/') || (paths === path.win32 && raw.startsWith('~\\'))) {
    return paths.join(home, raw.slice(1))
  }
  return raw
}

function sameHome(a, b, paths) {
  const fold = paths === path.win32 ? value => value.toLowerCase() : value => value
  return fold(paths.resolve(a)) === fold(paths.resolve(b))
}

export function resolveDesktopUserData(defaultPath, env = process.env) {
  return env.HERMES_DESKTOP_USER_DATA_DIR
    ? path.resolve(env.HERMES_DESKTOP_USER_DATA_DIR)
    : defaultPath + (env.HERMES_DATA_DIR_SUFFIX || '')
}

// `directoryExists` and `readWindowsHome` stay in the signature for upstream callers; Vixi uses
// neither (no ~/.hermes legacy fallback, no registry HERMES_HOME).
export function resolveDesktopHermesHome({ home, env = process.env, platform = process.platform, packaged = false }) {
  const paths = platform === 'win32' ? path.win32 : path.posix
  const vixiHome = (env.VIXI_HOME || '').trim()
    ? normalizeHermesHomeRoot(expandHome(env.VIXI_HOME, home, paths), paths)
    : null
  if (vixiHome) {
    return vixiHome
  }
  if (env.HERMES_HOME) {
    const inherited = normalizeHermesHomeRoot(expandHome(env.HERMES_HOME, home, paths), paths)
    // An explicit dev or test run keeps its home; a packaged app only its own.
    if (!packaged || sameHome(inherited, platformDefaultHermesHome(home, env, platform), paths)) {
      return inherited
    }
  }
  // Fresh-install rehearsals must not touch the real home.
  if (env.HERMES_DESKTOP_USER_DATA_DIR) {
    return paths.join(paths.resolve(env.HERMES_DESKTOP_USER_DATA_DIR), 'hermes-home')
  }
  return platformDefaultHermesHome(home, env, platform)
}
