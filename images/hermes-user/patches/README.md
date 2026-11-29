# `images/hermes-user/patches/` — Upstream `hermes-agent` Patch Layer

Guarded source patches applied to the pinned upstream `hermes-agent` checkout during `images/hermes-user/Dockerfile` builds (and on-device runtime pack builds in `scripts/runtime-pack/`).

## How Patch Layering Works

1. `install.py <hermes-root> [--check]` is the single entry point.
   - `install.py` validates that `<hermes-root>` exists (`--check` copies only `PATCHED` files into `/tmp/vixi-patch-check` for a dry run).
   - Every file in `install.MODULES` (`vixi_*.py` companion modules) is copied verbatim into the upstream tree **before** any `p??_*.py` patch runs so patches can import them.
   - Every `p[0-9][0-9]_*.py` file is executed in lexicographical (`sorted()`) order.
   - Each patch module exposes `apply(root) -> list[Path]` and `verify(root)` using `install.replace()` (exact-seam substitution that raises `Drift` if upstream moved the seam) and `install.must_contain()`.
   - Every touched file is compiled via `py_compile.compile(..., doraise=True)`.

## File Categories

- `install.py` — Patch harness, `MODULES` mapping (22 copied runtime modules), and `PATCHED` target list.
- `p[0-9][0-9]_*.py` (57 files) — Guarded upstream patches applied in sorted filename order.
- `vixi_*.py` (22 runtime modules + `vixi_context_drive.py` test harness) — Companion Vixi modules copied into `hermes-agent` by `install.MODULES`.
- `test_*.py` / `cases_*.py` (33 files) — Patch-level unit and upstream-integration tests (run against a pinned `hermes-agent` checkout via `HERMES_AGENT_REPO=...`).

## Numbering Rules & Known Legacy Prefix Collisions

- **New patches must use a unique two-digit numeric prefix** strictly higher than existing prefixes (currently `p64_...` and above). Do **not** add new collisions.
- **Legacy collisions (grandfathered — do not rename without updating all references & cache keys):**
  - `p05_*`: `p05_cron_wake.py`, `p05_deferred_direct_call.py`, `p05_vixi_copy.py` (independent seams; deterministic alphabetical order).
  - `p06_*`: `p06_memory_fence.py`, `p06_tz_live.py` (independent seams; deterministic alphabetical order).
- Gaps in numbering (`p40..p41`, `p43..p49`) are intentional from branch integration renumbering (`p51..p54`).

## Patch Index (57 patches)

### Stream, Session & API Plumbing (`p01`–`p14`)
- `p01_tool_events.py` — Typed tool-call identity, result previews, and subagent/plan events on the session stream.
- `p02_reasoning_delta.py` — Live provider thinking deltas on the session stream.
- `p03_usage_cache.py` — Cache and reasoning token counts in terminal usage events.
- `p04_session_journal.py` — Journaled, replayable session events (`vixi_events.py`); disconnects no longer kill turns.
- `p05_cron_wake.py` — Fire scheduled cron jobs on the due second (`vixi_cron_wake.py`).
- `p05_deferred_direct_call.py` — Route direct calls to deferred tools through `vixi_bridge.py`.
- `p05_vixi_copy.py` — Vixi user-facing copy and restart-interrupted turn records.
- `p06_memory_fence.py` — Compact per-turn memory fence system note.
- `p06_tz_live.py` — Pick up `timezone:` updates in `config.yaml` without restarting the gateway.
- `p07_bridge_text.py` — Consistent direct tool-calling wording and compact retry schemas.
- `p08_swarm_delegation.py` — `delegate_task` swarm extensions (device, board, budget, lineage, root approvals; `vixi_swarm.py`).
- `p09_swarm_events.py` — Forward swarm events to the root session's live run queue (`vixi_swarm_events.py`).
- `p10_tool_cost.py` — Carry paid MCP call price and running total on approval events.
- `p11_session_search.py` — `GET /api/sessions/search` full-text search (`vixi_session_search.py`).
- `p12_session_edit.py` — Message rewind / branch API (`vixi_session_edit.py`).
- `p13_session_model_reset.py` — `POST /api/sessions/{id}/model {"reset": true}` (`vixi_model_lock.py`).
- `p14_api_turn_display.py` — Persist admitted API turns as user messages rather than internal notifications.

