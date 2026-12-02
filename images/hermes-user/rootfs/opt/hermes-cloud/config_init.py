"""Write the Hermes Cloud instance config into $HERMES_HOME/config.yaml (W2.3).

Runs at every boot from cont-init (as the hermes user, with Hermes' own venv so the comment-
preserving ``hermes_yaml`` editor is available). Two kinds of keys:

* managed (re-applied every boot, so a proxy URL change or image upgrade takes effect):
  ``providers.hermes-cloud`` (its model catalog = the user's plan models, ``HERMES_ALLOWED_MODELS``), the plan's
  default model (``HERMES_DEFAULT_MODEL``, via model_config.apply: switched when the plan changed, a model the user
  chose within the plan is kept), the ``hermes-cloud`` plugin enablement, the loopback API server,
  ``agent.disabled_toolsets`` += ``connections`` (upstream connector portal, never used on Hermes Cloud), the
  plugin toolsets in ``ENABLED_TOOLSETS`` (education: ``hermes_cloud_edu``) kept on,
  ``display.*`` in ``LIVE_ONLY_ADVISORIES`` off (upstream's live-only reply footers),
  ``mcp_servers.shopify_dev_mcp`` (Shopify Dev MCP, docs/SHOPIFY.md "Dev MCP": schema, docs and GraphQL validation;
  command/env/timeouts/tool filter are managed, anything else the user set on that entry, e.g. ``enabled: false``, is kept);
* defaults (written once, on first boot; the user may change them later):
  ``model``, ``approvals.mode``, ``terminal.cwd``.

Model route: a named custom provider with ``transport: anthropic_messages`` against the LiteLLM
model proxy. Hermes then uses the Anthropic SDK (``POST {proxy}/v1/messages``, ``x-api-key``) and,
with ``prompt_caching: false`` per model (Gemini through LiteLLM rejects ``cache_control``: "Explicit caching is not
supported", measured 2026-11-23; Gemini's implicit caching needs no markers).
"""
from __future__ import annotations

import os
import sys
from io import StringIO
from pathlib import Path

