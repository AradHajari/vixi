# Edits to upstream files

Everything Vixi lives under `vixi/`. This ledger lists every upstream file the fork changes, and why. When merging upstream, check each entry still applies. Keep entries one line each.

## Code and config

| File | Change | Why |
|---|---|---|
| `apps/desktop/vite.config.ts` | Adds `vixiBrand()` to `plugins` (1 import, 1 entry) | Renderer and webapp brand layer: copy, theme, CSS, title (`vixi/desktop/vite-plugin.mjs`) |
| `apps/desktop/scripts/bundle-electron-main.mjs` | Adds the `vixiBrandEsbuild` plugin to the main/preload bundles | Same copy rules for Electron main-process strings (dialogs, menus, notifications) |
| `scripts/build/freshness.mjs` | Adds `vixi/desktop` and `vixi/brand` to the desktop and webapp build inputs | The webapp compiles from a mirrored input set; without these it misses the brand layer, and receipts ignore brand changes |
| `apps/desktop/product-identity.cjs` | Variant names, app id prefix (`dev.tavix`) and MSIX org (`VixiAI`), inline (the file ships in the app; checked by `vixi/desktop/identity.test.mjs`) | Packaging identity |
| `apps/desktop/electron-builder.config.cjs` | Release repo, DMG title, publisher display name, deb maintainer, copyright, packaged description and author from an inline `vixiIdentity` block (tests copy `apps/desktop` alone) | Same |
| `scripts/msix-shared.mjs` | `OUT_OF_STORE_PUBLISHER` = `VIXI_MSIX_PUBLISHER` or `CN=Vixi AI`, inline (tests copy `scripts/` alone) | Must equal the Windows signing certificate subject |
| `scripts/generate_icons.py` | `cmd_write` ends by calling `vixi/brand/tools/build_icons.py` `write_icons(out)` | Every build path (bundle staging `--out`, commit/canary builds, developer runs) regenerates icons from upstream art; this puts Vixi art back over the desktop and web targets |
| `apps/desktop/electron/main.ts` | Dev-only AppUserModelID fallback `dev.tavix.vixi` | Windows notifications in unpackaged dev runs |
| `apps/desktop/electron/main.ts` | Deep-link scheme constants: `vixi` (`vixi-dev` in dev), no longer `hermes` | The app owns `vixi://` (vixi/CONTRACT.md) and must not take `hermes://` from a real Hermes install |
| `apps/desktop/electron-builder.config.cjs` | `protocols[0].schemes` = `['vixi']` | Same scheme in packaged apps: macOS Info.plist, Windows registry and MSIX protocol extension, Linux `x-scheme-handler` |
| `apps/desktop/scripts/before-build.mjs` | Copilot key MSIX fragment activates `vixi://copilot-key/…` | The app no longer listens on `hermes://` |
| `apps/desktop/electron/main-window-lifecycle.ts` | `--close-preview` dispatches `vixi://close-preview` | Same: a `hermes://` URL would be dropped by the scheme check |
| `apps/desktop/electron/product-identity.test.ts`, `main-window-lifecycle.test.ts` | Expect `vixi` / `vixi://` | Follow the two edits above |
| `apps/desktop/src/lib/hermes-open-target.ts` | Accepts `vixi://` targets (one condition); `hermes://` stays accepted | In-app links and notification targets use the Vixi scheme; plugins written for upstream keep working |
| `apps/desktop/src/app/contrib/hooks/use-desktop-integrations.ts` | 2 imports and a `vixi://open?url=` branch in the deep-link listener | Contract route; the logic is in the added files below |

Added files (no upstream counterpart, so they never conflict): `apps/desktop/src/lib/vixi-open-link.ts` (which agent URLs `vixi://open` may open), `apps/desktop/src/store/vixi-open-link.ts` (switch connection and show the page, or toast a refusal), and their tests.

## Replaced assets

Same file names, Vixi art. Regenerate with `scripts/run-in-hermes-env python vixi/brand/tools/build_icons.py`. On a merge conflict, keep ours and regenerate.

- `apps/desktop/assets/icon.{png,icns,ico}`, `icon-dark.{png,icns,ico}`, `icon-mac.png`
- `apps/desktop/assets/appx/*.png` (all MSIX tiles)
- `apps/desktop/assets/icon.icon/Assets/{art-light,art-dark,mono}.png` and the fill colour in `icon.icon/icon.json`
- `apps/desktop/packaging/dmg-volume.icns`, `apps/desktop/packaging/nous-dmg-2b.tiff` (DMG background)
- `apps/desktop/public/{apple-touch-icon,hermes,nous-girl,nous-girl-dark}.png` (in-app brand badge, web icons)
- `web/public/favicon.ico` (legacy web dashboard)

## Known upstream identifiers kept on purpose

These are internal names, not user-facing copy: `HERMES_*` env vars, the `~/.hermes` home, `window.hermesDesktop`, `@hermes/*` packages, the `hermes` CLI, `localStorage` keys, and the `X-Hermes-Session-Token` header. Renaming any of them would break every upstream merge and users' existing data, and users never see them.
