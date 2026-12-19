#!/usr/bin/env node
// Render the Vixi art that replaces upstream's illustrations in the desktop app and webapp.
//
// Upstream paints its own art (mythic cyanotype photographs, a winged mark, a navy-and-blue palette) on
// the welcome artworks, page heroes, gateway-mode cards, sidebar cards and agent orbs. Vixi's
// equivalents are drawn here from the brand tokens (vixi/brand/tokens.json): calm light fields on ink or
// paper, one iris accent, the prism spectrum used only as light, the Vixi mark where upstream drew its
// wing, and the mascot (vixi/brand/mascot) on the plan feature tiles. Every file is drawn at the size and
// with the alpha of the upstream file it replaces, so upstream's CSS (geometry, blend modes, fades) is
// unchanged. vixi/desktop/assets.mjs maps each upstream file to its replacement; the vite plugin swaps
// them at build time.
//
// Deterministic (seeded), so a re-run rewrites identical bytes on the same Chromium.
//   node vixi/brand/tools/desktop_art.mjs            # write vixi/desktop/art/
//   node vixi/brand/tools/desktop_art.mjs --out DIR  # write elsewhere (to preview)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const repo = path.resolve(root, '..')
const outArg = process.argv.indexOf('--out')
const OUT = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : path.join(root, 'desktop/art')
const TOKENS = JSON.parse(readFileSync(path.join(root, 'brand/tokens.json'), 'utf8'))
const MARK_SVG = readFileSync(path.join(root, 'brand/logo/vixi-mark-white.svg'), 'utf8')
const MARK_PATH = MARK_SVG.match(/ d="([^"]+)"/)[1]

const { chromium } = createRequire(path.join(repo, 'apps/desktop/package.json'))('@playwright/test')

// [file, width, height, painter, options]. Sizes and alpha follow the upstream file each one replaces.
const JOBS = [
  ...['ascend', 'cathedral', 'forest', 'angel', 'sword', 'throne', 'lattice', 'karborn'].flatMap(name => {
    const size = { ascend: [2200, 1680], angel: [2400, 1527], karborn: [2048, 1509] }[name] ?? [2048, 2048]
    const thumb = [Math.round((size[0] / size[1]) * 400), 400]
    return [
      [`artwork-${name}.webp`, ...size, 'artwork', { name }],
      [`artwork-${name}-thumb.webp`, ...thumb, 'artwork', { name }]
    ]
  }),
  ['artwork-wing.webp', 1600, 1600, 'markWatermark', { color: 'iris', alpha: 1 }],
  ['artwork-wing-thumb.webp', 400, 400, 'markWatermark', { color: 'iris', alpha: 1 }],
  ['artwork-wing-ghost.webp', 1600, 1600, 'markWatermark', { color: 'white', alpha: 0.55 }],
  ['artwork-wing-ghost-thumb.webp', 400, 400, 'markWatermark', { color: 'white', alpha: 0.55 }],
  ['page-hero-tide-dark.webp', 1920, 1005, 'hero', { kind: 'tide', mode: 'dark' }],
  ['page-hero-tide-light.webp', 1024, 536, 'hero', { kind: 'tide', mode: 'light' }],
  ['page-hero-stream-dark.webp', 1920, 732, 'hero', { kind: 'stream', mode: 'dark' }],
  ['page-hero-stream-light.webp', 1290, 492, 'hero', { kind: 'stream', mode: 'light' }],
  ['page-hero-veil-dark.webp', 1920, 1072, 'hero', { kind: 'veil', mode: 'dark' }],
  ['page-hero-veil-light.webp', 1290, 720, 'hero', { kind: 'veil', mode: 'light' }],
  ...['local', 'remote', 'cloud'].map(kind => [`gateway-mode-${kind}.webp`, 558, 388, 'gatewayMode', { kind }]),
  ['gateway-mode-ssh.webp', 279, 194, 'gatewayMode', { kind: 'ssh' }],
  // The boot screen's animated wing: the mark, white on clear, as upstream's engraving is.
  ['wing-engraved.webp', 1440, 779, 'markWatermark', { color: 'white', alpha: 1 }],
  ['account-portrait.webp', 480, 268, 'accountPortrait', {}],
  ['settings-agent-lattice.webp', 960, 960, 'latticeOrb', {}],
  ['sidebar-agent-crt.webp', 612, 1329, 'scanlines', {}],
  ['filler-bg0.jpg', 1444, 1444, 'filler', {}],
  ['agent-avatars-sheet.webp', 2560, 2560, 'avatarSheet', {}],
  ...[['automation', 'build'], ['connect', 'devices'], ['memory', 'memory'], ['sandbox', 'shield']].map(([tier, pose]) =>
    [`feature-${tier}.webp`, 128, 128, 'mascot', { src: pathToFileURL(path.join(root, `brand/mascot/${pose}.webp`)).href }])
]

