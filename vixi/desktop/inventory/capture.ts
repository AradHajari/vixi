// Screenshots and inventory of every main screen of the desktop app, light and dark.
//
//   scripts/run-in-hermes-env apps/desktop/node_modules/.bin/tsx vixi/desktop/inventory/capture.ts --out <dir> [--dev http://127.0.0.1:5291] [--only a,b]
//
// Drives the real app: Electron (this checkout's main bundle, apps/desktop/dist) on the renderer
// served by a running Vite dev server (`--dev`, default http://127.0.0.1:5291), a real backend from
// this checkout on a throwaway HERMES_HOME, and the e2e mock inference server (tests-js) — no model
// is ever called. Every launch passes --use-mock-keychain --password-store=basic and a throwaway
// --user-data-dir. Writes <dir>/<screen>-<mode>.png and <dir>/inventory/<screen>-<mode>.json
// (collect.mjs); diff two runs with diff.mjs.
//
// The platform chrome shots (mac/windows/linux) set the renderer's connection store (the window
// facts the main process normally reports) through the dev server's module graph, so one Mac can
// show the band each platform gets. The OS paints the real Mac lights and Windows caption buttons
// outside the page; the shots draw a marked stand-in at the size the OS reports, so the band's
// spacing around them can be judged. Linux under WSLg paints its own buttons (renderer-drawn,
// wslg-window-controls.tsx): those are the real ones.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { ElectronApplication, Page } from '@playwright/test'

import { resolveElectronBinary } from '../../../apps/desktop/e2e/electron-binary'
import { stopSandboxGatewayDaemons } from '../../../apps/desktop/e2e/run-tmp-reaper'
import { seedUiPreferences, DISCOVERY_SPLASHES_SEEN } from '../../../apps/desktop/e2e/ui-preferences-seed'
import { writeEnvFile, writeMockProviderConfig } from '../../../tests-js/scripts/mock-provider-config'
import { waitForChatReady } from '../../../tests-js/scripts/desktop-chat-smoke'
import { APPROVAL_COMMAND_TRIGGER, startMockServer } from '../../../tests-js/scripts/mock-server'

import { collectInventory } from './collect.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../..')
const desktopRoot = path.join(repo, 'apps/desktop')
const requireDesktop = createRequire(path.join(desktopRoot, 'package.json'))
const { _electron } = requireDesktop('@playwright/test') as typeof import('@playwright/test')

type Mode = 'light' | 'dark'
const MODES: Mode[] = ['light', 'dark']

const args = process.argv.slice(2)
const flag = (name: string, fallback?: string) => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 ? args[at + 1] : fallback
}
const outDir = path.resolve(flag('out') ?? path.join(repo, 'vixi/docs/restyle/after'))
const devServer = flag('dev', 'http://127.0.0.1:5291')!
const only = flag('only')?.split(',')
const want = (screen: string) => !only || only.some(o => screen.startsWith(o))
mkdirSync(path.join(outDir, 'inventory'), { recursive: true })

const SIZE = { width: 1280, height: 820 }

const REPLY = [
  'Done. Your trip notes are ready:',
  '',
  '- **Flights**: Toronto → Lisbon, Fri 18:40, seat 23A',
  '- **Hotel**: 3 nights near Alfama, check-in from 15:00',
  '- **To do**: renew the travel insurance before Thursday',
  '',
  'Want me to add the flight to your calendar?'
].join('\n')

async function settle(page: Page, ms = 350) {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  await page.waitForTimeout(ms)
}

async function setMode(page: Page, mode: Mode) {
  await page.emulateMedia({ colorScheme: mode, reducedMotion: 'reduce' })
  await settle(page, 400)
}

/** No boot or reconnect overlay over the app (the setup layer comes back while the backend restarts). */
async function noOverlay(page: Page) {
  await page.waitForFunction(() => !document.querySelector('[class*="z-(--z-setup)"]'), undefined, { timeout: 300_000 })
}

