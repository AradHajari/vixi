// The desktop payload publishes `vixi` beside `hermes` (vixi/UPSTREAM-EDITS.md).
//
// The payload's commands come from pyproject.toml [project.scripts] (scripts/build/agent.py), so a bundle
// carries hermes, hermes-acp, vixi and vixi-acp. apps/desktop/scripts/write-build-stamp.mjs qualifies them
// for side-by-side installs: a canary publishes hermes-canary and vixi-canary, never a bare name another
// install owns. The product identity's cliName stays `hermes` (identity.test.mjs says why).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { it } from 'node:test'

import * as msix from '../../apps/desktop/scripts/before-build.mjs'
import { stageDesktopLaunchers } from '../../apps/desktop/scripts/write-build-stamp.mjs'

const repo = path.resolve(import.meta.dirname, '../..')

function payloadWith(root, commands) {
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true })
  for (const [name, file] of Object.entries(commands)) fs.writeFileSync(path.join(root, file), `PE bytes for ${name}`)
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({
    target: 'win32-x64', launchers: Object.keys(commands), runtime: { commands }
  }))
  return root
}

const COMMANDS = { hermes: 'bin/hermes.exe', 'hermes-acp': 'bin/hermes-acp.exe', vixi: 'bin/vixi.exe', 'vixi-acp': 'bin/vixi-acp.exe' }

it('pyproject publishes vixi and vixi-acp for the same entry points as hermes and hermes-acp', () => {
  const toml = fs.readFileSync(path.join(repo, 'pyproject.toml'), 'utf8')
  const scripts = Object.fromEntries([...toml.split('[project.scripts]')[1].split('\n[')[0]
    .matchAll(/^([\w-]+) = "([^"]+)"$/gm)].map(([, name, entry]) => [name, entry]))
  assert.equal(scripts.vixi, scripts.hermes)
  assert.equal(scripts['vixi-acp'], scripts['hermes-acp'])
})

it('a stable bundle publishes hermes and vixi under their own names', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vixi-launchers-'))
  try {
    const manifest = stageDesktopLaunchers(payloadWith(root, COMMANDS), { cliName: 'hermes' })
    assert.deepEqual(manifest.launchers, ['hermes', 'hermes-acp', 'vixi', 'vixi-acp'])
    const xml = msix.appExecutionAliasExtensions(manifest.launchers)
    for (const name of manifest.launchers) assert.ok(xml.includes(`Alias="${name}.exe"`), name)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

it('a side-by-side bundle qualifies vixi like hermes, keeping the canonical files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vixi-launchers-'))
  try {
    for (const [cliName, vixiName] of [['hermes-canary', 'vixi-canary'], ['hermes-light', 'vixi-light'],
      ['hermes-abcdef1', 'vixi-abcdef1']]) {
      const payload = payloadWith(path.join(root, cliName), COMMANDS)
      const manifest = stageDesktopLaunchers(payload, { cliName })
      assert.deepEqual(manifest.launchers, [cliName, `${cliName}-acp`, vixiName, `${vixiName}-acp`])
      // Canonical command keys stay (backend consumers read them); their files point at the aliases.
      assert.deepEqual(Object.keys(manifest.runtime.commands), Object.keys(COMMANDS))
      assert.equal(manifest.runtime.commands.vixi, `bin/${vixiName}.exe`)
      assert.equal(fs.readFileSync(path.join(payload, manifest.runtime.commands.vixi), 'utf8'), 'PE bytes for vixi')
      assert.equal(fs.readFileSync(path.join(payload, 'bin/vixi.exe'), 'utf8'), 'PE bytes for vixi')
      const apps = msix.appExecutionAliasApplications(manifest.launchers, { appNamePascal: 'VixiCanary', displayName: 'Vixi Canary' })
      assert.ok(apps.includes(`Alias="${vixiName}.exe"`) && !apps.includes('Alias="vixi.exe"'))
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
