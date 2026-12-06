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
| `apps/desktop/electron/local-runtime-version.ts` | `parseLocalRuntimeVersion` accepts `Vixi v…` as well as `Hermes Agent v…` | `hermes --version` now prints `Vixi v…`; older or remote runtimes still print the old line |
| `apps/desktop/electron/main.ts` | Deep-link scheme constants: `vixi` (`vixi-dev` in dev), no longer `hermes` | The app owns `vixi://` (vixi/CONTRACT.md) and must not take `hermes://` from a real Hermes install |
| `apps/desktop/electron-builder.config.cjs` | `protocols[0].schemes` = `['vixi']` | Same scheme in packaged apps: macOS Info.plist, Windows registry and MSIX protocol extension, Linux `x-scheme-handler` |
| `apps/desktop/scripts/before-build.mjs` | Copilot key MSIX fragment activates `vixi://copilot-key/…` | The app no longer listens on `hermes://` |
| `apps/desktop/electron/main-window-lifecycle.ts` | `--close-preview` dispatches `vixi://close-preview` | Same: a `hermes://` URL would be dropped by the scheme check |
| `apps/desktop/electron/product-identity.test.ts`, `main-window-lifecycle.test.ts` | Expect `vixi` / `vixi://` | Follow the two edits above |
| `apps/desktop/src/lib/hermes-open-target.ts` | Accepts `vixi://` targets (one condition); `hermes://` stays accepted | In-app links and notification targets use the Vixi scheme; plugins written for upstream keep working |
| `apps/desktop/src/app/contrib/hooks/use-desktop-integrations.ts` | 2 imports and a `vixi://open?url=` branch in the deep-link listener | Contract route; the logic is in the added files below |

Added files (no upstream counterpart, so they never conflict): `apps/desktop/src/lib/vixi-open-link.ts` (which agent URLs `vixi://open` may open), `apps/desktop/src/store/vixi-open-link.ts` (switch connection and show the page, or toast a refusal), and their tests.

### Python backend brand layer (`vixi/backend/`, rules shared with the renderer in `vixi/brand/copy-rules.json`)

Each upstream module opts in from one marked line (`# Vixi brand layer`) plus an import. Rebranding happens at runtime, so dev runs, the desktop payload and the Docker image all behave the same.

