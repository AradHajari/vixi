// Guard: no upstream art ships in the desktop app or webapp (vixi/desktop/assets.mjs).
//
// 1. Every image under apps/desktop/{src,public} is accounted for in exactly one table, so a new upstream
//    image after a merge fails here until someone decides what Vixi shows instead.
// 2. Every replacement exists, at the size of the file it replaces (upstream's CSS geometry stays right).
// 3. Every stylesheet url() and every source import of an overridden file is redirected by the plugin.
// 4. Files replaced in place no longer hold upstream's bytes (a merge that takes theirs back fails).
// 5. A built renderer (apps/desktop/dist, dist-webapp), when one exists, holds no upstream art by content.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { DROPPED, IMAGE_FILE, IMAGE_ROOTS, NEUTRAL, OVERRIDES, PUBLIC_OVERRIDES, REPLACED } from './assets.mjs'
import { rewriteCssArt, vixiArtFor } from './vite-plugin.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const appDir = path.join(repo, 'apps/desktop')
const posix = p => p.replaceAll('\\', '/')

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') yield* walk(full)
    } else {
      yield full
    }
  }
}

/** git's blob id of some bytes (what `git ls-tree` prints). */
const blobId = bytes => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')

const isDropped = rel => DROPPED.some(entry => rel === entry || rel.startsWith(`${entry}/`))

function shippedImages() {
  return IMAGE_ROOTS.flatMap(root => [...walk(path.join(appDir, root))])
    .map(file => posix(path.relative(appDir, file)))
    .filter(rel => IMAGE_FILE.test(rel) && !/\/(__fixtures__|__tests__|test)\//.test(rel))
}

/** Pixel size of a webp, avif, png or jpeg (enough of each header for the files the app ships). */
export function imageSize(bytes) {
  const ascii = (at, n) => bytes.toString('latin1', at, at + n)
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const kind = ascii(12, 4)
    if (kind === 'VP8X') return [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)]
    if (kind === 'VP8L') {
      const bits = bytes.readUInt32LE(21)
      return [1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)]
    }
    return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff]
  }
  if (ascii(1, 3) === 'PNG') return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
  const ispe = bytes.indexOf('ispe', 0, 'latin1')
  if (ispe > 0) return [bytes.readUInt32BE(ispe + 8), bytes.readUInt32BE(ispe + 12)]
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let at = 2; at < bytes.length;) {
      const marker = bytes[at + 1]
      if (marker >= 0xc0 && marker <= 0xc3) return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)]
      at += 2 + bytes.readUInt16BE(at + 2)
    }
  }
  return null
}

