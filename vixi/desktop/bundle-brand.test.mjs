// Guard: a built desktop renderer or webapp (apps/desktop/dist, dist-webapp) names no Nous and ships no
// Nous-named file. The rule data the renderer carries, the documented credits and the Nous Portal provider's
// own name are the only exceptions (bundle-brand.mjs).
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { PUBLIC_RENAMES } from './assets.mjs'
import { bundleNousLeaks, nousLeaks } from './bundle-brand.mjs'
import { forbiddenOutputs, renamePublicRefs, withoutComments } from './vite-plugin.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(here, '../../apps/desktop')

describe('bundle brand guard', () => {
  it('flags Nous copy and lets the documented credits, the Portal name and French "nous" through', () => {
    assert.equal(nousLeaks('`Built and maintained by Nous.`').length, 1)
    assert.equal(nousLeaks('title:`Nous Research`').length, 1)
    assert.deepEqual(nousLeaks('`Vixi is based on Hermes Agent by Nous Research (MIT).`'), [])
    assert.deepEqual(nousLeaks('`Reviewed by Nous Research (Hermes Agent).`'), [])
    assert.deepEqual(nousLeaks('`Sign in to Nous Portal`'), [])
    assert.deepEqual(nousLeaks('`Nous avons ouvert ${e} dans votre navigateur.`'), [])
    assert.deepEqual(nousLeaks('const re=/Hermes|Nous/'), [])
  })

  it('renames the Nous-named public files the app loads, in source and in the output', () => {
    const brandMark = readFileSync(path.join(appDir, 'src/components/brand-mark.tsx'), 'utf8')
    const renamed = renamePublicRefs(brandMark)
    assert.doesNotMatch(renamed, /['"]nous-girl/)
    assert.match(renamed, /'vixi-mark-dark\.png' : 'vixi-mark\.png'/)
    for (const [from, to] of PUBLIC_RENAMES) {
      assert.ok(existsSync(path.join(appDir, from)), `${from} moved upstream`)
      assert.doesNotMatch(to, /nous/i)
    }
    const out = mkdtempSync(path.join(os.tmpdir(), 'vixi-bundle-'))
    try {
      mkdirSync(path.join(out, 'assets'))
      writeFileSync(path.join(out, 'vixi-mark.png'), '')
      writeFileSync(path.join(out, 'assets', 'nous-girl-abc.png'), '')
      assert.deepEqual(forbiddenOutputs(out), ['assets/nous-girl-abc.png'])
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })

  it('keeps the rule set\'s notes out of the bundle', () => {
    assert.deepEqual(withoutComments({ _comment: 'x', groups: [{ _comment: ['y'], rules: [['a', 'b']] }] }), {
      groups: [{ rules: [['a', 'b']] }]
    })
  })

  for (const dist of ['dist-webapp', 'dist']) {
    const outDir = path.join(appDir, dist)
    it(`a built renderer (apps/desktop/${dist}) names no Nous and ships no Nous file`, { skip: existsSync(path.join(outDir, 'index.html')) ? false : 'not built' }, () => {
      assert.deepEqual(forbiddenOutputs(outDir), [])
      assert.deepEqual(bundleNousLeaks(outDir), {})
    })
  }
})
