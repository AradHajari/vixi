// Sign and notarize an unsigned Vixi.app (or DMG) exactly as an electron-builder release build does,
// on this Mac, for vixi/desktop/mac/release-x64.sh. Node, run from the repository root.
//
//   node vixi/desktop/mac/sign_x64.mjs app <Vixi.app>
//   node vixi/desktop/mac/sign_x64.mjs dmg <Vixi-X.Y.Z-mac-x64.dmg>
//
// app: upstream's afterPack signing (nested Chromium, payload wheel zips, payload digests), then the
// builder config's own mac.sign (scripts/mac-sign.mjs: signature cache, hardened runtime, the
// entitlements), called with the options electron-builder would pass, then upstream's afterSign
// notarization (scripts/notarize.mjs), which staples the app.
// dmg: upstream's artifactBuildCompleted hook (scripts/notarize-dmg.mjs): sign, notarize, staple,
// verify with Gatekeeper, and rebuild <dmg>.blockmap when it exists.
//
// The identity is the keychain's Developer ID Application (CSC_NAME narrows it); notarization uses
// the keychain profile APPLE_NOTARY_PROFILE. No certificate or key leaves the keychain.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const [mode, target] = process.argv.slice(2)
if (!['app', 'dmg'].includes(mode) || !target || !fs.existsSync(target)) {
  console.error('usage: sign_x64.mjs app <Vixi.app> | dmg <file.dmg>')
  process.exit(2)
}
if (!process.env.APPLE_NOTARY_PROFILE) {
  console.error('sign_x64: set APPLE_NOTARY_PROFILE (the notarytool keychain profile)')
  process.exit(2)
}

const desktop = path.resolve(import.meta.dirname, '../../../apps/desktop')
const scripts = path.join(desktop, 'scripts')
const load = file => import(path.join(scripts, file))
const { findDeveloperId, signNestedChromium } = await load('sign-nested-chromium.mjs')
const identity = findDeveloperId()
if (!identity) {
  console.error('sign_x64: no Developer ID Application identity in the keychain')
  process.exit(1)
}

if (mode === 'app') {
  const app = path.resolve(target)
  const { signWheelZipMembers } = await load('sign-wheel-zips.mjs')
  const { rehashPayloadDigests } = await load('payload-digests.mjs')

  // afterPack (scripts/after-pack.mjs, darwin): the unsigned CI build already relocated the payload
  // and restored the icon and locale markers; only its signing half is left.
  const payload = path.join(app, 'Contents', 'Resources', 'agent-payload')
  if (fs.existsSync(payload)) {
    const inherit = path.join(desktop, 'electron', 'entitlements.mac.inherit.plist')
    const nested = signNestedChromium(payload, { entitlements: inherit, identity, keychain: null })
    console.log(`[sign_x64] repaired ${nested.repaired} framework links; signed ${nested.signed} nested chromium targets`)
    const wheels = signWheelZipMembers(payload, { identity, keychain: null })
    console.log(`[sign_x64] signed ${wheels.signed} Mach-O members across ${wheels.wheels} payload wheel zips`)
    rehashPayloadDigests(payload)
  }

  // The outer signature: the builder config's mac.sign, with electron-builder's sign options.
  process.env.HERMES_DESKTOP_VARIANT ||= 'bundled'
  const require = createRequire(path.join(desktop, 'package.json'))
  const config = require(path.join(desktop, 'electron-builder.config.cjs'))
  const signer = config.mac.sign
  if (typeof signer !== 'function') throw new Error('sign_x64: mac.sign is not the custom signer')
  const helper = {
    // app-builder-lib MacTargetHelper.getOptionsForFile for the mac target and a custom policy.
    getOptionsForFile: async (appPath, _target, policy) => file => ({
      entitlements: file === appPath
        ? policy.entitlements
        : file.includes('Library/LoginItems') ? policy.entitlementsLoginHelper : policy.entitlementsInherit,
      hardenedRuntime: policy.hardenedRuntime ?? undefined,
      timestamp: policy.timestamp || undefined,
      requirements: undefined,
      additionalArguments: policy.additionalArguments || undefined
    })
  }
  const opts = {
    identityValidation: false,
    // MacTargetHelper.buildSignOptions' built-in ignore list.
    ignore: file => file.endsWith('.kext') ||
      file.startsWith('/Contents/PlugIns', app.length) ||
      file.includes('/node_modules/puppeteer/.local-chromium') ||
      file.includes('/node_modules/playwright-firefox/.local-browsers') ||
      file.includes('/node_modules/playwright/.local-browsers'),
    identity,
    type: 'distribution',
    platform: 'darwin',
    version: config.electronVersion,
    app
  }
  await signer(opts, { helper })
  console.log(`[sign_x64] signed ${app}`)

  // afterSign (scripts/notarize.mjs): zip, notarize, staple.
  const notarize = (await load('notarize.mjs')).default
  await notarize({
    electronPlatformName: 'darwin',
    appOutDir: path.dirname(app),
    packager: { appInfo: { productFilename: path.basename(app, '.app') } }
  })
  console.log(`[sign_x64] notarized and stapled ${app}`)
} else {
  // scripts/notarize-dmg.mjs, step by step: its entry point insists on electron-builder's own record
  // of the app's signer, which a DMG repacked outside electron-builder does not have.
  const dmg = path.resolve(target)
  const { remainingNotaryBudgetMs, resolveNotaryAuth, runCommand, submitAndStaple, validateStapled } = await load('notarize.mjs')
  const { auth } = resolveNotaryAuth(process.env)
  const log = console.log
  await runCommand('codesign', ['--force', '--sign', identity, '--timestamp', '--verbose', dmg])
  await runCommand('codesign', ['--verify', '--verbose=2', dmg])
  const { deadline } = await submitAndStaple(dmg, dmg, auth, {
    log, label: 'notarize-dmg', waitBudgetMs: remainingNotaryBudgetMs({})
  })
  await runCommand('codesign', ['--verify', '--verbose=2', dmg])
  await validateStapled(dmg, { log, deadline, label: 'notarize-dmg' })
  await runCommand('spctl', ['-a', '-vv', '-t', 'open', '--context', 'context:primary-signature', dmg])
  console.log(`[sign_x64] signed, notarized, stapled and Gatekeeper-accepted ${dmg}`)
}
