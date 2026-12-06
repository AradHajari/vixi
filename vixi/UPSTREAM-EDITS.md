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
| `scripts/bundles/appimage_checks.py`, `nix/tests/desktop-backend.py` | The gateway-ready log check accepts `Vixi` as well as `Hermes` | The brand layer renames the product in log lines too (people read logs); these are the only checks that parse one |
| `scripts/generate_icons.py` | `cmd_write` ends by calling `vixi/brand/tools/build_icons.py` `write_icons(out)` | Every build path (bundle staging `--out`, commit/canary builds, developer runs) regenerates icons from upstream art; this puts Vixi art back over the desktop and web targets |
| `apps/desktop/electron/main.ts` | Dev-only AppUserModelID fallback `dev.tavix.vixi` | Windows notifications in unpackaged dev runs |
| `apps/desktop/electron/main.ts` | Deep-link scheme constants: `vixi` (`vixi-dev` in dev), no longer `hermes` | The app owns `vixi://` (vixi/CONTRACT.md) and must not take `hermes://` from a real Hermes install |
| `apps/desktop/electron-builder.config.cjs` | `protocols[0].schemes` = `['vixi']` | Same scheme in packaged apps: macOS Info.plist, Windows registry and MSIX protocol extension, Linux `x-scheme-handler` |
| `apps/desktop/scripts/before-build.mjs` | Copilot key MSIX fragment activates `vixi://copilot-key/…` | The app no longer listens on `hermes://` |
| `apps/desktop/electron/main-window-lifecycle.ts` | `--close-preview` dispatches `vixi://close-preview` | Same: a `hermes://` URL would be dropped by the scheme check |
| `apps/desktop/electron/product-identity.test.ts`, `main-window-lifecycle.test.ts` | Expect `vixi` / `vixi://` | Follow the two edits above |
| `apps/desktop/src/lib/hermes-open-target.ts` | Accepts `vixi://` targets (one condition); `hermes://` stays accepted | In-app links and notification targets use the Vixi scheme; plugins written for upstream keep working |
| `apps/desktop/src/app/contrib/hooks/use-desktop-integrations.ts` | 2 imports and a `vixi://open?url=` branch in the deep-link listener | Contract route; the logic is in the added files below |
| `apps/desktop/tsconfig.json`, `apps/desktop/vite.config.ts` | `@vixi/services` path alias to `vixi/desktop/services.ts` | One hosts/switches module shared by the renderer, the brand transform and its tests |
| `providers/__init__.py` | `_bundled_plugin_dirs()` also scans `vixi/plugins/model_providers/` | Discovers the `vixi` model provider without moving it into the upstream plugin tree |
| `hermes_cli/web_server.py` | Mounts the `vixi` provider's `web_router()` (`/api/vixi/*`) after the OAuth routes | Account and Vixi Cloud data for the desktop; the OIDC grant stays in the backend |
| `hermes_cli/models_catalog_static.py` | `picker_after: "^"` puts a plugin row first | Vixi leads the model/provider pickers; Nous Portal stays an ordinary row |
| `hermes_cli/config_defaults.py` | `nous.guest` defaults to `false`; `telemetry.shared_metrics.endpoint` defaults to `""` | No Nous free tier; no default telemetry ingest |
| `hermes_cli/observability/shared_metrics_send_config.py` | `DEFAULT_ENDPOINT = ""`; nothing is sent without a configured endpoint | Same: telemetry never goes to Nous |
| `apps/shared/src/hermes-cloud.ts` | Adds `.agents.tavix.dev` to the cloud host suffixes | Vixi Cloud agents are cloud connections |
| `apps/desktop/src/app/settings/index.tsx` | The `billing` slot renders `VixiAccountSettings`; billing/subscription reads removed, `canViewPlans = false` | Settings → Vixi Account; upstream's billing code stays in tree, unrouted |
| `apps/desktop/src/app/settings/usage/index.tsx` | Billing link is `VIXI_LINKS.billing`, no Nous billing read | Plans live on app.tavix.dev |
| `apps/desktop/src/app/settings/gateway-settings.tsx` | Cloud mode renders `VixiCloudPanel`; the Nous Cloud panel and its status read sit behind `VIXI_SWITCHES.nousCloud` | Vixi Cloud replaces Nous Cloud (desktop and webapp) |
| `apps/desktop/src/lib/hermes-cloud-agents.ts` | `transferAvailable()` requires `VIXI_SWITCHES.nousCloud` | Hides Backup → Cloud (a Nous Cloud transfer) |
| `apps/desktop/src/components/onboarding/index.tsx` | `FEATURED_ID` is `vixi`; `NOUS_FALLBACK` replaced by a Vixi fallback | Onboarding features the Vixi account |
| `apps/desktop/src/components/onboarding/providers.tsx` | `PROVIDER_ORDER` leads with `vixi`, `nous` last; rows use `ProviderLogo` | Never feature Nous; only Vixi shows Vixi art |
| `apps/desktop/src/lib/model-status-label.ts` | `vixi: 'Vixi'` display name | Provider rows and the model pill |
| `apps/desktop/src/app/settings/constants.ts` | `VIXI_` provider group first; `NOUS_` moved to priority 20 with a neutral description | Demote Nous to an ordinary provider |
| `apps/desktop/src/i18n/{en,de,es,fr,ja,ru,zh}_onboarding.ts`, `ar_boot.ts`, `zh-hant_boot.ts`; `redesign/ru.ts` | `featuredPitch` reworded to the Vixi pitch; the redesign ru overlay drops its own pitch so the base one shows | The featured row's pitch, in every locale that has its own |
| `apps/desktop/src/app/shell/terms-butterbar.tsx` | Shown only with `VIXI_SWITCHES.nousFreeTier` | Nous terms notice belongs to the Nous free tier |
| `apps/desktop/src/app/capabilities/connectors/{derive.ts,data/queries.ts,hosted-notice.tsx}` | Hosted phase `unavailable`, hosted reads disabled, notice hidden unless `VIXI_SWITCHES.nousConnectors` | Nous hosted connectors off; MCP and local connectors untouched |
| `apps/desktop/src/app/settings/toolset-config-panel.tsx` | Drops `requires_nous_auth` / `managed_nous_feature` backends unless `VIXI_SWITCHES.nousBilling` | No Tool Gateway "Nous subscription" rows or copy |
| `apps/desktop/src/components/error-boundary.tsx`, `components/assistant-ui/thread/assistant-message.tsx`, `app/update-error-report.tsx` | "Send diagnostics" behind `VIXI_SWITCHES.nousDiagnosticsUpload` | The upload goes to Nous; open logs / copy stay |
| `apps/desktop/src/store/shared-metrics.ts`, `app/settings/config-settings.tsx` | Offer pending and the Settings switch require `VIXI_SWITCHES.nousTelemetry` | No usage-stats consent strip, card, dialog or switch |
| `apps/desktop/src/components/boot-failure-overlay.tsx` | Cloud-down "check status" opens `VIXI_LINKS.status` | Vixi status page |
| `apps/desktop/src/app/pet-generate/components/generate-unavailable.tsx` | Drops the Nous Portal key link | Nous Portal is named only as a provider row |

