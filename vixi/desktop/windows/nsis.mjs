// Wrap the packaged Windows app that upstream's bundle build leaves in apps/desktop/release
// (win-unpacked, the same tree its MSIX holds) in an NSIS installer. Upstream ships MSIX only,
// which Windows refuses to install unsigned; an unsigned NSIS installer still installs.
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

const builder = pinnedPackageRoot(source, 'electron-builder')
const bin = JSON.parse(fs.readFileSync(path.join(builder, 'package.json'), 'utf8')).bin['electron-builder']
const env = {
  ...process.env,
  HERMES_DESKTOP_VARIANT: 'bundled',
  HERMES_PAYLOAD_TAG: `v${version}`,
  NODE_OPTIONS: builderNodeOptions()
}
delete env.HERMES_BUILD_COMMIT
// Never sign: the config only signs when these are set.
for (const name of Object.keys(env)) if (name.startsWith('AZURE_')) delete env[name]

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
// NSIS cannot embed more than 2 GiB; show how close the app archive comes.
for (const name of fs.readdirSync(path.join(app, 'release'))) {
  if (/\.(?:7z|exe)$/.test(name)) {
    console.log(`nsis: ${name} ${(fs.statSync(path.join(app, 'release', name)).size / 2 ** 20).toFixed(1)} MiB`)
  }
}
process.exitCode = result.status ?? 1