| File | Change | Why |
|---|---|---|
| `pyproject.toml` | `vixi.backend`, `vixi.brand` in `packages.find`; `copy-rules.json` as package data | Wheels ship the layer; `scripts/check_packaged_imports.py` requires it |
| `agent/i18n.py` | `_load_bundled` returns `rebrand_catalog(...)` | Every bundled locale catalog (gateway replies, CLI, tips, TUI catalogs), all languages |
| `agent/prompt_builder.py` | Module end: `DEFAULT_AGENT_IDENTITY = vixi_identity(...)`; `rebrand_names` on help guidance, steer note, platform hints, `hud_surface_note`, `build_environment_hints` | "You are Vixi, built by Vixi AI", spec kept verbatim; docs at tavix.dev |
| `agent/system_prompt.py` | Module end: `rebrand_names` on `_active_profile_line` | "Active Vixi profile" |
| `hermes_cli/default_soul.py` | `DEFAULT_SOUL_MD, _LEGACY_TEMPLATE_SOULS = brand_default_soul(...)` | Vixi seed; an untouched Hermes seed upgrades in place, edited files never |
| `hermes_cli/banner.py` | Maker label `Vixi AI`; module end: `HERMES_AGENT_LOGO = VIXI_LOGO`, `rebrand_names` on `format_banner_version_label` | Banner wordmark, title, `--version` |
| `hermes_cli/skin_engine.py` | `brand_skins(_BUILTIN_SKINS)` after the table | Agent name, welcome, response label of the built-in skins |
| `hermes_cli/_parser.py` | `HermesArgumentParser.format_help` rebrands (vixi imported inside the method) | Every `--help` page (subparsers inherit the class). Not a top-level import: `hermes_bootstrap` loads this module before application code |
| `hermes_cli/subcommands/dashboard.py` | Lean `serve` parser is a `HermesArgumentParser` | `hermes serve --help` is branded on the lean path too |
| `hermes_cli/cli_output.py`, `hermes_cli/setup.py` | Module end: `rebrand_call_args` on the print/prompt helpers; `_DOCS_BASE` = tavix.dev | Setup and wizard output (box rows keep their width) |
| `hermes_cli/web_server_messaging.py` | Module end: `rebrand_names` on `_PLATFORM_OVERRIDES` | Core channel cards |
| `gateway/platform_registry.py` | `register()` rebrands `dashboard_description`, `docs_url`, `platform_hint(_tool_notes)` | Every platform plugin's card and prompt hint |
| `gateway/relay/command_manifest.py` | Module end: `rebrand_call_args` on `_cmd` | Relay slash-command descriptions |
| `tools/registry.py` | `register()` rebrands core (non-plugin, non-MCP) schema descriptions in place | Tool descriptions; third-party text untouched |
| `tools/schemas.py` | `_DYNAMIC_SCHEMA_REWRITERS` wrapped | Rewritten core tool descriptions (`execute_code`, …) |
| `cron/blueprint_catalog.py` | `blueprint_deeplink` uses `DESKTOP_SCHEME` (`vixi://`) | The desktop registers only `vixi://` |
| `SOUL.md`, `docker/SOUL.md` | Lead sentence "You are Vixi, built by Vixi AI." | Repo and container SOUL seeds |
| `tests/fixtures/prompt_surface/**` | Re-rendered (`scripts/ci/prompt_surface.py render`) | Snapshot of the branded stock prompt and tools |
| Upstream tests asserting product copy | `Hermes` → `Vixi` in the asserted string (tests/agent: `test_prompt_builder`, `test_system_prompt`, `test_profile_home_override_precedence`; tests/gateway: `test_gateway_shutdown`, `test_grid_sweep_gateway_diagnostics`, `test_irc_adapter`, `test_planned_restart_notice_multiplex`, `test_platform_adapter_i18n`, `test_restart_notice_replay`, `test_restart_notification`, `test_telegram_topic_mode`, `test_tui_session_reads`, `test_update_command`; tests/hermes_cli: `test_chat_launch`, `test_cli_modern_layout`, `test_cli_owner_restart_wait`, `test_dashboard_serve_deprecation_notice`, `test_gateway_chat_unknown`, `test_messaging_catalog_plugin_metadata`, `test_setup`, `test_skin_engine`, `test_startup_fast_guards`, `test_stream_partial_line_flush` (payload letter: "Vixi" holds an x), `test_tools_config_post_setup`, `test_update_channel_root_scope`; tests/cron: `test_blueprint_catalog`) | The copy they pin is now branded |
| `tests/hermes_cli/test_update_finish.py`, `test_update_missing_configured_deps.py` | Their hand-built source trees include `vixi/` | Those fixtures copy a fixed package list; a real checkout always has `vixi/` |

Literal one-word edits (Hermes → Vixi) in copy no chokepoint reaches, each a chat reply, channel error, or name shown in a third-party app: `gateway/session_ingress.py` (5 replies), `gateway/session_settlement_recovery.py` (4), `gateway/session_api_turn.py`, `gateway/session_handoff.py`, `gateway/session_tui_reads.py` + `tui_gateway/methods_session.py` (status title), `gateway/platforms/base_exec_approval.py` (approval header), `gateway/platforms/whatsapp_common.py` + `scripts/whatsapp-bridge/bridge.js` (reply prefix, kept equal; linked-device name), `gateway/relay/adapter.py` (task card title), `plugins/platforms/discord/adapter.py` (intents guidance), `plugins/platforms/email/adapter.py` (default subject), `plugins/platforms/telegram/adapter.py`, `plugins/platforms/whatsapp/adapter.py` (2 errors), `plugins/platforms/matrix/adapter.py` (device name), `plugins/platforms/irc/adapter.py` (realname), `plugins/platforms/slack/adapter.py` + `hermes_cli/slack_cli.py` (manifest name/description).

Parsers that match text the layer now renames, widened to accept both: `gateway/relay/__init__.py` (stock skin name not forwarded as display name), `plugins/platforms/discord/adapter.py` (`(Hermes|Vixi) update` notice), `hermes_cli/kanban_db_dispatch.py` (`☤ (Hermes|Vixi)` log chrome).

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

Also kept: the system-prompt markers `# Hermes runtime environment` / `<!-- End Hermes runtime environment -->` (persisted prompts are parsed on them), the `hermes-agent` skill name, `HERMES_AGENT_LOGO`-style Python names, and the `hermes` binary in command examples (the desktop, Docker and installer launchers publish only `hermes`; a `vixi` alias would have to be added to all of them first).
