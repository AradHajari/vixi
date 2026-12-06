// updater/nsis-mechanism.ts — Vixi: which update owner an NSIS install has (see nsis-client.ts).
// Kept apart from nsis-client.ts so main.ts does not load electron-updater eagerly.

import fs from 'node:fs'
import path from 'node:path'

import type { InstallStamp } from '../install-stamp'

import { resolveUpdaterMechanism, type UpdaterMechanism } from './index'

export interface NsisHost {
  platform: NodeJS.Platform
  /** Electron's process.windowsStore: true inside an MSIX/AppX package. */
  windowsStore: boolean | undefined
  resourcesPath: string
  exists?: (file: string) => boolean
}

/** The NSIS install has no App Installer registration: hand it to electron-updater. */
export function nsisUpdaterMechanism(mechanism: UpdaterMechanism, host: NsisHost): UpdaterMechanism {
  const exists = host.exists ?? fs.existsSync

  if (
    mechanism === 'app-installer' &&
    host.platform === 'win32' &&
    !host.windowsStore &&
    exists(path.join(host.resourcesPath, 'app-update.yml'))
  ) {
    return 'electron-updater'
  }

  return mechanism
}

/** The running app's update owner: the stamp's (resolveUpdaterMechanism), or electron-updater for an NSIS install. */
export function resolveInstalledUpdaterMechanism(
  stamp: Pick<InstallStamp, 'source' | 'updateMechanism'> | null | undefined
): UpdaterMechanism {
  return nsisUpdaterMechanism(
    resolveUpdaterMechanism({ platform: process.platform, updateMechanism: stamp?.updateMechanism, source: stamp?.source }),
    { platform: process.platform, windowsStore: process.windowsStore, resourcesPath: process.resourcesPath }
  )
}