async function shoot(page: Page, screen: string, mode: Mode, clip?: { x: number; y: number; width: number; height: number }) {
  const name = `${screen}-${mode}`
  await page.screenshot({ path: path.join(outDir, `${name}.png`), clip, animations: 'disabled', caret: 'hide' })
  const inventory = await page.evaluate(collectInventory)
  writeFileSync(path.join(outDir, 'inventory', `${name}.json`), `${JSON.stringify(inventory, null, 2)}\n`)
  console.log(`  ✓ ${name}`)
}

async function both(page: Page, screen: string, prepare?: () => Promise<void>, clip?: () => Promise<{ x: number; y: number; width: number; height: number } | undefined>) {
  if (!want(screen)) return
  for (const mode of MODES) {
    await setMode(page, mode)
    if (prepare) await prepare()
    if (!screen.startsWith('onboarding')) await noOverlay(page)
    await settle(page)
    await shoot(page, screen, mode, clip ? await clip() : undefined)
  }
}

/** A throwaway HOME, HERMES_HOME and Electron user data (the e2e fixtures' isolation, without their test hooks). */
function createSandbox() {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'vixi-restyle-')))
  const hermesHome = path.join(root, 'hermes-home')
  const userDataDir = path.join(root, 'electron-user-data')
  mkdirSync(hermesHome, { recursive: true })
  mkdirSync(userDataDir, { recursive: true })
  writeFileSync(path.join(userDataDir, 'window-state.json'), JSON.stringify({ x: 40, y: 40, ...SIZE, isMaximized: false }))
  writeFileSync(path.join(userDataDir, 'zoom-state.json'), JSON.stringify({ zoomLevel: 0 }))
  // The backend provisions its Python environment inside the new home; seed it with the checkout's
  // downloads (APFS/btrfs clones where the OS has them) so it does not fetch and build them again.
  for (const dir of ['cache/uv', 'tools']) {
    const from = path.join(repo, '.dev-home', dir)
    if (!existsSync(from)) continue
    mkdirSync(path.dirname(path.join(hermesHome, dir)), { recursive: true })
    try {
      execFileSync('cp', [process.platform === 'darwin' ? '-cR' : '-R', from, path.join(hermesHome, dir)])
    } catch {
      // A plain fresh provision is slower, not wrong.
    }
  }
  return {
    root,
    hermesHome,
    userDataDir,
    cleanup: () => {
      stopSandboxGatewayDaemons(root, hermesHome)
      if (process.env.VIXI_CAPTURE_KEEP) console.log(`kept ${root}`)
      else {
        try {
          rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 })
        } catch {
          console.log(`left ${root} (a process still writes there)`)
        }
      }
    }
  }
}

/** The parent's env without credentials or a running agent's HERMES_* state, pointed at the sandbox. */
function appEnv(sandbox: ReturnType<typeof createSandbox>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (!value) continue
    if (/_(API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS|ACCESS_KEY|PRIVATE_KEY)$|_BASE_URL$|^AWS_/.test(key)) continue
    if (key.startsWith('HERMES_') && !key.startsWith('HERMES_DESKTOP_')) continue
    if (key.startsWith('VIXI_')) continue
    env[key] = value
  }
  return {
    ...env,
    HOME: sandbox.root,
    HERMES_HOME: sandbox.hermesHome,
    VIXI_HOME: sandbox.hermesHome,
    HERMES_DESKTOP_USER_DATA_DIR: sandbox.userDataDir,
    HERMES_DESKTOP_IGNORE_EXISTING: '1',
    HERMES_DESKTOP_ISOLATED_BACKEND: '1',
    HERMES_DESKTOP_HERMES_ROOT: repo,
    HERMES_DESKTOP_APP_NAME: `VixiRestyle-${Date.now()}`,
    HERMES_DESKTOP_SKIP_QUIT_CONFIRM: '1',
    HERMES_DESKTOP_SKIP_PROTOCOL_REGISTRATION: '1',
    HERMES_DESKTOP_DEV_SERVER: devServer,
    // No fixed renderer debugging port: two captures may run side by side.
    HERMES_DESKTOP_CDP_PORT: 'off',
    // The checkout's Python environment (run this script under scripts/run-in-hermes-env).
    HERMES_DESKTOP_PYTHON: process.env.HERMES_DESKTOP_PYTHON ?? checkoutPython()
  }
}

