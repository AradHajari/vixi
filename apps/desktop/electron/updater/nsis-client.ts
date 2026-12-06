// updater/nsis-client.ts — Vixi: updates for the NSIS install (vixi/UPSTREAM-EDITS.md "Desktop updates").
//
// Vixi's Windows installer (vixi/desktop/windows/nsis.mjs) wraps the same app tree upstream packs
// into its MSIX, so the build stamp says 'app-installer'. Run outside an MSIX package that owner
// does not exist; when the installer baked an app-update.yml into resources, electron-updater's
// NsisUpdater owns the update: download the next installer from the feed, run it silently, relaunch.

import electronUpdater from 'electron-updater'

import { MacStrategy, type MacStrategyDeps } from './mac'

import type { UpdaterStrategy } from './index'

export type NsisClientDeps = Omit<
  MacStrategyDeps,
  'updater' | 'prepareInstall' | 'bundlePath' | 'access' | 'expectedVersion' | 'verifyDownload' | 'verifyingMessage'
> & {
  log: (message: string) => void
}

type NsisUpdater = InstanceType<typeof electronUpdater.NsisUpdater>

export function createNsisStrategy(
  deps: NsisClientDeps,
  updater: NsisUpdater = new electronUpdater.NsisUpdater(),
  arch: string = process.arch
): UpdaterStrategy {
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  updater.autoRunAppAfterInstall = true
  // One stable.yml names one installer: the arm64 build publishes stable-arm64.yml (nsis.mjs).
  updater.channel = arch === 'arm64' ? `${deps.channel}-arm64` : deps.channel
  updater.allowPrerelease = deps.channel !== 'stable'
  // Setting channel enables downgrades in electron-updater. This app never does.
  updater.allowDowngrade = false
  updater.on('error', error => deps.log(`Windows updater: ${error.message}`))

  return new MacStrategy({
    ...deps,
    updater: {
      checkForUpdates: () => updater.checkForUpdates(),
      downloadUpdate: () => updater.downloadUpdate(),
      // Silent install, then start the updated app (the installer's --force-run).
      quitAndInstall: () => updater.quitAndInstall(true, true),
      on: (event, listener) => updater.on(event, listener),
      removeListener: (event, listener) => updater.removeListener(event, listener)
    } as MacStrategyDeps['updater'],
    verifyingMessage: 'Preparing the Windows update.',
    prepareInstall: async () => {}
  })
}