Added files (no upstream counterpart, so they never conflict): `apps/desktop/src/lib/vixi-open-link.ts` (which agent URLs `vixi://open` may open), `apps/desktop/src/store/vixi-open-link.ts` (switch connection and show the page, or toast a refusal), and their tests.

## New files inside upstream trees

Fresh Vixi code that has to sit where upstream tooling (Tailwind, oxlint, vitest, pytest) reaches it. No upstream file conflicts with them.

- `apps/desktop/src/vixi/` — Vixi Account page, Vixi Cloud panel, provider logo, `/api/vixi` client, copy, tests, `testing.ts`
- `tests/vixi/` — pytest for the `vixi` provider against a fake issuer and API

## Upstream tests changed

Only tests asserting replaced Nous behaviour.

- `tests/conftest.py` — autouse `_upstream_nous_guest_default`: upstream tests run with `nous.guest: true` (their default); `tests/vixi/` keeps Vixi's
- `tests/hermes_cli/test_shared_metrics_send_config.py` — no default endpoint; consent without an endpoint sends nothing
- `tests/hermes_cli/serve_handler_ledger.json` — regenerated for the `/api/vixi/*` routes
- `apps/desktop/src/components/onboarding/index.test.tsx` — Vixi featured, Nous Portal behind "Other providers"
- `apps/desktop/src/app/agent-settings/viewed-agent-owner.test.tsx`, `app/capabilities/connectors/{data/queries-rules,hosted-notice}.test.tsx`, `app/discovery/usage-stats-offer.test.tsx`, `app/settings/{gateway-settings,toolset-config-panel}.test.tsx`, `app/updates-overlay.report.test.tsx`, `components/assistant-ui/connector-directory-card.test.tsx`, `components/shared-metrics/{consent-dialog,consent-strip}.test.tsx` — one `vi.mock('@vixi/services', …nousServicesOn(await real()))` line so they keep covering upstream's switched-off Nous surface

## Replaced assets

Same file names, Vixi art. Regenerate with `scripts/run-in-hermes-env python vixi/brand/tools/build_icons.py`. On a merge conflict, keep ours and regenerate.

- `apps/desktop/assets/icon.{png,icns,ico}`, `icon-dark.{png,icns,ico}`, `icon-mac.png`
- `apps/desktop/assets/appx/*.png` (all MSIX tiles)
- `apps/desktop/assets/icon.icon/Assets/{art-light,art-dark,mono}.png` and the fill colour in `icon.icon/icon.json`
- `apps/desktop/packaging/dmg-volume.icns`, `apps/desktop/packaging/nous-dmg-2b.tiff` (DMG background)
- `apps/desktop/public/{apple-touch-icon,hermes,nous-girl,nous-girl-dark}.png` (in-app brand badge, web icons)
- `web/public/favicon.ico` (legacy web dashboard)

## Known upstream identifiers kept on purpose

Nous Portal stays an ordinary third-party provider (provider id `nous`, display name "Nous Portal" under Other providers) and the plugin catalog origin is unchanged. These are internal names, not user-facing copy: `HERMES_*` env vars, the `~/.hermes` home, `window.hermesDesktop`, `@hermes/*` packages, the `hermes` CLI, `localStorage` keys, and the `X-Hermes-Session-Token` header. Renaming any of them would break every upstream merge and users' existing data, and users never see them.
