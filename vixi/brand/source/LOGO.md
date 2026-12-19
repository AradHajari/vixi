# Vixi AI logo

![Vixi AI logo sheet](logo-sheet.png)

The logo is a heavy, wide, flat geometric wordmark, **VIXI**, whose X is the **Vixi AI symbol**: four rounded black squares around a red eight-point star. **The symbol alone, with no text, is the brand icon** (see Symbol below). It follows Arad's reference sheet (the FELI + X lockup): V and I are drawn in the same construction as its F, E, L and I, and the symbol is the reference symbol (31.png / 35.png), redrawn as clean vectors with the squares in black. The letter shapes come from the ChatGPT master (squared A), traced and then tidied onto the reference grid. Everything is vector geometry (no font), generated from one script, so the files are the source of truth.

| File | Use |
|---|---|
| `apps/website/public/brand/tavix-wordmark-color.svg` | **Primary.** Black letters and squares, red star. Light backgrounds |
| `tavix-wordmark-color-dark.svg` | White letters and squares, red star. Dark backgrounds |
| `tavix-wordmark-ink.svg` / `-white.svg` / `-red.svg` | One color: black, white, red. Only where color printing or color isn't possible |
| `tavix-wordmark.svg` | One color, `fill="currentColor"` (CSS masks, inline use) |
| `tavix-mark-color.svg`, `-color-dark`, `-ink`, `-white`, `-red`, `tavix-mark.svg` | The symbol alone, same versions |
| `tavix-app-icon.svg` (= `public/icon.svg`) | White squares and red star on a black rounded square (1024, rx 230) |
| `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `favicon.ico` (16/32/48) | Web/PWA icons |
| `tavix-favicon-16.svg` | The simplified 16 px favicon: the red star alone on black |
| `press/social/tavix-avatar-1024.png` / `-light.png` | Profile pictures: the symbol on black / on white, sized for a circular crop |
| `components/brand/logo.tsx` | `TavixLogo` (wordmark, `size` = height px) and `TavixMark` (symbol); `tone="color"` (default) or `"mono"` |

## Construction
Units are the reference sheet's pixels (the 2000 px FELIX lockup), so every measure can be checked against it.

- **Grid:** cap height **408** (letters on y 4–412). Wordmark viewBox `0 0 2184 416`; symbol `0 0 416 416`. Straight edges on integer coordinates; the only non-integer points are where diagonals meet.
- **Stems and bars: 104.** Counters between bars: **48** (bars at y 4–108, 156–260, 308–412, exactly as F and E).
- **Corners:** sharp everywhere except the outer top corners of the word's caps: the T's top-left and the A's two top corners, radius **34** (the reference F's corner radius).
- **T:** 448 wide, bar 104, centred stem 104.
- **A (squared):** 456 wide, two 104 stems, a 104 top bar and the F/E middle bar (y 156–260), so the counter is a 248 × 48 slot and the legs are open below. Chosen over a diagonal A (option B on the review sheet) because it keeps the rectilinear F/E/L vocabulary and the bar rhythm of the reference.
- **V:** 504 wide, parallel diagonals cut 116 on the horizontal (107 perpendicular, optically equal to the 104 stems), a flat 160 foot, sharp corners. The diagonals echo the star.
- **I:** 104 × 408.
- **Spacing:** **64** between letters and between I and the symbol, as in the reference.
- **Symbol:** 416 × 416, centred on the caps (it overshoots them by 4 above and below, as in the reference). Four squares 124 × 124, corner radius 30. The star: arms 126 wide (edges at 145 and 271), tips 21 in from the edge, a constant **21** gap to the squares (its four concave inner corners are arcs of radius 51, concentric with the squares' corners), the long points meet at the centre, and the four V's between them end in round notches of radius 11. Checked against the reference symbol (31.png): within half a unit (IoU 0.98 squares, 0.96 star at 861 px).
- **App icon:** the symbol at 40% of the tile, centred, white squares and red star on black (the reference app icon's layout, recolored). The apple-touch and maskable icons are full-bleed (maskable: inside the safe zone). The 32/48 px favicons enlarge the symbol to 60%; at **16 px** the squares and gaps blur, so the favicon is the red star alone on black.

## Symbol (the brand icon)
The X symbol on its own, with no text, is the Vixi AI icon. Use it wherever the brand appears without the wordmark: the favicon, app icons, the PWA manifest, the apple-touch icon, social profile pictures, and small spots in the product (the web-app sidebar). The full VIXI wordmark stays in the site header, footer, auth pages, OG images and anywhere there's room for it.
- Versions: `tavix-mark-color.svg` (black squares, red star), `-color-dark` (white squares, red star), one-color `-ink` (black), `-white`, `-red`, and `tavix-mark.svg` (currentColor).
- Clear space: half its height on every side. Minimum 16 px; at 16 px and below use the star-on-black favicon.
- In code: `TavixMark` (`size` = height px, `tone="color"` default).

## Color
| | Hex | Use |
|---|---|---|
| Black (ink) | **#0B0B10** | letters and squares (the site ink) |
| Red | **#EF4036** | the star (sampled from the reference: 239, 64, 54) |

- Arad, 2026-10-17: the logo is **black + red**. The reference sheet's navy (#161742) is not used.
- On light: black + red (`-color`). On dark: white + red (`-color-dark`). These two are the logo; the star is always red in them.
- One color (black, white, red) only where color isn't available. Never other colors, gradients or the prism spectrum.
- In the site, `TavixLogo` / `TavixMark` use `--logo-ink` (#0B0B10; white under `[data-theme="dark"]`) and `--logo-star` (red), from `app/globals.css`. The header, footer, auth pages and the web app use the color version, which turns white + red in dark theme and over dark bands.
- OG images use `tavix-wordmark-color.svg`.

## Clear space and sizes
- Clear space: half the cap height (204 units) on every side, for both the wordmark and the symbol.
- Minimum: wordmark **14 px** tall (73 px wide); symbol **16 px**. Below that, use the symbol (or the 16 px star favicon).
- Header: 20 px tall on desktop (105 px wide), 18 px on mobile; footer 18 px.

## Don'ts
- Don't retype "Vixi AI" in a font in place of the wordmark, or set the symbol next to typed letters.
- Don't stretch, rotate, outline, shadow or add effects.
- Don't recolor the star, tint the black, or use gradients.
- Don't put Vixi's face (or anything) inside the symbol.
- Don't place it on low-contrast or busy backgrounds.
- Don't separate the X from the V, I and I or change the spacing.

## Platform icons
Every app icon is the symbol (white squares, red star) on the ink ground at 40% of the tile, never Vixi. Generated by `docs/brand/tools/build_app_icons.py`, which checks every file's size and alpha.

| Platform | Files | Notes |
|---|---|---|
| Web | `public/favicon.ico` (16 star / 32 / 48), `public/icon.svg` (tab icon: bare symbol, squares white in dark mode), `apple-touch-icon.png`, `icon-192/512.png`, `icon-maskable-512.png`, `app/manifest.ts` | Linked from `lib/root-document.tsx` with a `?v=` cache key: bump it when an icon changes |
| iOS (Expo) | `apps/mobile/assets/icon.png` | 1024, RGB, no alpha, square corners (iOS masks) |
| Android (Expo) | `android-icon-foreground.png` (transparent), `-background.png` (ink), `-monochrome.png` (themed icons), `notification-icon.png` (96, white silhouette) | Foreground keeps the symbol at 40% of the 72 dp visible area, well inside the 66 dp safe circle |
| Splash | `splash-icon.png` (color symbol, white ground), `splash-icon-dark.png` (white + red, ink ground) | `expo-splash-screen` plugin in `apps/mobile/app.config.ts` (white / `#0B0B10` backgrounds) |
| Stores (mobile) | `apps/mobile/store/app-store-icon-1024.png`, `play-icon-512.png`, `play-feature-graphic-1024x500.png` | Screenshots: `public/brand/press/app-store/` |
| macOS | `apps/macos/AppIcon.icns` (16–1024 @1x/@2x), `Resources/Icons/AppIcon-1024.png`, `Resources/Icons/MenuBarIconTemplate.png` / `@2x` | macOS doesn't mask: 824/1024 rounded tile with a soft shadow. 16 px = star alone. Menu bar = black template image, 18 pt |
| Chrome extension | `apps/browser-extension/icons/icon-16/32/48/128.png`, `store/store-icon-128.png`, `store/promo-small-440x280.png`, `store/promo-marquee-1400x560.png` | 16 = star alone; 128 = 96 px tile + 16 px transparent margin (Web Store guideline) |
| Press / social | `public/brand/press/logo/*.png`, `press/social/meet-vixi-*.png`, `x-header-1500x500.png`, `linkedin-banner-1584x396.png` | |

## Rebuilding
`python3 docs/brand/tools/build_logo.py` (needs `rsvg-convert` and Pillow) writes every SVG in `public/brand`, `public/icon.svg`, the PNG icons, `favicon.ico` and `components/brand/logo-paths.ts` (the same paths for the React logo and the OG images). The letters are in `docs/brand/tools/letters.py`. Then `python3 docs/brand/tools/build_app_icons.py` (also needs `iconutil`, macOS) writes the mobile, macOS, browser-extension, store and social files above. After a change, run `node scripts/build-press-kit.mjs` in `apps/website`.
