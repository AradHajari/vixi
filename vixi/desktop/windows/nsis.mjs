// Wrap the packaged Windows app that upstream's bundle build leaves in apps/desktop/release
// (win-unpacked, the same tree its MSIX holds) in an NSIS installer. Upstream ships MSIX only,
// which Windows refuses to install unsigned; an unsigned NSIS installer still installs.
// VIXI_WINDOWS_SIGNING=azure (with the AZURE_SIGN_* set) signs the installer as well.
//
//   node vixi/desktop/windows/nsis.mjs --version 0.23.6 --arch x64 [-- <electron-builder args>]
//
// Runs after scripts/bundles/desktop.py on the same checkout, with the release identity that build
// used (HERMES_PAYLOAD_TAG=v<version>, no commit suffix), so the installer names the app "Vixi".
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { pinnedPackageRoot } from '../../../apps/desktop/scripts/prepare-packaging-tools.mjs'
import { builderNodeOptions } from '../../../apps/desktop/scripts/run-electron-builder.mjs'

const source = path.resolve(import.meta.dirname, '../../..')
const app = path.join(source, 'apps/desktop')

const { values, positionals } = parseArgs({
  options: { version: { type: 'string' }, arch: { type: 'string' } }, allowPositionals: true
})
const { version, arch } = values
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('--version X.Y.Z is required')
if (arch !== 'x64' && arch !== 'arm64') throw new Error('--arch must be x64 or arm64')

const unpacked = path.join(app, 'release', arch === 'x64' ? 'win-unpacked' : 'win-arm64-unpacked')
if (!fs.existsSync(path.join(unpacked, 'Vixi.exe'))) {
  throw new Error(`${unpacked} has no Vixi.exe; build the bundle with the release identity first`)
}

// The update feed the installed app reads (electron/updater/nsis-client.ts): the latest GitHub release
// of this repository, where electron-builder's stable.yml (from the config's nsis.publish) is uploaded
// beside the installer. --prepackaged skips the pack step that writes this file, so write it here,
// with the cache dir name electron-updater needs. A signed build (Azure Trusted Signing, see below)
// adds publisherName, so the updater refuses a next installer not signed by the same publisher.
const releaseRepo = process.env.GITHUB_REPOSITORY || 'AradHajari/vixi'
const signing = process.env.VIXI_WINDOWS_SIGNING === 'azure'
const publisher = signing ? process.env.AZURE_SIGN_PUBLISHER?.trim() : undefined
if (signing && (!publisher || !process.env.AZURE_SIGN_ENDPOINT || !process.env.AZURE_CLIENT_ID)) {
  throw new Error('VIXI_WINDOWS_SIGNING=azure needs AZURE_SIGN_ENDPOINT, AZURE_SIGN_ACCOUNT, AZURE_SIGN_PROFILE, AZURE_SIGN_PUBLISHER and AZURE_CLIENT_ID')
}
fs.writeFileSync(path.join(unpacked, 'resources', 'app-update.yml'), [
  'provider: generic',
  `url: https://github.com/${releaseRepo}/releases/latest/download`,
  'channel: stable',
  'useMultipleRangeRequest: false',
  'updaterCacheDirName: vixi-updater',
  ...(publisher ? [`publisherName:\n  - ${JSON.stringify(publisher)}`] : []),
  ''
].join('\n'))

const builder = pinnedPackageRoot(source, 'electron-builder')
const bin = JSON.parse(fs.readFileSync(path.join(builder, 'package.json'), 'utf8')).bin['electron-builder']
const env = {
  ...process.env,
  HERMES_DESKTOP_VARIANT: 'bundled',
  HERMES_PAYLOAD_TAG: `v${version}`,
  NODE_OPTIONS: builderNodeOptions()
}
delete env.HERMES_BUILD_COMMIT
// The config signs (installer and uninstaller, through scripts/batch-sign-binaries.mjs) only when the
// AZURE_SIGN_* set is present: keep it for a signed build, drop any stray one otherwise.
if (!signing) for (const name of Object.keys(env)) if (name.startsWith('AZURE_')) delete env[name]

const result = spawnSync(process.execPath, [path.join(builder, bin),
  '--prepackaged', unpacked, '--win', 'nsis', `--${arch}`,
  '--config', 'electron-builder.config.cjs', '--publish', 'never',
  `-c.extraMetadata.version=${version}`,
  // electron-builder 27's default NSIS bundle runs makensis through a .cmd wrapper that garbles
  // the quoted VIAddVersionKey arguments ("unterminated string parsing line"); the legacy
  // toolset runs makensis.exe directly.
  '-c.toolsets.nsis=0.0.0',
  // The uninstall entry's help/info links default to package.json's repository (upstream's).
  '-c.extraMetadata.homepage=https://tavix.dev',
  ...positionals], { cwd: app, stdio: 'inherit', env })
if (result.error) throw result.error
// electron-updater's Windows feed names no architecture: an arm64 build publishes its own file,
// which the arm64 app reads (electron/updater/nsis-client.ts).
const feed = path.join(app, 'release', 'stable.yml')
if (result.status === 0 && arch === 'arm64' && fs.existsSync(feed)) {
  fs.renameSync(feed, path.join(app, 'release', 'stable-arm64.yml'))
}
// NSIS cannot embed more than 2 GiB; show how close the app archive comes.
for (const name of fs.readdirSync(path.join(app, 'release'))) {
  if (/\.(?:7z|exe)$/.test(name)) {
    console.log(`nsis: ${name} ${(fs.statSync(path.join(app, 'release', name)).size / 2 ** 20).toFixed(1)} MiB`)
  }
}
process.exitCode = result.status ?? 1
