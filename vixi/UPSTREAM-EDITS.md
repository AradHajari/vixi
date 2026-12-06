# Edits to upstream files

Everything Vixi lives under `vixi/`. This ledger lists every upstream file the fork changes, and why. When merging upstream, check each entry still applies. Keep entries one line each.

## Code and config

| File | Change | Why |
|---|---|---|
| `apps/desktop/vite.config.ts` | Adds `vixiBrand()` to `plugins` (1 import, 1 entry) | Renderer and webapp brand layer: copy, theme, CSS, title (`vixi/desktop/vite-plugin.mjs`) |
| `web/vite.config.ts` | Adds `vixiWebBrand()` to `plugins` (1 import, 1 entry) | Legacy web dashboard (`hermes dashboard`, `hermes_cli/web_dist`) brand layer: the shared copy rules, the Vixi theme on its built-in themes, faces, title, the sidebar lockup (`vixi/web/vite-plugin.mjs`; guard `vixi/web/visible-copy.test.mjs`) |
| `apps/desktop/scripts/bundle-electron-main.mjs` | Adds the `vixiBrandEsbuild` plugin to the main/preload bundles | Same copy rules for Electron main-process strings (dialogs, menus, notifications), plus the `logs` groups: the `[hermes] ` tag of console lines and every desktop.log line becomes `[vixi] ` (`electron-main-brand.test.mjs`) |
| `scripts/build/freshness.mjs` | Adds `vixi/desktop` and `vixi/brand` to the desktop and webapp build inputs (and with `vixi/web` to the web dashboard's), and the TUI brand layer's files (`vixi/tui`, the transform, `copy-rules.json`, `terminal.json`) to the TUI's | The webapp compiles from a mirrored input set; without these it misses the brand layer, and receipts ignore brand changes (a stale TUI is rebuilt when the brand changes) |
| `scripts/build/tui.mjs` | Adds `vixiTuiBrand` to the esbuild plugins (1 import, 1 entry) | TUI brand layer (`vixi/tui/esbuild-plugin.mjs`): the shared copy rules plus a `tui` group (tagline, maker), and the Vixi wordmark and mark in place of upstream's banner art. Every shipped TUI (desktop `products/tui`, Docker, Nix, `hermes --tui` source builds) goes through this script |
| `Dockerfile` (frontend stage), `nix/tui.nix` (`dirs`) | Copy `vixi/tui`, `vixi/desktop`, `vixi/brand/copy-rules.json` and `terminal.json` into the TUI build; the Dockerfile also `vixi/web` and `vixi/brand/fonts` (the same stage builds the dashboard) | The TUI and dashboard builds import the brand plugins |
| `nix/web.nix` (`dirs`) | Adds `vixi/web`, `vixi/desktop`, `vixi/brand` | The dashboard build imports the brand plugin, theme and faces |
| `tests/e2e/core/tui_pty/test_resume_compress.py` | `STARTING` is `summoning vixi…` | The TUI's lowercase product lines are renamed by the `tui` rule group |
| `ui-tui/src/app/userMessages.ts` | `UNAVAILABLE_METHOD_RE` accepts `(?:Hermes\|Vixi) backend` | Vixi's backend says "Vixi backend" (`tui_gateway/contracts/registry.py`, below); an upstream backend still says "Hermes backend". `tests/vixi_brand/test_tui_contract.py` checks both against the TS pattern |
| `apps/desktop/product-identity.cjs` | Variant names, app id prefix (`dev.tavix`) and MSIX org (`VixiAI`), inline (the file ships in the app; checked by `vixi/desktop/identity.test.mjs`) | Packaging identity |
| `apps/desktop/electron-builder.config.cjs` | Release repo, DMG title, publisher display name, deb maintainer, copyright, packaged description and author from an inline `vixiIdentity` block (tests copy `apps/desktop` alone) | Same |
| `scripts/msix-shared.mjs` | `OUT_OF_STORE_PUBLISHER` = `VIXI_MSIX_PUBLISHER` or `CN=Vixi AI`, inline (tests copy `scripts/` alone) | Must equal the Windows signing certificate subject |
| `scripts/bundles/appimage_checks.py`, `nix/tests/desktop-backend.py` | The gateway-ready log check accepts `Vixi` as well as `Hermes` | The brand layer renames the product in log lines too (people read logs); these are the only checks that parse one |
| `scripts/run-lefthook` | Defaults `HERMES_HOME` to the clone-local `.dev-home/` when unset | Hook jobs install a Hermes environment into `$HERMES_HOME`; unset, that was the developer's personal `~/.hermes` |
| `scripts/generate_icons.py` | `cmd_write` ends by calling `vixi/brand/tools/build_icons.py` `write_icons(out)` | Every build path (bundle staging `--out`, commit/canary builds, developer runs) regenerates icons from upstream art; this puts Vixi art back over the desktop and web targets |
| `apps/desktop/electron/main.ts` | Dev-only AppUserModelID fallback `dev.tavix.vixi` | Windows notifications in unpackaged dev runs |
| `apps/desktop/electron/local-runtime-version.ts` | `parseLocalRuntimeVersion` accepts `Vixi v…` as well as `Hermes Agent v…` | `hermes --version` now prints `Vixi v…`; older or remote runtimes still print the old line |
| `apps/desktop/electron/main.ts` | Deep-link scheme constants: `vixi` (`vixi-dev` in dev), no longer `hermes` | The app owns `vixi://` (vixi/CONTRACT.md) and must not take `hermes://` from a real Hermes install |
| `apps/desktop/electron-builder.config.cjs` | `protocols[0].schemes` = `['vixi']` | Same scheme in packaged apps: macOS Info.plist, Windows registry and MSIX protocol extension, Linux `x-scheme-handler` |
| `apps/desktop/scripts/before-build.mjs` | Copilot key MSIX fragment activates `vixi://copilot-key/…` | The app no longer listens on `hermes://` |
| `apps/desktop/scripts/write-build-stamp.mjs` | `stageDesktopLaunchers` qualifies `vixi*` commands like `hermes*` (`vixi-canary`, `vixi-light`) | The payload carries `vixi`/`vixi-acp` (from pyproject); side-by-side installs must not publish a bare `vixi` another install owns. `vixi/desktop/launchers.test.mjs` |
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
| `hermes_cli/observability/shared_metrics_consent.py` | Module end: `consent_state` wrapped by `vixi/backend/telemetry.py` (reads decided when no usable endpoint is configured) | With nowhere to send, no surface offers "Share with …": the web dashboard banner, the desktop strip (`shared_metrics.status`) and the terminal offer all take upstream's decided path. A configured endpoint brings the offer back. `tests/vixi_nous_off` |
| `hermes_cli/web_server.py` | `FastAPI(title="Vixi")`; mounts `DashboardCopyMiddleware` (1 import, 1 `add_middleware`) after the `vixi` router | The API docs page title; the prose the dashboard API serves (config, env, channel, plugin, catalog, skill, toolset and OAuth descriptions) goes through the Python brand layer where it leaves the server, and the Nous free tier's `HERMES_ANON_API_SECRET` and `nous.guest` are dropped (`vixi/backend/dashboard_copy.py`; guard `tests/vixi_brand/test_dashboard_api_copy.py`) |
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
| `apps/desktop/src/app/capabilities/catalog/catalog-data.ts` | `parseCatalog` passes each entry through `rebrandCatalogEntry`, and `catalogLabel` (cards title an entry from its slug, `hermes-memory-wiki`) through `rebrandRuntimeText` (1 import, 2 calls) | The plugin and skill galleries download upstream's published snapshots at run time, which the build transform never sees; their prose ("Hermes Desktop status bar", author "Hermes Agent + Teknium") gets the same rules (`apps/desktop/src/vixi/catalog-copy.ts`). The product's own entries (`catalog_official` below) are branded whole; a third-party entry keeps its name, author and the proper names they give it, as the dashboard API does |

Added files (no upstream counterpart, so they never conflict): `apps/desktop/src/lib/vixi-open-link.ts` (which agent URLs `vixi://open` may open), `apps/desktop/src/store/vixi-open-link.ts` (switch connection and show the page, or toast a refusal), and their tests.

### Python backend brand layer (`vixi/backend/`, rules shared with the renderer in `vixi/brand/copy-rules.json`)

`copy-rules.json` holds ordered rule groups, each scoped `all`, `renderer`, `tui`, `python`, `dashboard` or `logs`, plus `kept_literals`, `catalog_dropped_keys` and `catalog_official` (the catalog entries that are the product's own: official or bundled plugins, built-in or optional skills, the upstream maintainer; read by `vixi/backend/dashboard_copy.py` and `apps/desktop/src/vixi/catalog-copy.ts`, cases under `catalog`). The `upstream-credit` group (scope `all`, first of the renames) rewords who builds, maintains or reviews upstream's plugins ("Built and maintained by Nous Research", "verified by Nous", "Reviewed by Nous." in each locale) as "the open-source project Vixi is built on", so the product and Nous renames never turn them into a false Vixi authorship claim. The renderer (`vixi/desktop/brand-transform.mjs`) applies `all` + `renderer` after its URL rewrites (`vixi/desktop/services.ts`); the terminal UI (`vixi/tui/esbuild-plugin.mjs`) adds `tui`; Python applies `all` + `python` and drops the catalog keys listed (the TUI's translated Hermes taglines, so its branded English shows); the dashboard API's data (`vixi/backend/dashboard_copy.py`) adds `dashboard`, which names Nous services as the Nous Portal's and turns third-party disclaimers of the upstream maker into disclaimers of Vixi AI. A record's own name (a plugin's title or maintainer holding Hermes or Nous, e.g. "Hermes Gazette") is a proper name: its prose keeps it as published while generic references ("your Hermes agent") still become Vixi (cases under `dashboard.kept_names`). Log text (Python log lines, a detached gateway's stdio, the Electron main bundle) adds `logs`: the `[hermes] ` line tag, and in Python a bare "Nous" (the provider) as "Nous Portal". The Nous rewording is renderer-only: the Python side still names Nous Portal as a third-party provider and hides its Nous surfaces in code. Expected results for both layers: `vixi/brand/copy-cases.json`.

### The `vixi` command

`vixi` and `vixi-acp` run the same entry points as `hermes` and `hermes-acp`, published wherever those are; `hermes` keeps working. `hermes-agent` (legacy runner) has no alias. Product identity `cliName` stays `hermes`: it is part of the update channel identity an installed build compares across versions (`sameChannelIdentity`), names suffixed Windows executables and the canonical payload command. Tests: `tests/vixi_brand/test_vixi_command.py`, `vixi/desktop/launchers.test.mjs`.

| File | Change | Why |
|---|---|---|
| `pyproject.toml` `[project.scripts]` | `vixi`, `vixi-acp` | pip/uv installs, and the desktop/Docker/Nix payload launchers (`scripts/build/agent.py` reads these) |
| `hermes_cli/_launchers.py` | `WINDOWS_BIN_LAUNCHERS`, `ENTRY_POINTS`, `_owns_launcher` paths, `_symlink_sealed_launchers` names gain `vixi`/`vixi-acp` | Source installs and every installer (`install.sh`/`install.ps1`/`setup-hermes.sh` all call `_launchers.py`), `~/.local/bin` conveniences, macOS bundle symlinks |
| `hermes_cli/_install_repair.py` | `_WINDOWS_BIN_LAUNCHERS` same tuple | Kept in lockstep with the above |
| `Dockerfile` | `/opt/hermes/bin/vixi` = the exec shim | `docker exec … vixi` drops privileges like `hermes`; the venv's `vixi` comes from pyproject |
| `pm/environments.py` `cli_launcher_names` | Adds `vixi`, `vixi.exe` and the qualified `vixi-<suffix>` | Gateway process identity (`gateway/status.py`) |
| `hermes_cli/profiles.py`, `persistence/sqlite/_state/holders.py`, `hermes_cli/update_cmd_windows.py`, `hermes_cli/gateway_migrate_backends_windows.py`, `hermes_cli/container_boot.py` | Name checks accept `vixi`/`vixi-acp` beside `hermes*` | A process started as `vixi` is this CLI |
| `tests/gateway/test_status_store_launcher.py` | Expected launcher-name sets include the `vixi` names | Follows `cli_launcher_names` |
| Upstream tests pinning launcher lists or command examples (tests/hermes_cli: `test_post_update_expose_cli`, `test_source_launcher_publication`, `test_code_skew`, `test_ux_messages_chat_sessions`, `test_setup`, `test_cli_first_run_setup`, `test_ensure_gateway_service`, `test_gateway_first_run_live`, `test_image_gen_picker`, `test_no_provider_names_profile`, `test_resume_quiet_stderr`, `test_save_conversation_location`, `test_setup_noninteractive`, `test_setup_summary_provider_warning`, `test_sqlite3_cli_salvage_gate`, `test_tools_config_post_setup`) | Expected lists add `vixi`/`vixi-acp`; asserted examples read `vixi <subcommand>` | The published names and the copy they pin changed |
| `hermes_cli/main.py` `_first_run_setup_guard`, `hermes_cli/setup.py` `print_noninteractive_setup_guidance` | Literal `Hermes` → `Vixi` and `hermes setup` → `vixi setup` (plain `print`s the brand layer does not wrap) | First-run and headless setup guidance |

Command examples in prose say `vixi` through the shared rules (`copy-rules.json` groups `commands`, all layers, and `command-lines`, Python only).

Each upstream module opts in from one marked line (`# Vixi brand layer`) plus an import. Rebranding happens at runtime, so dev runs, the desktop payload and the Docker image all behave the same.

| File | Change | Why |
|---|---|---|
| `pyproject.toml` | `vixi.backend`, `vixi.brand` in `packages.find`; `copy-rules.json` and `terminal.json` as package data | Wheels ship the layer; `scripts/check_packaged_imports.py` requires it |
| `agent/i18n.py` | `_load_bundled` returns `rebrand_catalog(...)` | Every bundled locale catalog (gateway replies, CLI, tips, TUI catalogs), all languages |
| `agent/prompt_builder.py` | Module end: `DEFAULT_AGENT_IDENTITY = vixi_identity(...)`; `rebrand_names` on help guidance, steer note, platform hints, `hud_surface_note`, `build_environment_hints` | "You are Vixi, built by Vixi AI", spec kept verbatim; docs at tavix.dev |
| `agent/system_prompt.py` | Module end: `rebrand_names` on `_active_profile_line` | "Active Vixi profile" |
| `hermes_cli/default_soul.py` | `DEFAULT_SOUL_MD, _LEGACY_TEMPLATE_SOULS = brand_default_soul(...)` | Vixi seed; an untouched Hermes seed upgrades in place, edited files never |
| `hermes_cli/banner.py` | Maker label `Vixi AI`; module end: `HERMES_AGENT_LOGO, HERMES_CADUCEUS = VIXI_LOGO, VIXI_MARK` (art shared with the TUI: `vixi/brand/terminal.json`), `rebrand_names` on `format_banner_version_label`, `get_latest_release_tag = vixi_release_link(...)` | Banner wordmark, title, `--version`; the version tag links to github.com/AradHajari/vixi/releases (the list: local tags are upstream's) |
| `hermes_cli/skin_engine.py` | `brand_skins(_BUILTIN_SKINS)` after the table | Agent name, welcome, response label of the built-in skins |
| `hermes_cli/_parser.py` | `HermesArgumentParser.format_help` rebrands (vixi imported inside the method) | Every `--help` page (subparsers inherit the class). Not a top-level import: `hermes_bootstrap` loads this module before application code |
| `hermes_cli/subcommands/dashboard.py` | Lean `serve` parser is a `HermesArgumentParser` | `hermes serve --help` is branded on the lean path too |
| `hermes_cli/cli_output.py`, `hermes_cli/setup.py` | Module end: `rebrand_call_args` on the print/prompt helpers; `_DOCS_BASE` = tavix.dev | Setup and wizard output (box rows keep their width) |
| `hermes_cli/web_server_messaging.py` | Module end: `rebrand_names` on `_PLATFORM_OVERRIDES` | Core channel cards |
| `hermes_cli/web_server_dashboard.py` | Module end: `rebrand_names` on `_BUILTIN_DASHBOARD_THEMES` | The web dashboard's theme picker reads the server's list: "Vixi", "Vixi (Large)", "Blue" (copy-rules group `dashboard-themes`, shared with the dashboard's own presets) |
| `gateway/platform_registry.py` | `register()` rebrands `dashboard_description`, `docs_url`, `platform_hint(_tool_notes)` | Every platform plugin's card and prompt hint |
| `gateway/relay/command_manifest.py` | Module end: `rebrand_call_args` on `_cmd` | Relay slash-command descriptions |
| `tools/registry.py` | `register()` rebrands core (non-plugin, non-MCP) schema descriptions in place | Tool descriptions; third-party text untouched |
| `tools/schemas.py` | `_DYNAMIC_SCHEMA_REWRITERS` wrapped | Rewritten core tool descriptions (`execute_code`, …) |
| `tools/registry.py` `tool_error` | `rebrand_product_phrases` on the message | "only available in the Hermes desktop app"-style errors; only product phrases, so quoted file names and exceptions stay |
| `tools/desktop_ui.py` | Module end: `rebrand_call_args` on `emit_or_error` | The desktop-only message every GUI tool passes |
| `tools/deferral.py` | Module end: `rebrand_names` on `out_of_scope_reason` | Missing-surface reason the model reads |
| `gateway/local_desktop_ui.py` | Module end: `rebrand_names` on the three "no window answered" replies | Model-facing tool replies |
| `gateway/session.py` | Module end: `rebrand_names` on `build_channel_continuity_note` | Model-facing continuity note |
| `tui_gateway/user_messages.py` | Module end: `rebrand_names` on the turn-error tables, `AGENT_STILL_STARTING`, `AGENT_MISSING_FOR_TURN` and the reply builders (`turn_error_text`, `busy_message`, `agent_init_failed_message`, `resume_failed_message`) | Chat replies the TUI, desktop and dashboard show verbatim, including the resolver's sentence an init failure quotes ("Vixi is not connected to any AI provider yet. Run `vixi model`…"); lead phrases clients match (`session busy`, `could not start the assistant`) are unchanged. Guard `tests/vixi_brand/test_chat_replies.py` |
| `gateway/run_turn_runner.py` | Module end: `rebrand_names` on `_resolution_failure_reply` | The messaging gateway's reply when a provider cannot resolve quotes the same sentence. The `AuthError` itself keeps upstream's text (logs, upstream callers) |
| `gateway/run_notifications.py`, `gateway/session_automation.py` | `INTERNAL_NOTIFICATION_FOOTER` branded; `UPSTREAM_INTERNAL_NOTIFICATION_FOOTER` kept and matched by the idempotence check and the fold's strip | Model-facing footer; a notification stored before the rename still counts as marked |
| `hermes_logging.py` | Module end: `display_record` wrapped (`branding_log_records`) and `_RedactingStdio.write` wrapped (`branding_stdio_write`), from `vixi/backend/logs.py`; import guarded so logging works without `vixi/` | Every Hermes log format (agent/errors/gateway/gui.log, stderr handlers, plugin host, MCP children) prints `display_record(record)`: the formatted message is branded on a copy, never the record, logger name or level (`hermes logs`, caplog and filters see upstream's). A detached gateway's stdout/stderr is `logs/gateway-stdio.log`. Guard: `tests/vixi_brand/test_log_brand.py` (a real detached gateway and `serve` startup) |
| `cron/blueprint_catalog.py` | `blueprint_deeplink` uses `DESKTOP_SCHEME` (`vixi://`) | The desktop registers only `vixi://` |
| `SOUL.md`, `docker/SOUL.md` | Lead sentence "You are Vixi, built by Vixi AI." | Repo and container SOUL seeds |
| `tests/fixtures/prompt_surface/**` | Re-rendered (`scripts/ci/prompt_surface.py render`) | Snapshot of the branded stock prompt and tools |
| Upstream tests asserting product copy | `Hermes` → `Vixi` in the asserted string (tests/agent: `test_prompt_builder`, `test_system_prompt`, `test_profile_home_override_precedence`; tests/gateway: `test_local_desktop_ui`, `test_gateway_shutdown`, `test_grid_sweep_gateway_diagnostics`, `test_irc_adapter`, `test_planned_restart_notice_multiplex`, `test_platform_adapter_i18n`, `test_restart_notice_replay`, `test_restart_notification`, `test_telegram_topic_mode`, `test_tui_session_reads`, `test_update_command`; tests/tui_gateway: `test_user_messages`; tests/hermes_cli: `test_local_runtime_unavailable_surface` (the gateway reply quotes the error branded), `test_chat_launch`, `test_cli_modern_layout`, `test_cli_owner_restart_wait`, `test_dashboard_serve_deprecation_notice`, `test_gateway_chat_unknown`, `test_messaging_catalog_plugin_metadata`, `test_setup`, `test_skin_engine`, `test_startup_fast_guards`, `test_stream_partial_line_flush` (payload letter: "Vixi" holds an x), `test_tools_config_post_setup`, `test_update_channel_root_scope`; tests/cron: `test_blueprint_catalog`; tests/tools: `test_connectors_catalog`) | The copy they pin is now branded |
| `tests/hermes_cli/test_update_finish.py`, `test_update_missing_configured_deps.py` | Their hand-built source trees include `vixi/` (`test_update_finish` also `vixi/tui` and `vixi/desktop`, which the TUI build plugin imports) | Those fixtures copy a fixed package list; a real checkout always has `vixi/` |

Literal one-word edits (Hermes → Vixi) in copy no chokepoint reaches, each a chat reply, channel error, or name shown in a third-party app: `gateway/session_ingress.py` (5 replies), `gateway/session_settlement_recovery.py` (4), `gateway/session_api_turn.py`, `gateway/session_handoff.py`, `gateway/session_tui_reads.py` + `tui_gateway/methods_session.py` (status title), `gateway/platforms/base_exec_approval.py` (approval header), `gateway/platforms/whatsapp_common.py` + `scripts/whatsapp-bridge/bridge.js` (reply prefix, kept equal; linked-device name), `gateway/relay/adapter.py` (task card title), `tui_gateway/contracts/registry.py` (`unknown_method_message`: "Vixi backend"; `tests/tui_gateway/test_groups_route_parity.py` follows), `plugins/platforms/discord/adapter.py` (intents guidance), `plugins/platforms/email/adapter.py` (default subject), `plugins/platforms/telegram/adapter.py`, `plugins/platforms/whatsapp/adapter.py` (2 errors), `plugins/platforms/matrix/adapter.py` (device name), `plugins/platforms/irc/adapter.py` (realname), `plugins/platforms/slack/adapter.py` + `hermes_cli/slack_cli.py` (manifest name/description), `hermes_cli/gateway.py` (`☤ Vixi Gateway Starting...` banner, padded to its box; a foreground run prints it to a terminal, which the stdio chokepoint does not reach), `hermes_cli/web_server.py` (`Vixi backend listening on` / `Vixi Web UI →` startup lines; parsers match from `backend listening on`; `tests/hermes_cli/test_ipv6_url_authorities.py` follows), and the `[hermes]` → `[vixi]` tag of container warnings no chokepoint reaches: `hermes_cli/main.py` (unsupervised PID 1), `docker/entrypoint-dispatch.sh`, `docker/entrypoint.sh`, `docker/main-wrapper.sh` (`scripts/install.ps1` keeps its tag: `scripts/tests/test-install-ps1-longpath.ps1` matches on it).

Parsers that match text the layer now renames, widened to accept both: `gateway/relay/__init__.py` (stock skin name not forwarded as display name), `plugins/platforms/discord/adapter.py` (`(Hermes|Vixi) update` notice), `hermes_cli/kanban_db_dispatch.py` (`☤ (Hermes|Vixi)` log chrome).

## New files inside upstream trees

Fresh Vixi code that has to sit where upstream tooling (Tailwind, oxlint, vitest, pytest) reaches it. No upstream file conflicts with them.

- `apps/desktop/src/vixi/` — Vixi Account page, Vixi Cloud panel, provider logo, `/api/vixi` client, copy, run-time catalog copy rules (`catalog-copy.ts`), tests, `testing.ts`
- `tests/vixi_provider/` — pytest for the `vixi` provider against a fake issuer and API (not `tests/vixi/`: a `tests/vixi` package shadows the `vixi` namespace package for upstream tests that put `tests/` first on `sys.path`)
- `tests/vixi_brand/` — guards for the Python brand layer and the shared copy rules
- `tests/vixi_nous_off/` — Vixi's shipped telemetry defaults: no endpoint, so consent alone sends nothing (no metrics, no connector correlation ids)

## Upstream tests changed

Only tests asserting replaced Nous behaviour.

- `tests/conftest.py` — autouse `_upstream_nous_defaults` (skips every `tests/vixi_*` directory): upstream tests run with upstream's `nous.guest: true` and shared-metrics endpoint (consent then also sends connector correlation ids, as `tests/tools/test_connector_wire_identity.py` expects); the `tests/vixi_*` directories keep Vixi's
- `tests/tools/test_safe_worker_tools.py`, `tests/agent/test_safe_worker_policy.py` — the safe-worker probes also counts `vixi/plugins/model_providers/` as bundled, the second root `providers._bundled_plugin_dirs()` scans (user plugins stay refused: `tests/vixi_provider/test_safe_worker_trust.py`)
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

Upstream's in-app art (welcome artworks, page heroes, gateway-mode cards, sidebar cards, agent-orb sheet, plan feature tiles, the wing glyph, the window backdrop) is not replaced in the tree: `vixi/desktop/assets.mjs` maps each file to Vixi art in `vixi/desktop/art/` (drawn by `vixi/brand/tools/desktop_art.mjs`), and the Vite plugin redirects imports and stylesheet `url()`s to it, writes the public backdrop over upstream's and drops the unused pixel Hermes sprite (`public/hermes-frames/`, `public/hermes-sprite.png`) from the build. Every image under `apps/desktop/{src,public}` must be listed there (`vixi/desktop/assets.test.mjs`). The same plugin turns upstream's brand blue `#0000f2`, where a source or stylesheet writes it as a literal, into the Vixi iris.

## Known upstream identifiers kept on purpose

Nous Portal stays an ordinary third-party provider (provider id `nous`, display name "Nous Portal" under Other providers) and the plugin catalog origin is unchanged. These are internal names, not user-facing copy: `HERMES_*` env vars, the `~/.hermes` home, `window.hermesDesktop`, `@hermes/*` packages, the `hermes` CLI (`vixi` is published beside it), `localStorage` keys, and the `X-Hermes-Session-Token` header. Renaming any of them would break every upstream merge and users' existing data, and users never see them.

Also kept: the system-prompt markers `# Hermes runtime environment` / `<!-- End Hermes runtime environment -->` (persisted prompts are parsed on them), the `hermes-agent` skill name, `HERMES_AGENT_LOGO`-style Python names, and the `hermes` binary wherever code runs or parses it (it stays published; command examples people read say `vixi`).