sys.path.insert(0, os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from hermes_yaml import roundtrip_yaml  # noqa: E402
import ablation  # noqa: E402  (benchmark-only switches; VIXI_ABLATION unset = no effect, docs/benchmarks/ABLATIONS.md)
import approval_config  # noqa: E402
import model_config  # noqa: E402

PROVIDER = "hermes-cloud"
# App only on purpose: on Telegram / WhatsApp a study card does not render, so a text quiz is right there (fix spec
# edu-agent-cards B1). Re-applied every boot. The grading sentence: a Free teacher's "grade these" was answered in chat
# (recheck 2026-11-02, rc-platform UX-EDU-6): grade_submissions was deferred and nothing said it exists.
API_SERVER_HINT = ("You are talking to the user in the Vixi app (Markdown renders): give files via share_file (put its markdown in reply, never server "
                   "paths). Study requests -> make_quiz, make_flashcards, make_notes, study_plan (live cards, each on "
                   "its own line; never type a quiz/flashcards). Batch student work -> grade_submissions at once, on "
                   "every plan (never grade it in the chat or a spreadsheet; never say there is no batch feature). "
                   "Code on your cloud computer (code/ leaves); use user's Claude Code or Codex only when asked.")
# Upstream's default deferred set (hermes_cli/config_defaults.py, v0.22) minus todo_list (a plan must be the turn's first
# call, not its third), plus the core tools Vixi reaches through the capability tree instead of keeping their schemas in
# every request. A name here is deferred even when it is core, so it must never name a tool in the plugin's eager list
# (hermes_plugin/eager.py; tests/test_eager_tools.py). delegate_task is eager (swarms, docs/SWARM.md §4).
DEFERRED_TOOLS = (
    "computer_use", "session_search", "image_generate", "process_manage", "cronjob_manage", "browser_vault",
    "drive_preview", "gui_tour", "desktop_preview", "annotate_preview", "manage_catalog", "show_tip", "desktop_project",
    "close_terminal", "set_theme", "read_terminal", "read_window_below", "focus_pane",
    "skill_manage", "skill_view", "skills_list", "execute_code", "text_to_speech",
    # prompt diet (sf-eff 2026-11-23, measured 16.7k tokens of schemas in a plain chat's first call): named in tool_search's
    # description (eager.NAMED_TOOLS), so a call by name still runs; ~1k tokens out of every request
    "workspace_create", "workspace_update", "workspace_view", "workspace_assign", "wake_me",
)
# vision_analyze is NOT deferred (bench P1-image-input-path, 2026-11-20): with it behind tool_search an agent handed an
# image file (a screenshot, a photo in the workspace) never saw it: it fell back to OCR installs or guessed. Upstream
# keeps it core, so dropping it here keeps it in the request whenever the vision toolset is on (~0.4 KB of schema).
# Upstream abandons a plugin whose import + register() overruns plugins.load_timeout_seconds and drops every tool it
# registered, silently. At 5 s a loaded machine (load avg 150+) lost hermes-cloud itself: node_run and the vixi delegation
# backend vanished (QA r3 #50; register() took 18-32 s). 120 s still bounds a truly hung third-party plugin; the gateway
# then reports what it registered (hermes_plugin/warmup.py check_plugin) and the sidecar acts on a miss.
PLUGIN_LOAD_TIMEOUT_S = 120
# Ours: the hermes-cloud plugin (tools, prompt sections) and the vixi-memory memory provider (copied in by 010-vixi).
OUR_PLUGINS = ("hermes-cloud", "vixi-memory")
MEMORY_PROVIDER = "vixi-memory"
# Free plan's model when control didn't say (older control): the safe default (docs/BILLING.md).
FALLBACK_MODEL = "gemini-3.8-flash"
# What this boot applied, read by the agent's PermissionSync so its first settings sync starts no extra interpreter
# (tmpfs: gone with the container). Wake-latency fix, docs/qa/2026-10-29/fixes/wake-cold-start-latency.md.
BOOT_APPLIED = Path(os.environ.get("HERMES_CLOUD_BOOT_APPLIED", os.environ.get("HERMES_CLOUD_RUN_DIR", "/run/hermes-cloud") + "/boot-applied.json"))
# `skills` (upstream skills_list / skill_view / skill_manage) is replaced by skill_find + skill_edit over the capability
# tree (docs/skills-tree-spec.md); with both in the request the model reached for skill_manage (live, 2026-10-26).
DISABLED_TOOLSETS = ("connections", "skills")
# Plugin toolsets Hermes Cloud ships on: never left in agent.disabled_toolsets, and added to a platform's saved
# toolset list unless the user switched them off there (upstream records the toolsets a platform "knows" in
# known_plugin_toolsets; one known but absent from the list is the user's choice and is respected).
ENABLED_TOOLSETS = ("hermes_cloud_edu", "hermes_cloud_swarm")
# Upstream's live-only reply advisories (agent/turn_finalizer.py): the file-mutation footer and the turn-completion
# explainer are appended to the streamed reply after the transcript row is written, in upstream's words (git status,
# /model, `hermes doctor`), so the live answer and the reloaded one differed. The Vixi app shows a failed write as a
# failed step and a turn with no answer as its own "didn't finish" state, so both are off.
LIVE_ONLY_ADVISORIES = ("file_mutation_verifier", "turn_completion_explainer")

# Shopify Dev MCP (@shopify/dev-mcp 1.11.0, installed in the image under /opt/hermes-cloud/shopify-dev-mcp, run by the wrapper /usr/local/bin/shopify-dev-mcp on the browser volume's node;
# 1.11.0 is the newest release that still has introspect_graphql_schema, see the Dockerfile). Upstream spawns stdio
# servers with a filtered env (PATH, HOME, ... + this entry's own env), so the command is bare. Hermes names the tools
# mcp__shopify_dev_mcp__<tool>.
# LIQUID_VALIDATION_MODE=partial: Liquid validation only checks the code the model passes, not a whole theme.
# OPT_OUT_INSTRUMENTATION=true: the server otherwise POSTs a usage record (tool name, version, timestamp) to Shopify on
# every tool call (verified: evidence/S1/devmcp/session-1.11.0-optout.txt). Only the tools Store Ops uses are
# registered; the UI-extension tools (learn_extension_target_types, validate_component_codeblocks) are left out.
NODE_BIN = os.environ.get("HERMES_CLOUD_NODE", "/opt/browser/node/bin/node")
# Bundled non-platform plugins the instance never uses (Hermes' own meeting/kanban/video/achievement features).
DISABLED_BUNDLED_PLUGINS = ["google_meet", "kanban", "teams_pipeline", "video_gen", "hermes-achievements",
                            "observability", "disk-cleanup"]
SHOPIFY_DEV_MCP_TOOLS = ["learn_shopify_api", "introspect_graphql_schema", "search_docs_chunks",
                         "validate_graphql_codeblocks", "fetch_full_docs", "validate_theme_codeblocks"]
SHOPIFY_DEV_MCP = {"command": "shopify-dev-mcp",
                   "env": {"LIQUID_VALIDATION_MODE": "partial", "OPT_OUT_INSTRUMENTATION": "true"},
                   "timeout": 120, "connect_timeout": 90, "tools": {"include": SHOPIFY_DEV_MCP_TOOLS}}
BROWSER_INACTIVITY_S = 1800
# How long an approval card waits for the person (upstream approvals.timeout, default 300 s). The answer timer answers
# ordinary cards after 20 s; floored cards (money, deletes, passwords) and helpers' asks wait this long (QA-012).
APPROVAL_WAIT_S = 600
CHROME_BIN = os.environ.get("HERMES_BROWSER_ROOT", "/opt/browser") + "/shell/chrome-headless-shell"  # browser volume (images/hermes-browser)
CHROMIUM_ARGS = ("--no-sandbox", "--disable-dev-shm-usage", "--window-size=1280,900")   # headless default was 800x600: layouts collapsed to mobile and targets fell off screen


def chrome_identity_args(version_file: str | None = None) -> list[str]:
    """The cloud browser says what it is: Chrome <major> on Linux, without chrome-headless-shell's "HeadlessChrome" token
    that many sites refuse on sight (S13-B3). The version comes from the browser volume (`chrome=156.0.8078.47` in
    /opt/browser/VERSION, images/hermes-browser); without it the browser keeps its own user agent. This is not a disguise:
    the browser is that Chrome. It does not get past Akamai on bestbuy.ca by itself, and nothing in the browser does from a
    datacenter: from worker-1 (Hetzner fsn1, 2026-11-20) headless-shell, full Chrome --headless=new and headful
    Chrome under Xvfb, with Sec-CH-UA client hints and AutomationControlled off, were all refused, 18 of 18
    (qa-archive/phase1-r2/r2-agent/b3/hetzner). The block is the egress network; the user's own Chrome is the route
    (hermes_plugin/browser.py site_blocked_note)."""
    path = version_file or os.path.join(os.environ.get("HERMES_BROWSER_ROOT", "/opt/browser"), "VERSION")
    try:
        with open(path, encoding="utf-8") as f:
            rows = dict(line.strip().split("=", 1) for line in f if "=" in line)
    except OSError:
        return []
    major = rows.get("chrome", "").split(".")[0]
    if not major.isdigit():
        return []
    return [f"--user-agent=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{major}.0.0.0 "
            "Safari/537.36", "--lang=en-US"]
PREFIX_STAGGER_S = 8          # delegation.prefix_stagger_seconds: max wait for the first sibling's response to start
STREAM_MAX_LIFETIME_S = 1200  # agent.stream_max_lifetime: one model stream, seconds (upstream floors it at the stale timeout)
# Foreground terminal auto-background threshold (seconds): kept under Gemini's ~120s implicit cache cliff
# so mid-turn shell builds/tests move to background (with completion notification) instead of expiring the prompt cache.
TERMINAL_FOREGROUND_TIMEOUT_S = 75
IMAGE_MODEL = "gemini-nano-banana-2.1"
# Context window and compaction triggers (docs/handoffs/context/DESIGN.md CFG-1 / CTX-2). One window for every model on the
# proxy: upstream's catalog guessed 1M for Opus, which put Opus's trigger at 500K, past what the Haiku summariser (200K)
# can read, so every Opus session lowered it again with a "fix your config" notice. Entry-level, so a plan change that
# rebuilds providers.<name>.models keeps it.
CONTEXT_LENGTH = 200_000
# Gemini 3.x flash and Gemini 4 (hydrogen / carbon / neon / future) has a 1,048,576 token window; a per-model entry beats the provider default above
# (upstream get_custom_provider_context_length). Cost-aware: the window is there for the one big read or paste, not for
# living in it, so the compaction triggers below stay far under it (a long prompt is billed on every call).
MODEL_CONTEXT_LENGTHS = model_config.MODEL_CONTEXT_LENGTHS
# compression.threshold_tokens: the absolute trigger cap for every model (upstream: min(ratio x window, this)).
# Audit 2026-11-23: 200K for every Gemini model (was 300-400K): every call re-sends the prompt, and past ~200K a long chat costs
# more per turn than it helps a normal user; the 1M window stays for the one big read or paste (a compaction is cheap).
COMPRESSION_THRESHOLD_TOKENS = 250_000
# compression.max_attempts: compactions one turn may run before upstream stops compacting for the rest of it (the count
# rearms only when a real prompt lands under the trigger). One long reading turn needs more than upstream's 3: at a
# 60K trigger with interviews read four at a time, three compactions each left the prompt over the trigger and the
# turn then grew 123K -> 240K uncompacted (long-task-2 c1). 10 is upstream's cap; its progress checks still stop a
# compaction that cannot shrink the prompt.
COMPRESSION_MAX_ATTEMPTS = 10
# compression.vixi_model_threshold_tokens (patch p32, agent/vixi_context.py): per-model trigger cap, longest matching
# name wins. 250K on 1M-window Gemini models gives ~25% more runway per compaction cycle while staying far under the 1M
# hard window and keeping latency/cost controlled.
MODEL_THRESHOLD_TOKENS = {m: 250_000 for m in model_config.MODEL_CONTEXT_LENGTHS}
# Deterministic, lossless-recovery pre-compaction pruning & tighter tail protection:
# - protect_last_n=12 (was 20): protects the newest ~3-4 tool rounds verbatim; older large tool dumps (>8K chars)
#   become head-preserving Vixi stubs (CTX-6, keeping cited lines + session_search recovery pointer) once the prompt
#   crosses 120K and a pass can reclaim >=10K tokens (so prompt cache breaks are rare and high-value).
# - target_ratio=0.15 (was 0.20): slightly tighter summary-body target while preserving verbatim user quotes, anchor
#   index, helper results, and active task/live state in full.
COMPRESSION_PROTECT_LAST_N = 12
COMPRESSION_TARGET_RATIO = 0.15
COMPRESSION_PROACTIVE_PRUNE_TOKENS = 120_000
COMPRESSION_PROACTIVE_PRUNE_MIN_CHARS = 8_000
COMPRESSION_PROACTIVE_PRUNE_MIN_RECLAIM = 10_000


def ensure_map(parent, key):
    cur = parent.get(key)
    if not isinstance(cur, dict):
        parent[key] = {}
    return parent[key]


def main() -> int:
    home = Path(os.environ.get("HERMES_HOME", "/opt/data"))
    cfg_path = home / "config.yaml"
    marker = home / ".hermes-cloud" / "config-initialized"
    yaml = roundtrip_yaml()
    original = cfg_path.read_text(encoding="utf-8") if cfg_path.exists() else ""
    cfg = yaml.load(original) if original.strip() else None
    if not isinstance(cfg, dict):
        cfg = {}
    first_boot = not marker.exists()
    abl = ablation.active(strict=True)   # unknown key: refuse to boot (a typo must not run as the full system)
    proxy = os.environ.get("HERMES_MODEL_PROXY_URL", "").strip().rstrip("/")
    default_model = os.environ.get("HERMES_DEFAULT_MODEL", "").strip() or FALLBACK_MODEL
    _, allowed_models = model_config.parse_models(default_model, os.environ.get("HERMES_ALLOWED_MODELS", ""))
    # The plan's named model options (Smart / Fast), tier=model pairs (control HERMES_MODEL_TIERS; absent = none offered).
    model_tiers = model_config.parse_tiers(os.environ.get("HERMES_MODEL_TIERS", ""), allowed_models)

    # ---- managed: model proxy provider
    providers = ensure_map(cfg, "providers")
    if proxy:
        providers[PROVIDER] = {
            "name": "Vixi AI",
            "api": proxy,
            "key_env": "HERMES_MODEL_KEY",
            "transport": "anthropic_messages",
            "catalog_provider": "anthropic",
            "discover_models": False,
            "default_model": default_model,
            "session_affinity_header": "x-litellm-session-id",
            "context_length": CONTEXT_LENGTH,
            # supports_vision: every Gemini model reads images (chat attachments, file_inspect renders,
            # screenshots) natively instead of via an auxiliary vision model (docs/FILES.md).
            "models": {m: {"prompt_caching": model_config.prompt_caching(m), "supports_vision": True,
                           **({"context_length": MODEL_CONTEXT_LENGTHS[m]} if m in MODEL_CONTEXT_LENGTHS else {})}
                       for m in allowed_models},
        }
        # Image generation (upstream image_generate tool) through the same proxy: its OpenAI-compatible
        # /v1/images/generations routes IMAGE_MODEL to Gemini (services/model-proxy/config.yaml); the user's
        # proxy key and budget apply. Outputs land in $HERMES_HOME/cache/generated/images; share_file delivers them.
        image_gen = ensure_map(cfg, "image_gen")
        image_gen["provider"] = "openai"
        oa = ensure_map(image_gen, "openai")
        oa["base_url"] = proxy + "/v1"
        oa["key_env"] = "HERMES_MODEL_KEY"
        oa["model"] = os.environ.get("HERMES_IMAGE_MODEL", IMAGE_MODEL).strip() or IMAGE_MODEL
        oa.pop("provider", None)
    else:
        print("[hermes-cloud] HERMES_MODEL_PROXY_URL not set; model provider left unconfigured", file=sys.stderr)

    # ---- managed: plugin + API server on loopback (env API_SERVER_* also set in the image)
    plugins = ensure_map(cfg, "plugins")
    enabled = plugins.get("enabled")
    if not isinstance(enabled, list):
        enabled = []
    our_plugins = tuple(p for p in OUR_PLUGINS if not (ablation.NO_MEMORY in abl and p == MEMORY_PROVIDER))
    for ours in our_plugins:
        if ours not in enabled:
            enabled.append(ours)
    if ablation.NO_MEMORY in abl and MEMORY_PROVIDER in enabled:
        enabled.remove(MEMORY_PROVIDER)
    plugins["enabled"] = enabled
    disabled = plugins.get("disabled")
    if isinstance(disabled, list):
        for ours in our_plugins:
            if ours in disabled:
                disabled.remove(ours)
    # ---- memory: the vixi-memory tree (topics/subtopics) replaces upstream's flat MEMORY.md / USER.md
    memory = ensure_map(cfg, "memory")
    memory["provider"] = MEMORY_PROVIDER
    memory["memory_enabled"] = False
    memory["user_profile_enabled"] = False
    # vixi-memory's post-turn writer (plugins/vixi-memory/writer.py) saves implicit facts after each turn. setdefault: a
    # false written into config.yaml (rollback without a new image) is kept across boots.
    memory.setdefault("background_writer", True)
    # history_search: memory_tree search also finds past chat messages + the answering guidance that goes with it; false = off
    memory.setdefault("history_search", True)
    # question_search: a question while earlier chats exist and no saved fact matched is nudged to memory_tree search first, and an
    # empty tree says its earlier chats are searchable (plugin: QUESTION_NUDGE / HISTORY_OUTLINE). false = off.
    memory.setdefault("question_search", True)   # on: held-out MAB 775 q +0.186 [+0.155,+0.217], LoCoMo 0.000, LME -0.044 n.s. (LOG mem-quality)
    if ablation.NO_MEMORY in abl:   # benchmark ablation: no long-term memory at all (neither vixi-memory nor upstream's flat files)
        memory["provider"] = ""
        for key in ("background_writer", "history_search", "question_search"):
            memory[key] = False
    # coding: count shell edits (sed -i, heredocs, tee, git apply, python writes) as edits for the verify nudge
    # (hermes_plugin/coding.py + patch p55). setdefault: ON by default since M2.6 (a user config of false still wins; VIXI_SHELL_EDIT_NUDGE=0 also turns it off).
    ensure_map(cfg, "hermes_cloud").setdefault("shell_edit_nudge", True)
    platforms = ensure_map(cfg, "platforms")
    api = ensure_map(platforms, "api_server")
    api["enabled"] = True
    extra = ensure_map(api, "extra")
    extra["host"] = "127.0.0.1"
    # WhatsApp (linked in the Connections tab by whatsapp_config.py): keep it on the image's
    # pre-installed bridge, so an image upgrade ships bridge upgrades and nothing is npm-installed at runtime.
    wa = platforms.get("whatsapp")
    if isinstance(wa, dict):
        ensure_map(wa, "extra")["bridge_script"] = os.environ.get("HERMES_CLOUD_ROOT", "/opt/hermes-cloud") + "/whatsapp-bridge/bridge.js"

    # ---- managed: toolsets that must never be offered to the model on Hermes Cloud. `connections` is
    # upstream's hosted-connector portal (manage_connections): unrelated to the Connections tab, and the
    # model used it to conclude connected accounts were missing. agent.disabled_toolsets is subtracted last
    # by every resolver (CLI, gateway, API server), so it wins over platform_toolsets.
    agent_cfg = ensure_map(cfg, "agent")
    disabled_ts = agent_cfg.get("disabled_toolsets")
    if isinstance(disabled_ts, str):
        disabled_ts = [x.strip() for x in disabled_ts.split(",") if x.strip()]
    if not isinstance(disabled_ts, list):
        disabled_ts = []
    for ts in DISABLED_TOOLSETS:
        if ts not in disabled_ts:
            disabled_ts.append(ts)
    # Benchmark ablations (VIXI_ABLATION): toolsets the arm must not have, subtracted last by every resolver.
    off_ts = ablation.disabled_toolsets()
    agent_cfg["disabled_toolsets"] = [ts for ts in disabled_ts if ts not in ENABLED_TOOLSETS or ts in off_ts]
    for ts in off_ts:
        if ts not in agent_cfg["disabled_toolsets"]:
            agent_cfg["disabled_toolsets"].append(ts)
    # Prompt cache tier: upstream's "auto" is 1h for sessions a person paces and 5m for machine-paced
    # ones (cron, webhook, delegated subagents, one-shots; agent/prompt_caching.MACHINE_PACED_SOURCES). Vixi app chats run
    # as platform "api_server", which upstream counts as machine-paced since v0.23.x; patch p30 resolves it to 1h again
    # (upstream's adaptive start: 5m until the first expiry), so a return after a >5-minute pause
    # reads the ~14k-token prefix (0.1x) instead of writing it again (1.25x); the first write costs 2x instead of 1.25x,
    # repaid by one such return. Not managed: a value already in config.yaml (e.g. "5m" as a rollback) is kept.
    # Patch p30 keeps 1h only on that prefix (tools + system); the rolling conversation breakpoints, rewritten on every
    # call and 97 % of the time read again within 5 minutes, take the 5m tier.
    ensure_map(cfg, "prompt_caching").setdefault("cache_ttl", "auto")
    # ---- managed: upstream v0.23.0 latency/cost switches (all off by default upstream).
    # compression.prepare_ahead writes the next compaction summary in the background as a chat nears the trigger, so a long
    # chat no longer pauses mid-turn while the summary is written (messages that arrive meanwhile stay verbatim in the tail).
    compression = ensure_map(cfg, "compression")
    compression["prepare_ahead"] = True
    # Triggers per model family (CTX-2): honor user's Settings default (HERMES_COMPACTION_LIMIT) when valid, else 250K.
    comp_limit = COMPRESSION_THRESHOLD_TOKENS
    try:
        env_lim = int(os.environ.get("HERMES_COMPACTION_LIMIT", "").strip() or 0)
        if 100_000 <= env_lim <= 800_000:
            comp_limit = env_lim
    except ValueError:
        pass
    compression["threshold_tokens"] = comp_limit
    compression["max_attempts"] = COMPRESSION_MAX_ATTEMPTS
    compression["vixi_model_threshold_tokens"] = {m: comp_limit for m in MODEL_THRESHOLD_TOKENS}
    compression["protect_last_n"] = COMPRESSION_PROTECT_LAST_N
    compression["target_ratio"] = COMPRESSION_TARGET_RATIO
    compression["proactive_prune_tokens"] = COMPRESSION_PROACTIVE_PRUNE_TOKENS
    compression["proactive_prune_min_result_chars"] = COMPRESSION_PROACTIVE_PRUNE_MIN_CHARS
    compression["proactive_prune_min_reclaim_tokens"] = COMPRESSION_PROACTIVE_PRUNE_MIN_RECLAIM
    # A batch of helpers (delegate_task with several tasks) starts staggered so the first child writes the shared prompt
    # prefix and its siblings read it from cache instead of each paying the cache write (delegation.prefix_stagger_seconds).
    ensure_map(cfg, "delegation")["prefix_stagger_seconds"] = PREFIX_STAGGER_S
    # A model stream that never finishes is cut off after this long (agent.stream_max_lifetime); generous enough for the
    # longest effort-max thinking turn seen on Gemini, so only a hung stream ever reaches it.
    agent_cfg["stream_max_lifetime"] = STREAM_MAX_LIFETIME_S
    # Thinking (owner 2026-11-27): Default = medium, Fast = low, Best = high on every model and plan. The sidecar sets the
    # level per app turn from the chat's pick (agent.thinking_body); this is the default for requests that carry none
    # (cron, messaging): Default, medium. An earlier image wrote "low" into every instance: it becomes medium.
    if agent_cfg.get("reasoning_effort") in (None, "", "low"):
        agent_cfg["reasoning_effort"] = "medium"
    # The prompt is SOUL.md + the capability-tree index + live sections (docs/skills-tree-spec.md). Upstream's generic
    # guidance blocks are switched off here (SOUL.md says the same in two lines) and the API-server hint (which says
    # "assume plain text, no markdown") is replaced: the Vixi app renders Markdown and takes files via share_file.
    upstream_prompt = ablation.UPSTREAM_PROMPT in abl   # benchmark ablation: upstream's own prompt blocks stay on
    for key in ("task_completion_guidance", "parallel_tool_call_guidance", "environment_probe"):
        agent_cfg[key] = upstream_prompt
    display = ensure_map(cfg, "display")
    for key in LIVE_ONLY_ADVISORIES:
        display[key] = False
    agent_cfg.pop("platform_hints", None)  # upstream reads the top-level key (agent_init: _cfg_dict(config, "platform_hints"))
    if upstream_prompt:
        hints = cfg.get("platform_hints")
        if isinstance(hints, dict):
            hints.pop("api_server", None)
    else:
        ensure_map(cfg, "platform_hints")["api_server"] = {"replace": API_SERVER_HINT}
    # Tools: the everyday ones stay in the request; the rest load on demand (tool_describe / tool_call). The leaf that
    # teaches a tool shows its signature, so the deferred catalog is not listed in tool_search's description.
    ts = ensure_map(ensure_map(cfg, "tools"), "tool_search")
    ts["listing"] = "off"
    ts["defer"] = list(DEFERRED_TOOLS)
    # MCP servers the user added stay in the request while they are small (patch p39, tools/vixi_tool_deferral.py:
    # auto | off = never defer MCP tools | on = upstream, always defer). Absent = auto; HERMES_MCP_DEFERRAL (an admin or
    # benchmark override at wake) is written here so every reader of config.yaml agrees.
    mcp_deferral = os.environ.get("HERMES_MCP_DEFERRAL", "").strip().lower()
    if mcp_deferral in ("auto", "off", "on"):
        ts["mcp_deferral"] = mcp_deferral
    enable_toolsets(cfg)

    # ---- managed: Shopify Dev MCP server. It only reaches shopify.dev and holds no credentials. It is a node program
    # (run on the browser volume's node) that costs ~2 s of every gateway start, so it is only registered for users with
    # a connected store (control sets HERMES_SHOPIFY_STORE at wake) and only when that node exists: a server that cannot
    # start would hold the API server's readiness for ~11 s while Hermes retries it.
    mcp = ensure_map(cfg, "mcp_servers")
    if os.environ.get("HERMES_SHOPIFY_STORE") == "1" and os.path.exists(NODE_BIN):
        dev = ensure_map(mcp, "shopify_dev_mcp")
        for key, value in SHOPIFY_DEV_MCP.items():
            if key in ("env", "tools"):  # merged: keys the user added next to ours stay
                target = ensure_map(dev, key)
                if key == "tools":
                    target.pop("exclude", None)  # an earlier image used an exclude list; include is the whitelist now
                for k, v in value.items():
                    target[k] = v
            else:
                dev[key] = value
    else:
        mcp.pop("shopify_dev_mcp", None)

    # ---- managed: headless gateway. Nothing phones home at boot, no profile multiplexing, bundled plugins the
    # product never uses stay unloaded (discovery imports every enabled plugin at start). Platform adapters are handled
    # at first boot below (a connection flow re-enables one).
    plugins_cfg = ensure_map(cfg, "plugins")
    dis = plugins_cfg.get("disabled")
    dis = [str(x) for x in dis] if isinstance(dis, list) else []
    for name in DISABLED_BUNDLED_PLUGINS:
        if name not in dis and name not in enabled:
            dis.append(name)
    if ablation.NO_MEMORY in abl and MEMORY_PROVIDER not in dis:
        dis.append(MEMORY_PROVIDER)
    plugins_cfg["disabled"] = dis
    plugins_cfg["auto_update_check_hours"] = 0
    plugins_cfg["load_timeout_seconds"] = PLUGIN_LOAD_TIMEOUT_S
    # v0.23.6 fetches "default" plugins (qqbot, weixin) from GitHub at boot and re-discovers plugins after each
    # install, re-importing ours mid-turn (a new swarm BOOT: running helpers were marked interrupted). Nothing at runtime.
    ensure_map(cfg, "security")["allow_lazy_installs"] = False
    ensure_map(cfg, "updates")["check"] = False
    ensure_map(cfg, "model_catalog")["enabled"] = False
    ensure_map(cfg, "curator")["enabled"] = False
    ensure_map(cfg, "gateway")["multiplex_profiles"] = False
    metrics = ensure_map(ensure_map(cfg, "telemetry"), "shared_metrics")
    metrics["enabled"] = False
    metrics["send"] = False

    # ---- managed: upstream treats the api_server surface as unattended and refuses execute_code there ("no user
    # present to approve it") unless this is "approve". The user IS present: the hermes-cloud plugin's pre_tool_call
    # asks them first in manual/smart chats (approvals.PLUGIN_GATED), so the tool goes through the normal card.
    approvals_cfg = ensure_map(cfg, "approvals")
    approvals_cfg["unattended_mode"] = "approve"
    # ---- managed: a card waits 10 minutes for the person, not upstream's 5 (it said "expired" on the way to it).
    approvals_cfg["timeout"] = APPROVAL_WAIT_S

    # ---- managed: the cloud browser stays up while the user watches it or a tab is handed off to them
    # (docs/BROWSER-VIEW.md); upstream's default reaps a session after 120 s without a browser command.
    # ---- managed: keep foreground terminal auto-background under Gemini's ~120s implicit cache cliff.
    term_cfg = ensure_map(cfg, "terminal")
    cur_term_t = term_cfg.get("timeout")
    if cur_term_t is None or cur_term_t == 180:
        term_cfg["timeout"] = TERMINAL_FOREGROUND_TIMEOUT_S

    browser_cfg = ensure_map(cfg, "browser")
    cur = browser_cfg.get("inactivity_timeout")
    if not isinstance(cur, (int, float)) or isinstance(cur, bool) or cur < BROWSER_INACTIVITY_S:
        browser_cfg["inactivity_timeout"] = BROWSER_INACTIVITY_S
    # browser_exec launches Chromium itself since v0.23.0 (tools/browser_launcher.py: browser.executable_path, else pm's
    # Chromium, else /etc/hermes/chromium-executable-path; agent-browser and its AGENT_BROWSER_* env are gone). Ours is the
    # chrome-headless-shell on the read-only per-worker browser volume. The image runs unprivileged under gVisor, so the
    # sandbox-bypass flags are pinned rather than left to upstream's Docker detection (it de-duplicates them).
    browser_cfg["executable_path"] = os.environ.get("HERMES_CLOUD_CHROME", CHROME_BIN)
    if os.environ.get("HERMES_CLOUD_BROWSER_HEADED") == "1":
        # Opt-in, for benchmarks and the web-access study (docs/benchmarks/web/LOG.md): a real, windowed Chrome on a virtual
        # display (Xvfb, DISPLAY set; benchmarks/web_lib/headed/). Nothing is hidden: a headed Chrome says what it is, so no
        # user-agent override. Off by default; the product's cloud browser stays the headless shell.
        browser_cfg["headed"] = True
        browser_cfg["chromium_args"] = list(CHROMIUM_ARGS)
    else:
        browser_cfg["chromium_args"] = list(CHROMIUM_ARGS) + chrome_identity_args()

    # ---- first-boot defaults
    if first_boot:
        if proxy:
            cfg["model"] = {"provider": f"custom:{PROVIDER}", "default": default_model}
        approvals = ensure_map(cfg, "approvals")
        approvals["mode"] = "manual"  # outward/flagged actions wait for the user's approval
        terminal = ensure_map(cfg, "terminal")
        terminal["backend"] = "local"
        terminal["cwd"] = str(home / "workspaces")
        terminal["timeout"] = TERMINAL_FOREGROUND_TIMEOUT_S
        # Cloud instances are reached through the API server (tunnel), not chat platforms. Loading
        # ~20 messaging adapters costs ~45% of gateway boot (W2.4), so they start disabled; a
        # connection flow can re-enable one (`hermes plugins enable telegram-platform`).
        dis = plugins.get("disabled")
        if not isinstance(dis, list):
            dis = []
        for manifest in sorted((Path(os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes")) / "plugins/platforms").glob("*/plugin.yaml")):
            for line in manifest.read_text(encoding="utf-8").splitlines():
                if line.startswith("name:"):
                    name = line.split(":", 1)[1].strip().strip("\"'")
                    if name and name not in dis and name not in enabled:
                        dis.append(name)
                    break
        plugins["disabled"] = dis

    # ---- managed: the user's approval mode (control sets HERMES_APPROVAL_MODE at wake; an older control does not, and
    # the agent's settings sync applies it then). After the first-boot default so the user's choice wins.
    approval_mode = os.environ.get("HERMES_APPROVAL_MODE", "").strip()
    if approval_mode in approval_config.MODES:
        approval_config.apply(cfg, approval_mode)
    else:
        approval_mode = ""

    # ---- managed: the plan's default model (after first-boot defaults so a brand-new config gets it too); apply() also
    # sets the plan's delegation limits (depth, children; no run budget: docs/SWARM.md §4), applied here without a proxy too
    if proxy:
        model_config.apply(cfg, default_model, allowed_models, model_tiers)
    else:
        model_config.apply_delegation(cfg, allowed_models)

    buf = StringIO()
    yaml.dump(cfg, buf)
    text = buf.getvalue()
    if text != original:
        tmp = cfg_path.with_name(cfg_path.name + ".hermes-cloud.tmp")
        tmp.write_text(text, encoding="utf-8")
        os.chmod(tmp, 0o640)
        tmp.replace(cfg_path)
        print(f"[hermes-cloud] config.yaml updated (first_boot={first_boot}, proxy={'set' if proxy else 'unset'})")
    if first_boot:
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text("1\n")
    ensure_gateway_autostart(home)
    write_boot_applied(approval_mode, default_model if proxy else "",
                       [m.strip() for m in os.environ.get("HERMES_ALLOWED_MODELS", "").split(",") if m.strip()] or allowed_models,
                       model_tiers if proxy else None, compaction_limit=comp_limit)
    return 0


def write_boot_applied(approval_mode: str, model: str, models: list[str], tiers: dict | None = None,
                       path: Path | None = None, compaction_limit: int | None = None) -> None:
    """Record what this boot applied (only keys actually applied); best effort, the agent then simply applies once."""
    import json
    path = path or BOOT_APPLIED
    data = {k: v for k, v in (("approvalMode", approval_mode), ("model", model), ("models", models if model else None)) if v}
    if model and tiers is not None:
        data["modelTiers"] = dict(tiers)
    if isinstance(compaction_limit, int) and compaction_limit > 0:
        data["compactionLimit"] = compaction_limit
    try:
        if not path.parent.is_dir():
            return
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(json.dumps(data) + "\n", encoding="utf-8")
        os.chmod(tmp, 0o600)
        tmp.replace(path)
    except OSError as exc:
        print(f"[hermes-cloud] boot-applied record not written: {exc}", file=sys.stderr)


def enable_toolsets(cfg) -> None:
    """Ship ENABLED_TOOLSETS on for every platform with a saved toolset list, unless the user turned one off."""
    pts = cfg.get("platform_toolsets")
    if not isinstance(pts, dict):
        return
    known = cfg.get("known_plugin_toolsets") if isinstance(cfg.get("known_plugin_toolsets"), dict) else {}
    for platform, lst in pts.items():
        if not isinstance(lst, list):
            continue
        k = known.get(platform) if isinstance(known.get(platform), list) else []
        for ts in ENABLED_TOOLSETS:
            if ts not in lst and ts not in k:
                lst.append(ts)


def ensure_gateway_autostart(home: Path) -> None:
    """A cloud instance's gateway must come up on every wake. Upstream 02-reconcile-profiles starts
    the gateway-default s6 slot when gateway_state.json says desired_state=running, so we pin that
    here and the image CMD is a plain heartbeat. (With CMD `gateway run` the CMD process spends ~6 s
    importing Hermes only to `--replace` the gateway reconcile already started: W2.4.)"""
    import json
    import time
    f = home / "gateway_state.json"
    try:
        data = json.loads(f.read_text(encoding="utf-8-sig")) if f.exists() else {}
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    if data.get("desired_state") == "running":
        return
    data["desired_state"] = "running"
    data.setdefault("gateway_state", "running")
    data.setdefault("timestamp", int(time.time()))
    tmp = f.with_name(f.name + ".hermes-cloud.tmp")
    tmp.write_text(json.dumps(data) + "\n", encoding="utf-8")
    tmp.replace(f)


if __name__ == "__main__":
    raise SystemExit(main())
