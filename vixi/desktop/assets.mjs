// Every image the desktop app and webapp ship from upstream's tree, and what Vixi does with it.
//
// Upstream's art (mythic cyanotype photographs, its winged mark, its navy-and-blue palette, its pixel
// mascot) must not reach the screen. Each image file under apps/desktop/src and apps/desktop/public is
// listed in exactly one table below; assets.test.mjs fails on a file that is in none (a new upstream
// image after a merge) and checks every entry. Paths are relative to apps/desktop.
//
//   OVERRIDES        swapped at build time for Vixi art (vixi/desktop/art/, drawn by
//                    vixi/brand/tools/desktop_art.mjs): imports and CSS url()s resolve to the Vixi file
//                    (vite-plugin.mjs), so upstream's source and CSS stay untouched.
//   PUBLIC_OVERRIDES public/ files the app loads by URL at run time: the build writes the Vixi file
//                    under the same name, and the dev server answers that URL with it.
//   DROPPED          public/ files nothing in the app loads: removed from the build output.
//   REPLACED         upstream paths whose bytes are already Vixi art (vixi/brand/tools/build_icons.py,
//                    listed in vixi/UPSTREAM-EDITS.md "Replaced assets"), with the git blob id of
//                    upstream's own file: a merge that takes upstream's bytes back fails the test.
//   NEUTRAL          not brand art (film grain, UI glyphs, a third-party sprite), each with its reason.

/** Upstream file → Vixi file (relative to vixi/desktop). */
export const OVERRIDES = new Map([
  ['src/assets/account-portrait.avif', 'art/account-portrait.webp'],
  ['src/assets/agent-avatars-sheet.avif', 'art/agent-avatars-sheet.webp'],
  ...['angel', 'ascend', 'cathedral', 'forest', 'karborn', 'lattice', 'sword', 'throne', 'wing', 'wing-ghost'].flatMap(name => [
    [`src/assets/artwork-${name}.avif`, `art/artwork-${name}.webp`],
    [`src/assets/artwork-${name}-thumb.avif`, `art/artwork-${name}-thumb.webp`]
  ]),
  ['src/assets/catalog-wing-retro.svg', 'art/catalog-wing-retro.svg'],
  ['src/assets/wing-engraved.png', 'art/wing-engraved.webp'],
  ...['cloud', 'local', 'remote', 'ssh'].map(kind => [`src/assets/gateway-mode-${kind}.avif`, `art/gateway-mode-${kind}.webp`]),
  ...['stream', 'tide', 'veil'].flatMap(kind => ['dark', 'light'].map(mode =>
    [`src/assets/page-hero-${kind}-${mode}.avif`, `art/page-hero-${kind}-${mode}.webp`])),
  ['src/assets/settings-agent-lattice.avif', 'art/settings-agent-lattice.webp'],
  ['src/assets/sidebar-agent-crt.avif', 'art/sidebar-agent-crt.webp'],
  ...['automation', 'connect', 'memory', 'sandbox'].map(tier => [`src/assets/tiers/feature-${tier}.webp`, `art/feature-${tier}.webp`])
])

/** public/ path → Vixi file, served under the upstream URL. */
export const PUBLIC_OVERRIDES = new Map([
  // The optional window backdrop (Settings → Appearance), an upstream engraving.
  ['public/ds-assets/filler-bg0.jpg', 'art/filler-bg0.jpg']
])

/** public/ files served under a Vixi name: the bytes are already Vixi art (REPLACED below), only the upstream
 *  file name still says Nous. Source references are rewritten, the build writes the new name and drops the
 *  old one, and dev answers the new URL. */
export const PUBLIC_RENAMES = new Map([
  ['public/nous-girl.png', 'public/vixi-mark.png'],
  ['public/nous-girl-dark.png', 'public/vixi-mark-dark.png']
])

/** Output files no Vixi build may ship (checked after every build by vite-plugin.mjs). */
export const FORBIDDEN_OUTPUT = /(?:^|\/)[^/]*nous[^/]*$/i

/** public/ files or folders left out of the build: upstream's pixel Hermes sprite, loaded by nothing. */
export const DROPPED = ['public/hermes-frames', 'public/hermes-sprite.png']

/** Upstream path → git blob id of upstream's own bytes (verified at merge-base 364f658202), now Vixi art in place. */
export const REPLACED = new Map([
  ['public/apple-touch-icon.png', '16437b7940a7a2875d86f2789aa038004f86601a'],
  ['public/hermes.png', '83a8969d6cfb6201782037309cc4fbcfcac65f0b'],
  ['public/nous-girl.png', 'eb6cc7c0c797a91260a2347b9669affdac963ef9'],
  ['public/nous-girl-dark.png', '029d128c185abb0c113aea7646f37b4851804edd']
])

/** Not brand art, kept as upstream ships it. */
export const NEUTRAL = new Map([
  ['src/assets/portal-noise-dark.png', 'film grain behind the panels'],
  ['src/assets/portal-noise-dark.svg', 'film grain behind the panels'],
  ['src/assets/portal-noise-light.png', 'film grain behind the panels'],
  ['src/assets/portal-noise-light.svg', 'film grain behind the panels'],
  ['src/assets/portal-noise-light-stage.png', 'film grain behind the panels'],
  ['src/assets/portal-noise-light-stage.svg', 'film grain behind the panels'],
  ['src/assets/portal-status-bar-toggle.svg', 'status bar toggle glyph'],
  ['src/assets/figma-agent-robot.svg', 'agents glyph (a plain robot icon)'],
  ['src/assets/figma-rail-robot.svg', 'agents rail glyph (a plain robot icon)'],
  ['src/components/pet/pet-egg-sheet.png', 'third-party pixel egg for the desktop pet, recoloured at run time']
])

/** Image files the tables must cover. */
export const IMAGE_FILE = /\.(png|jpe?g|webp|avif|gif|svg|ico|bmp)$/i
/** Roots the app ships images from (relative to apps/desktop). */
export const IMAGE_ROOTS = ['src', 'public']