/** The checkout's PM virtualenv python (its site-packages is on the hermes env's PYTHONPATH). */
function checkoutPython(): string {
  const site = (process.env.PYTHONPATH ?? '').split(path.delimiter).find(p => /[\\/]venv[\\/]lib[\\/]/.test(p))
  if (site) return path.join(site.split(/[\\/]venv[\\/]lib[\\/]/)[0], 'venv', 'bin', 'python')
  return execFileSync('sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).trim()
}

interface Launched {
  app: ElectronApplication
  page: Page
  close: () => Promise<void>
}

async function launch(home: (hermesHome: string) => Promise<() => Promise<void>> | (() => Promise<void>), seed: Record<string, string> = {}): Promise<Launched> {
  const sandbox = createSandbox()
  const stopExtra = await home(sandbox.hermesHome)
  seedUiPreferences(sandbox.hermesHome, seed)
  const env = appEnv(sandbox)
  const app = await _electron.launch({
    executablePath: resolveElectronBinary([desktopRoot]),
    args: [desktopRoot, '--use-mock-keychain', '--password-store=basic', `--user-data-dir=${sandbox.userDataDir}`, '--no-sandbox'],
    env,
    cwd: desktopRoot,
    timeout: 300_000
  })
  const page = await app.firstWindow({ timeout: 300_000 })
  page.setDefaultTimeout(90_000)
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.setContentSize(size.width, size.height)
  }, SIZE)
  return {
    app,
    page,
    close: async () => {
      await app.close().catch(() => undefined)
      await stopExtra()
      sandbox.cleanup()
    }
  }
}

async function waitForComposer(page: Page) {
  const composer = await waitForChatReady(page, 600_000)
  await composer.click({ trial: true, timeout: 600_000 })
  await settle(page, 1500)
}

