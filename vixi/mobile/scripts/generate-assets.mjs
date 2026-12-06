#!/usr/bin/env node
// Generates every app icon, splash and launch asset for iOS and Android from the brand sources:
//   vixi/brand/logo/vixi-app-icon.svg   app icon (white squares, red star, ink square)
//   vixi/brand/logo/vixi-mark-*.svg     the mark alone (splash, dark/tinted/monochrome icons)
//   vixi/brand/tokens.json              colours (ink, paper per theme)
// Run: npm run assets   (re-run whenever the brand files change; outputs are committed)

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const brand = join(root, '..', 'brand')
const tokens = JSON.parse(await readFile(join(brand, 'tokens.json'), 'utf8'))
const svg = async (name) => readFile(join(brand, 'logo', name), 'utf8')

const appIcon = await svg('vixi-app-icon.svg')
const markLight = await svg('vixi-mark-color.svg') // ink squares, red star: for light backgrounds
const markDark = await svg('vixi-mark-color-dark.svg') // white squares, red star: for dark backgrounds
const markWhite = await svg('vixi-mark-white.svg') // one colour: monochrome / tinted icons

const INK = tokens.color.logoInk
const PAPER_LIGHT = tokens.color.light.paper
const PAPER_DARK = tokens.color.dark.paper

// iOS masks icons itself, so its icon is the brand icon without the rounded corners.
const fullBleedIcon = appIcon.replace(/<rect([^>]*?)rx="[\d.]+"/, '<rect$1rx="0"')

async function ensureDir(file) {
  await mkdir(dirname(file), { recursive: true })
}

/** Rasterise an SVG at about twice the target size (sharp's density is DPI against 72). */
function raster(svgSource, size) {
  const width = Number(/viewBox="[\d.]+ [\d.]+ ([\d.]+)/.exec(svgSource)?.[1] ?? 1024)
  return sharp(Buffer.from(svgSource), { density: Math.max(72, (72 * size * 2) / width) })
}

async function png(file, svgSource, size, { background = null, scale = 1 } = {}) {
  await ensureDir(file)
  const inner = Math.round(size * scale)
  const layer = await raster(svgSource, inner).resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
  const canvas = sharp({
    create: { width: size, height: size, channels: 4, background: background ?? { r: 0, g: 0, b: 0, alpha: 0 } },
  })
  await canvas
    .composite([{ input: layer, gravity: 'center' }])
    .flatten(background ? { background } : false)
    .png({ compressionLevel: 9 })
    .toFile(file)
}

async function json(file, data) {
  await ensureDir(file)
  await writeFile(file, `${JSON.stringify(data, null, 2)}\n`)
}

function rgb(hex) {
  const v = Number.parseInt(hex.slice(1), 16)
  return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 }
}

// ---- iOS ------------------------------------------------------------------------------------

const ios = join(root, 'ios', 'App', 'App', 'Assets.xcassets')
const info = { author: 'xcode', version: 1 }

async function iosAssets() {
  const icons = join(ios, 'AppIcon.appiconset')
  await rm(icons, { recursive: true, force: true })
  await png(join(icons, 'AppIcon-1024.png'), fullBleedIcon, 1024, { background: rgb(INK) })
  // Dark: the mark on transparent (iOS draws its dark backdrop). Tinted: one-colour mark.
  await png(join(icons, 'AppIcon-1024-dark.png'), markDark, 1024, { scale: 0.41 })
  await png(join(icons, 'AppIcon-1024-tinted.png'), markWhite, 1024, { scale: 0.41, background: { r: 0, g: 0, b: 0, alpha: 1 } })
  await json(join(icons, 'Contents.json'), {
    images: [
      { filename: 'AppIcon-1024.png', idiom: 'universal', platform: 'ios', size: '1024x1024' },
      { appearances: [{ appearance: 'luminosity', value: 'dark' }], filename: 'AppIcon-1024-dark.png', idiom: 'universal', platform: 'ios', size: '1024x1024' },
      { appearances: [{ appearance: 'luminosity', value: 'tinted' }], filename: 'AppIcon-1024-tinted.png', idiom: 'universal', platform: 'ios', size: '1024x1024' },
    ],
    info,
  })

  // Launch screen image (LaunchScreen.storyboard shows "Splash" aspect-fill, centred).
  const splash = join(ios, 'Splash.imageset')
  await rm(splash, { recursive: true, force: true })
  await png(join(splash, 'splash-light.png'), markLight, 2732, { scale: 0.09, background: rgb(PAPER_LIGHT) })
  await png(join(splash, 'splash-dark.png'), markDark, 2732, { scale: 0.09, background: rgb(PAPER_DARK) })
  await json(join(splash, 'Contents.json'), {
    images: [
      { filename: 'splash-light.png', idiom: 'universal' },
      { appearances: [{ appearance: 'luminosity', value: 'dark' }], filename: 'splash-dark.png', idiom: 'universal' },
    ],
    info,
  })

  // The mark for the native privacy cover.
  const mark = join(ios, 'ShellMark.imageset')
  await rm(mark, { recursive: true, force: true })
  const images = []
  for (const s of [1, 2, 3]) {
    await png(join(mark, `mark-light@${s}x.png`), markLight, 72 * s)
    await png(join(mark, `mark-dark@${s}x.png`), markDark, 72 * s)
    images.push({ filename: `mark-light@${s}x.png`, idiom: 'universal', scale: `${s}x` })
    images.push({ appearances: [{ appearance: 'luminosity', value: 'dark' }], filename: `mark-dark@${s}x.png`, idiom: 'universal', scale: `${s}x` })
  }
  await json(join(mark, 'Contents.json'), { images, info })

  // Background behind the system bars until the page reports its own colour.
  const comps = (hex) => {
    const { r, g, b } = rgb(hex)
    return { 'color-space': 'srgb', components: { red: `${r}`, green: `${g}`, blue: `${b}`, alpha: '1.000' } }
  }
  await json(join(ios, 'ShellBackground.colorset', 'Contents.json'), {
    colors: [
      { color: comps(PAPER_LIGHT), idiom: 'universal' },
      { appearances: [{ appearance: 'luminosity', value: 'dark' }], color: comps(PAPER_DARK), idiom: 'universal' },
    ],
    info,
  })
}

