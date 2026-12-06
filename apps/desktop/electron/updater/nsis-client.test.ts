import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import { createNsisStrategy, type NsisClientDeps } from './nsis-client'
import { nsisUpdaterMechanism } from './nsis-mechanism'

const resources = 'C:\\Users\\u\\AppData\\Local\\Programs\\Vixi\\resources'

describe('NSIS update owner (Vixi)', () => {
  it('hands an NSIS install with a baked feed to electron-updater', () => {
    const exists = vi.fn(() => true)
    expect(
      nsisUpdaterMechanism('app-installer', { platform: 'win32', windowsStore: false, resourcesPath: resources, exists })
    ).toBe('electron-updater')
    expect(exists).toHaveBeenCalledWith(expect.stringMatching(/app-update\.yml$/))
  })

  it.each([
    ['an MSIX package', 'app-installer', 'win32', true, true],
    ['an install without app-update.yml', 'app-installer', 'win32', false, false],
    ['the Store build', 'microsoft-store', 'win32', false, true],
    ['macOS', 'electron-updater', 'darwin', undefined, true]
  ] as const)('keeps the stamped owner for %s', (_case, mechanism, platform, windowsStore, present) => {
    expect(
      nsisUpdaterMechanism(mechanism, { platform, windowsStore, resourcesPath: resources, exists: () => present })
    ).toBe(mechanism)
  })
})

class FakeNsisUpdater extends EventEmitter {
  autoDownload = true
  autoInstallOnAppQuit = true
  autoRunAppAfterInstall = false
  channel: string | null = null
  allowPrerelease = true
  allowDowngrade = true
  checkForUpdates = vi.fn(async () => ({ isUpdateAvailable: true, updateInfo: { version: '0.23.8' } }))
  downloadUpdate = vi.fn(async () => ['C:\\cache\\Vixi-0.23.8-win-x64.exe'])
  quitAndInstall = vi.fn()
}

function deps(): NsisClientDeps {
  return {
    channel: 'stable',
    appVersion: '0.23.7',
    beforeInstall: vi.fn(async () => {}),
    onInstallFailure: vi.fn(async () => {}),
    emitProgress: vi.fn(),
    log: vi.fn()
  }
}

describe('NSIS strategy (Vixi)', () => {
  it('checks the stable feed without downgrades', async () => {
    const updater = new FakeNsisUpdater()
    const strategy = createNsisStrategy(deps(), updater as never, 'x64')
    expect(updater).toMatchObject({ channel: 'stable', allowPrerelease: false, allowDowngrade: false, autoDownload: false })
    await expect(strategy.check()).resolves.toMatchObject({
      supported: true,
      mechanism: 'electron-updater',
      currentVersion: '0.23.7',
      latestTag: 'v0.23.8',
      updateAvailable: true
    })
  })

  it('reads the arm64 feed on arm64', () => {
    const updater = new FakeNsisUpdater()
    createNsisStrategy(deps(), updater as never, 'arm64')
    expect(updater.channel).toBe('stable-arm64')
  })

  it('downloads, stops the backend, then installs silently and relaunches', async () => {
    const updater = new FakeNsisUpdater()
    const d = deps()
    const strategy = createNsisStrategy(d, updater as never, 'x64')
    await expect(strategy.apply()).resolves.toMatchObject({ ok: true, handedOff: true })
    expect(updater.downloadUpdate).toHaveBeenCalledOnce()
    expect(d.beforeInstall).toHaveBeenCalledOnce()
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true)
    expect(d.emitProgress).toHaveBeenCalledWith(expect.objectContaining({ message: 'Preparing the Windows update.' }))
  })
})