async function send(page: Page, text: string) {
  const box = page.locator('[data-slot="composer-root"] [contenteditable="true"]:visible').first()
  await box.click({ timeout: 60_000 })
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

/** Onboarding / first run: a home with no provider. */
async function captureFirstRun() {
  if (!want('onboarding')) return
  const run = await launch(async home => {
    writeFileSync(path.join(home, 'config.yaml'), 'onboarding:\n  run: true\n')
    return async () => {}
  })
  try {
    await run.page.getByText(/set up your agent/i).first().waitFor({ timeout: 600_000 })
    await settle(run.page, 1500)
    await both(run.page, 'onboarding')
    // Next step: the model provider.
    await run.page.getByRole('button', { name: /^continue$/i }).click()
    await run.page.getByText(/provider|sign in/i).first().waitFor({ timeout: 60_000 })
    await settle(run.page, 1200)
    await both(run.page, 'onboarding-provider')
    await run.page.getByRole('button', { name: /connect a provider/i }).click()
    await run.page.getByText(/recommended|other providers/i).first().waitFor({ timeout: 60_000 })
    await settle(run.page, 1200)
    await both(run.page, 'onboarding-providers')
    const other = run.page.getByRole('button', { name: /other providers/i })
    if (await other.count()) {
      await other.click()
      await settle(run.page, 600)
      await both(run.page, 'onboarding-providers-all')
    }
  } catch (error) {
    await run.page.screenshot({ path: path.join(outDir, 'error.png') }).catch(() => undefined)
    throw error
  } finally {
    await run.close()
  }
}

/** Every screen of a set-up app: chat, sidebar, composer, model picker, approvals, settings, chrome. */
async function captureApp() {
  let mockUrl = ''
  const run = await launch(
    async home => {
      const mock = await startMockServer({ extraModels: ['mock-model-pro', 'mock-model-mini'], replyForPrompt: prompt => (/trip/i.test(prompt) ? REPLY : 'Sure. Anything else?') })
      mockUrl = mock.url
      writeMockProviderConfig(home, mock.url, undefined, 'approvals:\n  mode: "manual"\n')
      writeEnvFile(home)
      return () => mock.close()
    },
    want('first-run-welcome') ? {} : DISCOVERY_SPLASHES_SEEN
  )
  const { page } = run
  try {
    // A set-up app opens on the first-time welcome until it has been seen once.
    if (want('first-run-welcome')) {
      const welcome = page.locator('.discovery-welcome').first()
      await welcome.waitFor({ timeout: 600_000 })
      await settle(page, 1500)
      await both(page, 'first-run-welcome')
      // Through it: "Make it yours", then its closing action.
      for (let step = 0; step < 4 && (await welcome.isVisible()); step += 1) {
        await page.locator('.discovery-welcome-actions .discovery-welcome-action:visible').first().click({ timeout: 10_000 }).catch(() => page.keyboard.press('Escape'))
        await settle(page, 800)
      }
    }
    await waitForComposer(page)
    await noOverlay(page)
    // The sidebar's machines and agents and the model pill load after the composer.
    await page.getByText(/this device/i).first().waitFor({ timeout: 120_000 })
    await page.getByRole('button', { name: /^model\b/i }).first().waitFor({ timeout: 300_000 }).catch(() => console.log('  ! model name not shown'))
    // The usage-stats offer joins the sidebar once the backend answers; shoot with it in place.
    await page.getByText(/share usage stats/i).first().waitFor({ timeout: 60_000 }).catch(() => console.log('  ! usage offer not shown'))
    await settle(page, 2500)
    console.log(`mock at ${mockUrl}`)
    await both(page, 'chat-empty')

    // Composer with a draft.
    const box = page.locator('[data-slot="composer-root"] [contenteditable="true"]:visible').first()
    await box.click({ timeout: 60_000 })
    await page.keyboard.type('Plan my Lisbon trip and check the calendar')
    await both(page, 'composer', undefined, async () => {
      const b = await page.locator('[data-slot*="composer"], form').last().boundingBox()
      return b ? { x: Math.max(0, b.x - 24), y: Math.max(0, b.y - 24), width: Math.min(SIZE.width, b.width + 48), height: b.height + 48 } : undefined
    })
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
    await page.keyboard.press('Backspace')

    // The model picker is shot over the first chat: on a slow machine the model's name can arrive
    // only after the first reply, and one fixed moment keeps BEFORE and AFTER comparable.
    const pill = page.getByRole('button', { name: /^model\b/i }).first()

    // A chat with a tool call and a reply.
    await send(page, 'Summarize my trip notes')
    await page.getByText('Want me to add the flight').first().waitFor({ timeout: 90_000 })
    if (want('model-picker')) {
      if (await pill.waitFor({ timeout: 120_000 }).then(() => true, () => false)) {
        for (const mode of MODES) {
          await setMode(page, mode)
          await pill.click()
          await settle(page, 600)
          await shoot(page, 'model-picker', mode)
          await page.keyboard.press('Escape')
          await settle(page)
        }
      } else console.log('  ! model pill not found')
    }
    await send(page, 'E2E_CALL(terminal)[{"command":"echo planning the Lisbon trip"}]')
    await page.getByText(/E2E_CALL_RESULT/).first().waitFor({ timeout: 90_000 })
    await settle(page, 800)
    await both(page, 'chat-messages')

    // An approval prompt (manual approvals: a recursive delete in a scratch dir parks the turn). The
    // mock scripts it only in a chat with no tool result yet, so it gets a chat of its own.
    await page.getByRole('button', { name: /^new chat/i }).first().click()
    await settle(page, 1200)
    await send(page, `Clean up the old drafts ${APPROVAL_COMMAND_TRIGGER}`)
    await page.getByRole('button', { name: /^(run|allow|approve)\b/i }).first().waitFor({ timeout: 90_000 })
    // The tab takes the chat's title when the backend names it (seconds later on a busy machine).
    await page.getByRole('tab', { name: /clean up the old drafts/i }).first().waitFor({ timeout: 60_000 }).catch(() => console.log('  ! approval tab untitled'))
    await settle(page, 800)
    await both(page, 'approval')
    await page.getByRole('button', { name: /^(reject|deny)\b/i }).first().click().catch(() => undefined)
    await settle(page, 1500)
    await both(page, 'sidebar', undefined, async () => ({ x: 0, y: 0, width: 560, height: SIZE.height }))

    // Settings sections.
    for (const tab of SETTINGS_TABS) {
      const screen = `settings-${tab}`
      if (!want(screen)) continue
      await page.evaluate(t => {
        window.history.pushState({}, '', `#/settings?tab=${t}`)
        window.dispatchEvent(new PopStateEvent('popstate'))
      }, tab)
      await settle(page, 1200)
      await both(page, screen)
      // Machines → Vixi Cloud: the cloud card (and its paired computers once signed in). Picking the mode
      // only previews it; nothing is saved.
      if (tab === 'gateway' && want('settings-cloud')) {
        await page.getByText(/^vixi cloud$/i).first().click({ timeout: 15_000 }).catch(() => console.log('  ! cloud mode not found'))
        await settle(page, 1500)
        await page.locator('[data-vixi-cloud]').first().scrollIntoViewIfNeeded({ timeout: 10_000 }).catch(() => console.log('  ! cloud card not shown'))
        await settle(page, 800)
        await both(page, 'settings-cloud')
      }
    }
    await page.evaluate(() => {
      window.history.pushState({}, '', '#/')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await settle(page, 1000)

    // Window chrome per platform.
    for (const platform of ['mac', 'windows', 'linux'] as const) {
      const screen = `chrome-${platform}`
      if (!want(screen)) continue
      await emulatePlatform(page, platform)
      await both(page, screen, undefined, async () => ({ x: 0, y: 0, width: SIZE.width, height: 120 }))
    }
    await emulatePlatform(page, null)
  } catch (error) {
    await run.page.screenshot({ path: path.join(outDir, 'error.png') }).catch(() => undefined)
    throw error
  } finally {
    await run.close()
  }
}

const SETTINGS_TABS = (flag('settings') ?? 'providers,model,gateway,appearance,notifications,billing').split(',')

/** Point the renderer's window facts at another platform (see the header). */
async function emulatePlatform(page: Page, platform: 'mac' | 'windows' | 'linux' | null) {
  await page.evaluate(async platform => {
    const w = window as unknown as { __vixiRealConnection?: unknown }
    const mod = await import(/* @vite-ignore */ '/src/store/session.ts')
    const $connection = mod.$connection
    if (!w.__vixiRealConnection) w.__vixiRealConnection = $connection.get()
    document.querySelector('[data-vixi-chrome-standin]')?.remove()
    const real = w.__vixiRealConnection as Record<string, unknown>
    if (!platform) {
      $connection.set(real)
      return
    }
    const facts = {
      mac: { customWindowControls: false, nativeChrome: { end: 0, start: 78, top: 0 }, nativeOverlayWidth: 0, windowButtonPosition: { x: 16, y: 18 } },
      windows: { customWindowControls: false, nativeChrome: { end: 138, start: 0, top: 0 }, nativeOverlayWidth: 138, windowButtonPosition: null },
      linux: { customWindowControls: true, nativeChrome: { end: 138, start: 0, top: 0 }, nativeOverlayWidth: 138, windowButtonPosition: null }
    }[platform]
    $connection.set({ ...real, ...facts })
    if (platform === 'linux') return
    const standin = document.createElement('div')
    standin.setAttribute('data-vixi-chrome-standin', platform)
    standin.setAttribute('aria-hidden', 'true')
    const css = 'position:fixed;top:0;z-index:2147483647;pointer-events:none;display:flex;align-items:center;'
    if (platform === 'mac') {
      standin.style.cssText = `${css}left:0;width:78px;height:40px;gap:8px;padding-left:16px;`
      for (const color of ['#ff5f57', '#febc2e', '#28c840']) {
        const dot = document.createElement('span')
        dot.style.cssText = `width:12px;height:12px;border-radius:50%;background:${color};box-shadow:inset 0 0 0 0.5px rgb(0 0 0 / 0.2)`
        standin.append(dot)
      }
    } else {
      standin.style.cssText = `${css}right:0;width:138px;height:40px;justify-content:space-around;font:12px 'Segoe UI',system-ui;color:var(--ui-text-primary,#000);`
      standin.innerHTML = '<span>─</span><span>☐</span><span>✕</span>'
    }
    document.body.append(standin)
  }, platform)
  await settle(page, 400)
}

await captureFirstRun()
if (!only || only.some(o => !o.startsWith('onboarding'))) await captureApp()
console.log(`done: ${outDir}`)