// ---- Android --------------------------------------------------------------------------------

const res = join(root, 'android', 'app', 'src', 'main', 'res')
const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 }

async function androidAssets() {
  for (const [d, k] of Object.entries(densities)) {
    // Legacy launcher icons (pre-Android 8): the brand icon, rounded, 48dp.
    await png(join(res, `mipmap-${d}`, 'ic_launcher.png'), appIcon, Math.round(48 * k))
    await png(join(res, `mipmap-${d}`, 'ic_launcher_round.png'), appIcon.replace(/<rect([^>]*?)rx="[\d.]+"/, '<rect$1rx="512"'), Math.round(48 * k))
    // Adaptive icon layers: 108dp canvas, the mark inside the 66dp safe zone.
    await png(join(res, `mipmap-${d}`, 'ic_launcher_foreground.png'), markDark, Math.round(108 * k), { scale: 0.4 })
    await png(join(res, `mipmap-${d}`, 'ic_launcher_monochrome.png'), markWhite, Math.round(108 * k), { scale: 0.4 })
    // Android 12+ splash icon: 288dp canvas, mark well inside the 192dp circle.
    await png(join(res, `drawable-${d}`, 'splash_icon.png'), markLight, Math.round(288 * k), { scale: 0.36 })
    await png(join(res, `drawable-night-${d}`, 'splash_icon.png'), markDark, Math.round(288 * k), { scale: 0.36 })
    // Pre-Android 12 splash (@drawable/splash, used by @capacitor/splash-screen). The unqualified
    // copy is the fallback lint requires for every qualified one.
    for (const [orient, w, h] of [['', 320, 480], ['-port', 320, 480], ['-land', 480, 320]]) {
      for (const [night, mark, bg] of [['', markLight, PAPER_LIGHT], ['-night', markDark, PAPER_DARK]]) {
        const file = join(res, `drawable${orient}${night}-${d}`, 'splash.png')
        await ensureDir(file)
        const size = Math.round(96 * k)
        const layer = await raster(mark, size).resize(size, size).png().toBuffer()
        await sharp({ create: { width: Math.round(w * k), height: Math.round(h * k), channels: 4, background: rgb(bg) } })
          .composite([{ input: layer, gravity: 'center' }])
          .png({ compressionLevel: 9 })
          .toFile(file)
      }
    }
  }
  await rm(join(res, 'drawable', 'splash.png'), { force: true })
  await rm(join(res, 'drawable-v24', 'ic_launcher_foreground.xml'), { force: true })
  await rm(join(res, 'drawable', 'ic_launcher_background.xml'), { force: true })

  const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@mipmap/ic_launcher_monochrome" />
</adaptive-icon>
`
  await writeFile(join(res, 'mipmap-anydpi-v26', 'ic_launcher.xml'), adaptive)
  await writeFile(join(res, 'mipmap-anydpi-v26', 'ic_launcher_round.xml'), adaptive)

  const colors = (paper, launcher) => `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by scripts/generate-assets.mjs from vixi/brand/tokens.json. -->
<resources>
    <color name="ic_launcher_background">${launcher}</color>
    <color name="vixi_paper">${paper}</color>
</resources>
`
  await writeFile(join(res, 'values', 'ic_launcher_background.xml'), colors(PAPER_LIGHT, INK))
  await mkdir(join(res, 'values-night'), { recursive: true })
  await writeFile(join(res, 'values-night', 'ic_launcher_background.xml'), colors(PAPER_DARK, INK))
}

await iosAssets()
await androidAssets()
console.log('Generated iOS and Android icons and splash screens from vixi/brand.')