### Turn Lifecycle, Background Work, Locks & Spend (`p15`–`p30`)
- `p15_background_notify.py` — Background process completion/watch notices (`vixi_bg.py`).
- `p16_run_interrupt.py` — `POST /v1/runs/{run_id}/interrupt` for Send-now (`vixi_interrupt.py`).
- `p17_history_lineage.py` — Keep chat history isolated from helper transcripts.
- `p18_model_lock_provider.py` — Preserve confirmed model locks on named custom providers.
- `p19_send_now_detach.py` — Move running turns to the background on Send-now (`vixi_detach.py`).
- `p20_runtime_lock_runner.py` — Settle confirmed model locks on the session-runner path (`vixi_runtime_lock.py`).
- `p21_interrupted_memory_sync.py` — Persist user input from stopped / Send-now turns to memory (`vixi_memory_turn.py`).
- `p22_spend_tags.py` — Attach LiteLLM spend-log metadata tags to model calls.
- `p23_followup_history.py` — Follow-up turns inside an admission chain read chat history.
- `p24_run_owner_scope.py` — Carry owner scope on run admissions for post-restart ack.
- `p25_lease_generation.py` — Immediately reclaim session leases from dead container generations (`vixi_lease_reclaim.py`).
- `p26_aux_spend_tags.py` — Attach task tags to auxiliary model calls.
- `p27_remote_helper.py` — Run remote swarm helper loops on paired computers.
- `p28_appcontainer_pipe.py` — Windows AppContainer-compatible gateway control pipe.
- `p29_busybox_shell.py` — File and terminal tool compatibility with `busybox-w32`.
- `p30_mixed_cache_ttl.py` — Mixed prompt-cache TTLs (1h stable prefix, 5m rolling conversation).

### Context, Async Delivery, Deferral & Agent Quality (`p31`–`p63`)
- `p31_subagent_relay.py` — Preserve nested helper identity and live text/tool relay to root.
- `p32_vixi_context.py` — Context compaction and budget guards (`vixi_context.py`).
- `p33_bg_turn_rows.py` — Close restart-killed background turn rows cleanly on gateway start.
- `p34_fresh_session_history.py` — Queued turns read history at execution time rather than admission time.
- `p35_compaction_status.py` — Surface context compaction status to clients.
- `p36_resume_note.py` — Ensure resume turns continue interrupted work instead of skipping it.
- `p37_async_result_delivery.py` — Deliver background helper results at safe turn boundaries (`vixi_async_delivery.py`).
- `p38_narration_hold.py` — Suppress short narration beside tool calls (`vixi_narration.py`).
- `p39_mcp_deferral.py` — Keep small user MCP servers eager and defer large sets (`vixi_tool_deferral.py`).
- `p42_session_search_args.py` — `session_search` any-word retry and batched calls (`vixi_session_args.py`).
- `p50_docker_sandbox_adopt.py` — Adopt pinned/late Docker sandbox containers without duplication.
- `p51_long_message.py` — Prevent truncation of long messages sent to the gateway API.
- `p52_write_empty_ok.py` — Allow `write_file` to populate an existing empty file without prior read.
- `p53_read_file_image_hint.py` — Point image reads to vision/inspection tools.
- `p54_vision_grounding.py` — Flag-gated `vision_analyze` grounding view (`vixi_vision_grounding.py`, default off).
- `p55_pre_verify_shell_edits.py` — Run `pre_verify` stop gate after shell-only code edits.
- `p56_browser_nav_timeout.py` — Allow browser navigations beyond 5 s IPC default.
- `p57_read_guard_terminal_cat.py` — Count full terminal `cat <path>` as a read for `write_file` (`vixi_cat_read.py`).
- `p58_steer_hold.py` — Hold plan at next step boundary on mid-turn user steer (`vixi_steer.py`).
- `p59_drop_unsigned_thinking.py` — Drop unsigned thinking blocks on replay instead of demoting to text.
- `p60_age_out_repo_map.py` — Collapse stale `repo_map` results once later assistant turns exist.
- `p61_late_steer.py` — Return steers accepted after the last drain instead of dropping them.
- `p62_steer_order.py` — Preserve FIFO order of queued steers.
- `p63_steer_split.py` — Run leftover steers as separate messages rather than concatenating them.
- `p64_tool_signature.py` — Keep Gemini `provider_specific_fields` thought signatures on `tool_use` across proxy routes (both normal and `ordered_blocks` replay; stripped on native Anthropic).
- `p65_stable_compaction_prompt.py` — Keep cached system prompt across compaction when only volatile-tail metadata drifted (preserves ~20K static `system+tools` cache).
- `p66_preserve_delegation_row.py` — Keep persisted `async_delegation_complete` rows immutable in `_merge_consecutive_users` (prevents in-place rewrite and cache/replay drift).

## Integrity Verification

Static invariants (syntax of every `.py` file, required `apply`/`verify` entry points, `MODULES` existence, zero stray subdirectories such as `--help/`, and no new prefix collisions beyond grandfathered `p05`/`p06`) are enforced by:

```bash
pytest python/hermes_cloud/tests/test_patches_integrity.py
```