// Runs in the page: every painter draws on a 2D canvas.
function painters() {
  const C = window.__TOKENS
  const IRIS = C.light.accent
  const IRIS_LIGHT = C.dark.accentInk
  const INK = C.logoInk
  const [VIOLET, SKY, MINT, PEACH] = C.prism

  const rng = seed => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
  const seedOf = text => [...text].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7)

  const rgba = (hex, a) => {
    const n = parseInt(hex.slice(1), 16)
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`
  }

  const glow = (ctx, x, y, r, color, a) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r)
    g.addColorStop(0, rgba(color, a))
    g.addColorStop(0.45, rgba(color, a * 0.45))
    g.addColorStop(1, rgba(color, 0))
    ctx.fillStyle = g
    ctx.fillRect(x - r, y - r, r * 2, r * 2)
  }

  // Fine film grain, so large fields do not band.
  const grain = (ctx, w, h, amount, rand) => {
    const img = ctx.getImageData(0, 0, w, h)
    for (let i = 0; i < img.data.length; i += 4) {
      const n = (rand() - 0.5) * amount
      img.data[i] += n
      img.data[i + 1] += n
      img.data[i + 2] += n
    }
    ctx.putImageData(img, 0, 0)
  }

  const fill = (ctx, w, h, color) => {
    ctx.fillStyle = color
    ctx.fillRect(0, 0, w, h)
  }

  const mark = (ctx, cx, cy, size, rotate = 0) => {
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(rotate)
    ctx.scale(size / 416, size / 416)
    ctx.translate(-208, -208)
    ctx.fill(new Path2D(window.__MARK))
    ctx.restore()
  }

  const beam = (ctx, x, top, bottom, width, color, a) => {
    const g = ctx.createLinearGradient(x - width, 0, x + width, 0)
    g.addColorStop(0, rgba(color, 0))
    g.addColorStop(0.5, rgba(color, a))
    g.addColorStop(1, rgba(color, 0))
    ctx.fillStyle = g
    ctx.fillRect(x - width, top, width * 2, bottom - top)
  }

  // Fade the canvas's alpha towards the bottom (upstream's gateway cards fade into the card).
  const fadeBottom = (ctx, w, h, from) => {
    ctx.globalCompositeOperation = 'destination-in'
    const g = ctx.createLinearGradient(0, 0, 0, h)
    g.addColorStop(0, 'rgba(0,0,0,1)')
    g.addColorStop(from, 'rgba(0,0,0,1)')
    g.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, w, h)
    ctx.globalCompositeOperation = 'source-over'
  }

  const ARTWORKS = {
    // A column of light from above.
    ascend(ctx, w, h) {
      beam(ctx, w * 0.5, 0, h, w * 0.16, IRIS, 0.55)
      beam(ctx, w * 0.5, 0, h, w * 0.04, IRIS_LIGHT, 0.5)
      glow(ctx, w * 0.5, h * 0.05, w * 0.45, VIOLET, 0.5)
      glow(ctx, w * 0.5, h * 0.62, w * 0.12, '#FFFFFF', 0.25)
    },
    // One round window of light.
    cathedral(ctx, w, h) {
      glow(ctx, w * 0.5, h * 0.36, w * 0.42, IRIS, 0.55)
      glow(ctx, w * 0.5, h * 0.36, w * 0.14, IRIS_LIGHT, 0.75)
      glow(ctx, w * 0.5, h * 0.36, w * 0.05, '#FFFFFF', 0.7)
      beam(ctx, w * 0.5, h * 0.36, h, w * 0.08, IRIS, 0.18)
    },
    // Light falling between tall shapes.
    forest(ctx, w, h, rand) {
      for (let i = 0; i < 9; i++) beam(ctx, w * (0.1 + 0.8 * rand()), 0, h, w * (0.01 + 0.03 * rand()), i % 3 ? IRIS : SKY, 0.12 + 0.18 * rand())
      glow(ctx, w * 0.5, h * 0.08, w * 0.5, SKY, 0.28)
    },
    // Two wide soft fields, left and right.
    angel(ctx, w, h) {
      glow(ctx, w * 0.3, h * 0.42, w * 0.32, IRIS, 0.55)
      glow(ctx, w * 0.7, h * 0.42, w * 0.32, VIOLET, 0.5)
      glow(ctx, w * 0.5, h * 0.38, w * 0.1, '#FFFFFF', 0.35)
    },
    // One bright hairline.
    sword(ctx, w, h) {
      glow(ctx, w * 0.5, h * 0.55, w * 0.38, IRIS, 0.45)
      beam(ctx, w * 0.5, h * 0.08, h * 0.95, w * 0.006, '#FFFFFF', 0.85)
      beam(ctx, w * 0.5, h * 0.08, h * 0.95, w * 0.03, IRIS_LIGHT, 0.4)
    },
    // A low horizon.
    throne(ctx, w, h) {
      const g = ctx.createLinearGradient(0, h * 0.5, 0, h)
      g.addColorStop(0, rgba(IRIS, 0))
      g.addColorStop(0.7, rgba(IRIS, 0.42))
      g.addColorStop(1, rgba(VIOLET, 0.2))
      ctx.fillStyle = g
      ctx.fillRect(0, h * 0.5, w, h * 0.5)
      glow(ctx, w * 0.5, h * 0.84, w * 0.3, PEACH, 0.22)
      glow(ctx, w * 0.5, h * 0.84, w * 0.08, '#FFFFFF', 0.45)
    },
    // A field of points around a soft sphere.
    lattice(ctx, w, h) {
      glow(ctx, w * 0.5, h * 0.5, w * 0.3, IRIS, 0.55)
      const step = w / 28
      for (let y = step / 2; y < h; y += step) {
        for (let x = step / 2; x < w; x += step) {
          const d = Math.hypot(x - w / 2, y - h / 2) / (w / 2)
          ctx.fillStyle = rgba('#FFFFFF', Math.max(0, 0.6 - d * 0.5))
          ctx.beginPath()
          ctx.arc(x, y, Math.max(1, w / 400), 0, Math.PI * 2)
          ctx.fill()
        }
      }
    },
    // Fine radial lines, like an engraving (painted with `screen`).
    karborn(ctx, w, h, rand) {
      ctx.strokeStyle = rgba('#FFFFFF', 0.08)
      ctx.lineWidth = Math.max(1, w / 1400)
      for (let i = 0; i < 260; i++) {
        const a = rand() * Math.PI * 2
        const r0 = w * (0.05 + 0.1 * rand())
        const r1 = w * (0.3 + 0.4 * rand())
        ctx.beginPath()
        ctx.moveTo(w / 2 + Math.cos(a) * r0, h / 2 + Math.sin(a) * r0)
        ctx.lineTo(w / 2 + Math.cos(a) * r1, h / 2 + Math.sin(a) * r1)
        ctx.stroke()
      }
      glow(ctx, w * 0.5, h * 0.5, w * 0.18, IRIS, 0.35)
    }
  }

  return {
    artwork(ctx, w, h, { name }) {
      const rand = rng(seedOf(name))
      fill(ctx, w, h, INK)
      ARTWORKS[name](ctx, w, h, rand)
      grain(ctx, w, h, 10, rand)
    },
    // Upstream's wing watermark: the Vixi mark, drawn as fine hatching on transparent.
    markWatermark(ctx, w, h, { color, alpha }) {
      const ink = color === 'iris' ? IRIS : '#FFFFFF'
      ctx.strokeStyle = rgba(ink, alpha)
      ctx.lineWidth = Math.max(1, w / 520)
      for (let x = -h; x < w; x += Math.max(3, w / 220)) {
        ctx.beginPath()
        ctx.moveTo(x, h)
        ctx.lineTo(x + h, 0)
        ctx.stroke()
      }
      // Keep the hatching only inside the mark.
      const off = new OffscreenCanvas(w, h)
      const o = off.getContext('2d')
      o.fillStyle = '#000'
      mark(o, w * 0.5, h * 0.5, w * 0.46)
      ctx.globalCompositeOperation = 'destination-in'
      ctx.drawImage(off, 0, 0)
      ctx.globalCompositeOperation = 'source-over'
    },
    hero(ctx, w, h, { kind, mode }) {
      const rand = rng(seedOf(kind + mode))
      const dark = mode === 'dark'
      fill(ctx, w, h, dark ? INK : '#FFFFFF')
      const a = dark ? 0.55 : 0.32
      if (kind === 'tide') {
        glow(ctx, w * 0.25, -h * 0.1, w * 0.45, IRIS, a)
        glow(ctx, w * 0.75, -h * 0.05, w * 0.4, VIOLET, a * 0.8)
        glow(ctx, w * 0.55, h * 0.05, w * 0.25, SKY, a * 0.4)
      } else if (kind === 'stream') {
        const g = ctx.createLinearGradient(0, 0, 0, h * 0.55)
        g.addColorStop(0, rgba(IRIS, a))
        g.addColorStop(1, rgba(IRIS, 0))
        ctx.fillStyle = g
        ctx.fillRect(0, 0, w, h * 0.55)
        glow(ctx, w * 0.7, 0, w * 0.3, VIOLET, a * 0.7)
      } else {
        glow(ctx, w * 0.92, h * 0.05, w * 0.42, IRIS, a)
        glow(ctx, w * 0.78, h * 0.18, w * 0.2, VIOLET, a * 0.6)
        glow(ctx, w * 0.98, h * 0.3, w * 0.16, MINT, a * 0.25)
      }
      grain(ctx, w, h, dark ? 8 : 5, rand)
    },
    // Where an agent runs: one machine, a machine reached over a link, a cloud, a shell.
    gatewayMode(ctx, w, h, { kind }) {
      fill(ctx, w, h, INK)
      ctx.fillStyle = rgba('#FFFFFF', 0.9)
      const sq = (x, y, s) => {
        ctx.beginPath()
        ctx.roundRect(x - s / 2, y - s / 2, s, s, s * 0.24)
        ctx.fill()
      }
      if (kind === 'local') {
        glow(ctx, w * 0.5, h * 0.42, w * 0.42, IRIS, 0.6)
        sq(w * 0.5, h * 0.42, h * 0.2)
      } else if (kind === 'remote') {
        glow(ctx, w * 0.3, h * 0.42, w * 0.3, IRIS, 0.5)
        glow(ctx, w * 0.7, h * 0.42, w * 0.3, VIOLET, 0.45)
        ctx.fillRect(w * 0.3, h * 0.42 - 0.75, w * 0.4, 1.5)
        sq(w * 0.3, h * 0.42, h * 0.15)
        sq(w * 0.7, h * 0.42, h * 0.15)
      } else if (kind === 'cloud') {
        glow(ctx, w * 0.5, h * 0.4, w * 0.45, SKY, 0.35)
        glow(ctx, w * 0.5, h * 0.42, w * 0.32, IRIS, 0.5)
        const rand = rng(11)
        for (let i = 0; i < 26; i++) {
          ctx.globalAlpha = 0.35 + 0.5 * rand()
          ctx.beginPath()
          ctx.arc(w * (0.32 + 0.36 * rand()), h * (0.28 + 0.26 * rand()), 1 + 2.2 * rand(), 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.globalAlpha = 1
      } else {
        glow(ctx, w * 0.5, h * 0.42, w * 0.4, IRIS, 0.5)
        ctx.strokeStyle = rgba('#FFFFFF', 0.9)
        ctx.lineWidth = 3
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        ctx.beginPath()
        ctx.moveTo(w * 0.4, h * 0.32)
        ctx.lineTo(w * 0.48, h * 0.42)
        ctx.lineTo(w * 0.4, h * 0.52)
        ctx.stroke()
        ctx.fillRect(w * 0.52, h * 0.5, w * 0.09, 3)
      }
      fadeBottom(ctx, w, h, 0.55)
    },
    accountPortrait(ctx, w, h) {
      fill(ctx, w, h, INK)
      glow(ctx, w * 0.5, h * 0.5, w * 0.4, IRIS, 0.5)
      ctx.fillStyle = rgba('#FFFFFF', 0.92)
      mark(ctx, w * 0.5, h * 0.5, h * 0.36)
      grain(ctx, w, h, 8, rng(3))
    },
    latticeOrb(ctx, w, h) {
      fill(ctx, w, h, INK)
      ARTWORKS.lattice(ctx, w, h)
      grain(ctx, w, h, 8, rng(5))
    },
    // A quiet striped texture for the sidebar agent card (upstream: a CRT glow).
    scanlines(ctx, w, h) {
      fill(ctx, w, h, '#000000')
      const rand = rng(9)
      for (let i = 0; i < 7; i++) glow(ctx, w * (0.2 + 0.6 * rand()), h * rand(), w * (0.3 + 0.3 * rand()), '#FFFFFF', 0.18)
      ctx.fillStyle = 'rgba(0,0,0,0.35)'
      for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 2)
    },
    // The optional window backdrop (drawn at 2.5% opacity): a soft grey field.
    filler(ctx, w, h) {
      fill(ctx, w, h, '#FFFFFF')
      const rand = rng(17)
      for (let i = 0; i < 14; i++) glow(ctx, w * rand(), h * rand(), w * (0.15 + 0.3 * rand()), '#000000', 0.25)
      grain(ctx, w, h, 14, rand)
    },
    // 16 × 16 grayscale orbs; the app tints each with the agent's colour (`mix-blend-mode: lighten`).
    avatarSheet(ctx, w, h) {
      fill(ctx, w, h, '#000000')
      const cell = w / 16
      const motifs = [
        (c, r, rand) => glow(c, r * (0.6 + 0.8 * rand()), r * (0.6 + 0.8 * rand()), r * (0.9 + 0.6 * rand()), '#FFFFFF', 0.9),
        (c, r, rand) => {
          c.strokeStyle = '#FFFFFF'
          c.lineWidth = r * (0.05 + 0.08 * rand())
          for (let k = 1; k < 6; k++) { c.beginPath(); c.arc(r, r, r * k * 0.2, 0, Math.PI * 2); c.stroke() }
        },
        (c, r, rand) => {
          c.translate(r, r); c.rotate(rand() * Math.PI); c.translate(-r, -r)
          c.fillStyle = '#FFFFFF'
          const band = r * (0.12 + 0.2 * rand())
          for (let y = -r; y < r * 3; y += band * 2) c.fillRect(-r, y, r * 4, band)
        },
        (c, r, rand) => {
          c.fillStyle = '#FFFFFF'
          const s = r * (0.2 + 0.15 * rand())
          for (let y = s / 2; y < r * 2; y += s) for (let x = s / 2; x < r * 2; x += s) { c.beginPath(); c.arc(x, y, s * 0.28, 0, Math.PI * 2); c.fill() }
        },
        (c, r, rand) => {
          c.fillStyle = '#FFFFFF'
          const s = r * (0.45 + 0.2 * rand())
          const gap = r * 0.12
          for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
            c.beginPath(); c.roundRect(r + dx * (gap + s / 2) - s / 2, r + dy * (gap + s / 2) - s / 2, s, s, s * 0.25); c.fill()
          }
        },
        (c, r, rand) => {
          c.fillStyle = '#FFFFFF'
          c.translate(r, r); c.rotate(rand() * Math.PI / 4)
          c.beginPath()
          for (let k = 0; k < 16; k++) {
            const rr = k % 2 ? r * 0.25 : r * (0.75 + 0.2 * rand())
            c.lineTo(Math.cos((k * Math.PI) / 8) * rr, Math.sin((k * Math.PI) / 8) * rr)
          }
          c.fill()
        },
        (c, r, rand) => {
          const g = c.createLinearGradient(0, 0, 0, r * 2)
          const at = 0.3 + 0.4 * rand()
          g.addColorStop(0, '#FFFFFF'); g.addColorStop(at, '#888888'); g.addColorStop(Math.min(1, at + 0.02), '#111111'); g.addColorStop(1, '#333333')
          c.fillStyle = g; c.fillRect(0, 0, r * 2, r * 2)
        },
        (c, r, rand) => {
          c.strokeStyle = '#FFFFFF'
          c.lineWidth = r * 0.1
          for (let k = 0; k < 4; k++) {
            c.beginPath(); c.arc(r * (0.4 + 1.2 * rand()), r * (0.4 + 1.2 * rand()), r * (0.3 + 0.6 * rand()), rand() * 6, rand() * 6 + 2); c.stroke()
          }
        }
      ]
      for (let i = 0; i < 256; i++) {
        const rand = rng(1000 + i * 7919)
        const x = (i % 16) * cell
        const y = Math.floor(i / 16) * cell
        const r = cell / 2 - 2
        ctx.save()
        ctx.translate(x + 2, y + 2)
        ctx.beginPath(); ctx.arc(r, r, r, 0, Math.PI * 2); ctx.clip()
        const base = Math.round(20 + 40 * rand())
        ctx.fillStyle = `rgb(${base},${base},${base})`
        ctx.fillRect(0, 0, r * 2, r * 2)
        const first = Math.floor(rand() * motifs.length)
        ctx.save(); ctx.globalAlpha = 0.85; motifs[first](ctx, r, rand); ctx.restore()
        if (rand() < 0.5) {
          ctx.save(); ctx.globalAlpha = 0.35; ctx.globalCompositeOperation = 'lighter'
          motifs[(first + 1 + Math.floor(rand() * (motifs.length - 1))) % motifs.length](ctx, r, rand); ctx.restore()
        }
        if (rand() < 0.5) {
          ctx.globalCompositeOperation = 'difference'; ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, r * 2, r * 2); ctx.globalCompositeOperation = 'source-over'
        }
        ctx.restore()
      }
    },
    async mascot(ctx, w, h, { src }) {
      const img = new Image()
      img.src = src
      await img.decode()
      ctx.drawImage(img, w * 0.06, h * 0.06, w * 0.88, h * 0.88)
    }
  }
}

mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch({ args: ['--allow-file-access-from-files'] })
const page = await browser.newPage()
const blank = path.join(OUT, '.blank.html')
writeFileSync(blank, '<!doctype html><title>art</title>')
await page.goto(pathToFileURL(blank).href)
await page.evaluate(([tokens, markPath, source]) => {
  window.__TOKENS = tokens
  window.__MARK = markPath
  window.__PAINTERS = new Function(`return (${source})()`)()
}, [TOKENS.color, MARK_PATH, painters.toString()])

for (const [file, w, h, painter, options] of JOBS) {
  const dataUrl = await page.evaluate(async ([w, h, painter, options, type]) => {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    await window.__PAINTERS[painter](ctx, w, h, options)
    return canvas.toDataURL(type, 0.86)
  }, [w, h, painter, options, file.endsWith('.jpg') ? 'image/jpeg' : 'image/webp'])
  writeFileSync(path.join(OUT, file), Buffer.from(dataUrl.split(',')[1], 'base64'))
  console.log(`${file} ${w}×${h}`)
}
writeFileSync(path.join(OUT, 'catalog-wing-retro.svg'), wingSvg())
console.log('catalog-wing-retro.svg')
await browser.close()
const { rmSync } = await import('node:fs')
rmSync(blank)

// Upstream's wing glyph (catalog banner, boot screen, chat intro) is a luminance mask in a 78.1 × 156.92
// box that the CSS turns 45°. The Vixi mark is drawn turned back by 45°, so it lands upright.
function wingSvg() {
  const [w, h] = [78.1, 156.92]
  const size = w * 0.82
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><g transform="translate(${w / 2} ${h / 2}) rotate(-45) scale(${size / 416}) translate(-208 -208)"><path fill="#FFFFFF" d="${MARK_PATH}"/></g></svg>\n`
}
