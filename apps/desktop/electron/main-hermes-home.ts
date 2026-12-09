// The Hermes home the desktop main process runs against, resolved once at boot.
// Resolving it here also registers it with the file-preview read guard, so the
// home's (and every profile's) credential stores are refused before any IPC
// read can be served.

import { app } from 'electron'

import { normalizeHermesHomeRoot } from './backend-env'
import { hermesInstallHome, resolveDesktopHermesHome } from './data-paths'
import { setSensitiveHermesHome } from './hardening'

export function resolveMainHermesHome(
  home: string,
  packaged: boolean = app.isPackaged || Boolean(process.env.HERMES_DESKTOP_IS_PACKAGED)
): string {
  // Vixi (vixi/UPSTREAM-EDITS.md): Vixi's own home; no registry HERMES_HOME (a Hermes install's setx).
  const hermesHome = resolveDesktopHermesHome({ home, packaged })

  // Vixi: every child (gateway, CLI, installer, updater) inherits this home. Unset, a child would fall
  // back to its own default, a Hermes install's ~/.hermes. A profile home inside it is kept.
  if (normalizeHermesHomeRoot(process.env.HERMES_HOME || '') !== hermesHome) {
    process.env.HERMES_HOME = hermesHome
  }

  setSensitiveHermesHome(hermesHome, [hermesInstallHome(home)])

  return hermesHome
}