describe('upstream art', () => {
  it('every shipped image is in exactly one table', () => {
    const tables = [
      ['OVERRIDES', rel => OVERRIDES.has(rel)],
      ['PUBLIC_OVERRIDES', rel => PUBLIC_OVERRIDES.has(rel)],
      ['DROPPED', isDropped],
      ['REPLACED', rel => REPLACED.has(rel)],
      ['NEUTRAL', rel => NEUTRAL.has(rel)]
    ]
    const problems = shippedImages().flatMap(rel => {
      const hits = tables.filter(([, has]) => has(rel)).map(([name]) => name)
      return hits.length === 1 ? [] : [`${rel}: ${hits.length ? hits.join(' + ') : 'in no table (new upstream art? decide in vixi/desktop/assets.mjs)'}`]
    })
    assert.deepEqual(problems, [])
  })

  it('every table entry still exists upstream (stale entries hide a move)', () => {
    const missing = [...OVERRIDES.keys(), ...PUBLIC_OVERRIDES.keys(), ...DROPPED, ...REPLACED.keys(), ...NEUTRAL.keys()]
      .filter(rel => !existsSync(path.join(appDir, rel)))
    assert.deepEqual(missing, [])
  })

  it('every replacement exists at the size of the file it replaces', () => {
    const problems = []
    for (const [from, to] of [...OVERRIDES, ...PUBLIC_OVERRIDES]) {
      const target = path.join(here, to)
      if (!existsSync(target)) {
        problems.push(`${to}: missing (run node vixi/brand/tools/desktop_art.mjs)`)
        continue
      }
      if (from.endsWith('.svg')) continue
      const want = imageSize(readFileSync(path.join(appDir, from)))
      const got = imageSize(readFileSync(target))
      if (!want || !got || want[0] !== got[0] || want[1] !== got[1]) problems.push(`${to}: ${got} for ${from} ${want}`)
    }
    assert.deepEqual(problems, [])
  })

  it('stylesheets and imports that name an overridden file get the Vixi file', () => {
    const leftovers = []
    for (const file of walk(path.join(appDir, 'src'))) {
      if (!/\.(css|tsx?)$/.test(file) || /\.test\.tsx?$/.test(file)) continue
      const code = readFileSync(file, 'utf8')
      const rel = posix(path.relative(repo, file))
      if (file.endsWith('.css')) {
        for (const [, , url] of rewriteCssArt(code, file, appDir).matchAll(/url\(\s*(['"]?)([^'")]+?)\1\s*\)/g)) {
          const target = url.startsWith('@/') ? path.join(appDir, 'src', url.slice(2)) : path.resolve(path.dirname(file), url.split(/[?#]/)[0])
          if (OVERRIDES.has(posix(path.relative(appDir, target)))) leftovers.push(`${rel}: url(${url})`)
        }
        continue
      }
      for (const [, spec] of code.matchAll(/from\s+['"]([^'"]+\.(?:avif|webp|png|jpe?g|svg)(?:\?[^'"]*)?)['"]/g)) {
        const bare = spec.split('?')[0]
        const target = bare.startsWith('@/') ? path.join(appDir, 'src', bare.slice(2)) : path.resolve(path.dirname(file), bare)
        if (OVERRIDES.has(posix(path.relative(appDir, target))) && !vixiArtFor(target, appDir)) leftovers.push(`${rel}: ${spec}`)
      }
    }
    assert.deepEqual(leftovers, [])
  })

  it('files replaced in place hold Vixi art, not upstream bytes', () => {
    const reverted = [...REPLACED].filter(([rel, upstream]) => blobId(readFileSync(path.join(appDir, rel))) === upstream)
    assert.deepEqual(reverted.map(([rel]) => rel), [])
  })

  for (const dist of ['dist-webapp', 'dist']) {
    const outDir = path.join(appDir, dist)
    it(`a built renderer (apps/desktop/${dist}) ships no upstream art`, { skip: existsSync(path.join(outDir, 'index.html')) ? false : 'not built' }, () => {
      const upstream = new Map(REPLACED.entries())
      for (const rel of [...OVERRIDES.keys(), ...PUBLIC_OVERRIDES.keys()]) upstream.set(rel, blobId(readFileSync(path.join(appDir, rel))))
      for (const dropped of DROPPED) {
        const full = path.join(appDir, dropped)
        const files = statSync(full).isDirectory() ? [...walk(full)] : [full]
        for (const file of files) upstream.set(posix(path.relative(appDir, file)), blobId(readFileSync(file)))
      }
      const byBlob = new Map([...upstream].map(([rel, id]) => [id, rel]))
      // Small files are inlined into the bundle as data: URLs (Vite's assetsInlineLimit, 4 KiB).
      const inlined = [...OVERRIDES.keys()]
        .map(rel => [rel, readFileSync(path.join(appDir, rel))])
        .filter(([, bytes]) => bytes.length <= 4096)
        .map(([rel, bytes]) => [rel, rel.endsWith('.svg') ? null : bytes.toString('base64')])
        .filter(([, needle]) => needle)
      // The webapp build keeps the previous generation's chunks one build longer, for tabs still open on it
      // (scripts/build/webapp.mjs keepPreviousGeneration); only this generation's files (its manifest) count.
      const manifest = path.join(outDir, 'renderer-manifest.json')
      const current = existsSync(manifest)
        ? new Set(Object.values(JSON.parse(readFileSync(manifest, 'utf8'))).flatMap(chunk => [chunk.file, ...(chunk.css ?? []), ...(chunk.assets ?? [])]))
        : null
      const found = []
      for (const file of walk(outDir)) {
        const name = posix(path.relative(outDir, file))
        if (current && name.startsWith('assets/') && !current.has(name)) continue
        const where = posix(path.relative(appDir, file))
        if (/\.(js|css|html)$/.test(file)) {
          const text = readFileSync(file, 'utf8')
          for (const [rel, needle] of inlined) if (text.includes(needle)) found.push(`${where} inlines upstream's ${rel}`)
          continue
        }
        if (!IMAGE_FILE.test(file)) continue
        const hit = byBlob.get(blobId(readFileSync(file)))
        if (hit) found.push(`${where} is upstream's ${hit}`)
      }
      assert.deepEqual(found, [])
    })
  }
})
