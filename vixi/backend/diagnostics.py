"""Private diagnostics uploads in Vixi: upstream's ``--nous`` flow, sent to Vixi instead of Nous.

Upstream's ``hermes debug share --nous``, ``/debug nous upload`` and the desktop's "Send diagnostics"
(``diagnostics.share_nous``) gzip a force-redacted bundle (full logs, system info) and upload it to Nous's
diagnostics storage, readable only by Nous staff. ``nousDiagnosticsUpload`` (``vixi/backend/switches.py``)
picks where that goes:

- ``"vixi"`` (shipped): the same bundle goes to Vixi (``POST /api/diagnostics/upload-url`` on the Vixi API host,
  vixi/cloud/accounts ``src/lib/diagnostics.ts``), authenticated as this cloud agent or the signed-in Vixi
  account, into private storage only Vixi staff read, deleted after 30 days. ``--vixi`` and ``/debug vixi``
  name it (``--nous`` still works); every notice says what Vixi keeps and for how long.
- ``False``: nothing is uploaded; the commands name ``--local`` (print the bundle) instead.
- ``True``: upstream's Nous upload, unchanged.

``HERMES_DIAGNOSTICS_BASE_URL`` (upstream's override) still sends the bundle wherever it names, as upstream.
The default ``hermes debug share`` (an allowlisted public summary the user confirms) and ``--local`` are
unchanged. Installed from the module ends of ``hermes_cli/{debug,debug_summary,diagnostics_upload}.py`` and
``hermes_cli/subcommands/debug.py`` (vixi/UPSTREAM-EDITS.md).
"""

from __future__ import annotations

import json
import os
import sys
from functools import wraps
from typing import Any, Callable, Literal

from vixi.backend import vixi_api
from vixi.backend.switches import nous_service_on, vixi_service_on

Mode = Literal["nous", "vixi", "off"]

RETENTION_DAYS = 30
SUPPORT_URL = "https://tavix.dev/support"


def mode() -> Mode:
    if nous_service_on("nousDiagnosticsUpload"):
        return "nous"
    return "vixi" if vixi_service_on("nousDiagnosticsUpload") else "off"


def upload_on() -> bool:
    return mode() != "off"


# ── copy ───────────────────────────────────────────────────────────────────────────────────────────

VIXI_PRIVACY_NOTICE = f"""\
⚠️  --vixi: This uploads your debug bundle to Vixi's private diagnostics storage,
    NOT a public paste service. The following is included:
  • System info (OS, Python/Vixi version, provider, which API keys are
    configured — NOT the actual keys)
  • Full agent.log, gateway.log, and desktop.log (up to 512 KB each — likely
    contains conversation content, tool outputs, and file paths), plus
    update.log and desktop-update-handoff.log when present

  • Secrets are redacted on this machine before anything is sent.
  • The bundle is tied to your Vixi account and viewable only by Vixi staff.
  • It is NOT a public paste — there is no public URL to the contents.
  • It is deleted after {RETENTION_DAYS} days.
"""

NOUS_UPLOAD_UNAVAILABLE = (
    "Uploading to Nous diagnostics storage is not available in Vixi: only Nous staff can read those bundles.\n"
    "Nothing was uploaded. To share your full logs with Vixi support, save the report to a file and attach it:\n"
    "\n"
    "  vixi debug share --local > vixi-debug.txt\n"
    "\n"
    "Secrets are redacted, but the file holds your full logs (conversation text, tool output, file paths):\n"
    "read it before you send it. `vixi debug share` uploads only a short public summary (no log text)."
)

# Per mode, the replacement for each upstream sentence that names the private upload (None: upstream's).
_FULL_LOGS_HINT = {
    "vixi": "If support needs the full logs, run `vixi debug share --vixi` (private Vixi storage, not a public paste).",
    "off": "If support needs the full logs, run `vixi debug share --local > vixi-debug.txt` "
           "and attach the file (nothing is uploaded).",
}
_NOTICE_NOUS = "use\n`hermes debug share --nous` to send them to private Nous storage instead."
_NOTICE = {
    "vixi": "use\n`vixi debug share --vixi` to send them to private Vixi storage instead.",
    "off": "use\n`vixi debug share --local > vixi-debug.txt` to save them to a file instead.",
}
_GATEWAY_NOTICE_NOUS = "full logs go only to private storage via `hermes debug share --nous` from the CLI."
_GATEWAY_NOTICE = {
    "vixi": "full logs go only to private Vixi storage via `vixi debug share --vixi` from the CLI.",
    "off": "for full logs, run `vixi debug share --local > vixi-debug.txt` on the machine running Vixi "
           "and attach the file.",
}
_BANNER_NOUS = "Full redacted logs go only to private storage: hermes debug share --nous]"
_BANNER = {
    "vixi": "Full redacted logs go only to private Vixi storage: vixi debug share --vixi]",
    "off": "Full redacted logs stay on the machine: vixi debug share --local]",
}
# The messaging gateway's /debug replies (bundled locale catalogs, every language): Vixi's English text, since a
# translated "run --nous" would name the wrong command. Applied where the catalogs load (vixi/backend/brand.py).
_CATALOG_OVERRIDES = {
    "vixi": {
        "gateway.debug.full_logs_hint": (
            "This summary has no log lines. If support needs full logs, run `vixi debug share --vixi` from the CLI "
            "(private Vixi storage, deleted after 30 days)."),
        "gateway.debug.nous_refused": (
            "Nothing was uploaded. Private uploads aren't available from chat: run `vixi debug share --vixi` in a "
            "terminal, or use Send diagnostics in the Vixi app. `/debug upload` uploads the summary to a public "
            "paste instead."),
    },
    "off": {
        "gateway.debug.full_logs_hint": (
            "This summary has no log lines. If support needs full logs, run `vixi debug share --local > "
            "vixi-debug.txt` on the machine running Vixi and attach the file (nothing is uploaded)."),
        "gateway.debug.nous_refused": (
            "Nothing was uploaded. Uploads to Nous diagnostics storage aren't available in Vixi: run "
            "`vixi debug share --local > vixi-debug.txt` in a terminal and attach the file, or send `/debug upload` "
            "to upload the summary to a public paste."),
    },
}


def full_logs_hint(text: str) -> str:
    return _FULL_LOGS_HINT.get(mode(), text)


def privacy_notice(text: str) -> str:
    m = mode()
    return text if m == "nous" else text.replace(_NOTICE_NOUS, _NOTICE[m])


def gateway_notice(text: str) -> str:
    """The gateway's /debug privacy notice (read when ``hermes_cli.debug`` loads)."""
    m = mode()
    return text if m == "nous" else text.replace(_GATEWAY_NOTICE_NOUS, _GATEWAY_NOTICE[m])


def catalog_overrides(catalog: dict) -> dict:
    """``catalog`` with the gateway's ``--nous`` hints replaced (keys it lacks stay absent)."""
    overrides = _CATALOG_OVERRIDES.get(mode())
    if not overrides:
        return catalog
    return {**catalog, **{k: v for k, v in overrides.items() if k in catalog}}


def debug_usage(text: str) -> str:
    """``hermes debug`` usage: ``--vixi`` in place of ``--nous``, or no private upload at all."""
    m = mode()
    if m == "nous":
        return text
    lines = text.split("\n")
    out: list[str] = []
    skipping = False
    for line in lines:
        if line.lstrip().startswith("--nous "):
            skipping = True
            if m == "vixi":
                out.append(f"  --vixi       Upload to private Vixi storage (staff-only, deleted after {RETENTION_DAYS} days)")
                out.append("               instead of a public paste")
            continue
        if skipping and line.startswith("               "):  # the option's continuation line
            continue
        skipping = False
        out.append(line)
    flag = "--vixi" if m == "vixi" else "--local"
    return ("\n".join(out).replace(" (full logs: --nous)", f" (full logs: {flag})")
            .replace("--nous / --local", "--vixi / --local" if m == "vixi" else "--local"))


def _set_copy(module: dict) -> None:
    """Point the module's printed copy at the current mode (set on each call from the ``_UPSTREAM_*`` originals,
    so the switch is read at run time)."""
    module["_FULL_LOGS_HINT"] = full_logs_hint(module["_UPSTREAM_FULL_LOGS_HINT"])
    module["_PRIVACY_NOTICE"] = privacy_notice(module["_UPSTREAM_PRIVACY_NOTICE"])
    module["_NOUS_PRIVACY_NOTICE"] = (VIXI_PRIVACY_NOTICE if mode() == "vixi"
                                      else module["_UPSTREAM_NOUS_PRIVACY_NOTICE"])


def _refuse() -> None:
    print(NOUS_UPLOAD_UNAVAILABLE, file=sys.stderr)


# ── the CLI and slash commands ─────────────────────────────────────────────────────────────────────

def without_nous_upload(run_debug_share: Callable[[Any], Any], module: dict) -> Callable[[Any], Any]:
    """Wrap ``run_debug_share``: switched off, ``--nous`` (without ``--local``, which upstream lets win) explains
    and returns."""

    @wraps(run_debug_share)
    def wrapper(args: Any) -> Any:
        _set_copy(module)
        if getattr(args, "nous", False) and not getattr(args, "local", False) and not upload_on():
            return _refuse()
        return run_debug_share(args)

    return wrapper


def with_vixi_usage(run_debug: Callable[[Any], Any], module: dict) -> Callable[[Any], Any]:
    """Wrap ``run_debug``: its usage text (``_DEBUG_USAGE``) follows the mode."""

    @wraps(run_debug)
    def wrapper(args: Any) -> Any:
        module["_DEBUG_USAGE"] = debug_usage(module["_UPSTREAM_DEBUG_USAGE"])
        return run_debug(args)

    return wrapper


def without_nous_slash(run_debug_slash: Callable[..., Any], module: dict) -> Callable[..., Any]:
    """Wrap ``run_debug_slash``: ``/debug vixi [upload]`` is upstream's ``/debug nous [upload]``; switched off,
    either explains instead of showing a notice."""

    @wraps(run_debug_slash)
    def wrapper(cmd_original: str = "") -> Any:
        _set_copy(module)
        parts = cmd_original.split()
        words = {w.lower() for w in parts[1:]}
        private = bool(words & {"nous", "vixi"})
        if private and "local" not in words and not upload_on():
            return _refuse()
        if mode() == "vixi" and private:
            if "local" not in words and ("upload" not in words or words - {"upload", "nous", "vixi"}):
                print(VIXI_PRIVACY_NOTICE)
                print("Nothing was uploaded. Run `/debug vixi upload` to upload, "
                      "or `/debug local` to view the report without uploading.")
                return None
            cmd_original = " ".join(parts[:1] + ["nous" if w.lower() == "vixi" else w for w in parts[1:]])
        return run_debug_slash(cmd_original)

    return wrapper


def vixi_share(run_share_nous: Callable[..., None], module: dict) -> Callable[..., None]:
    """Wrap ``_run_debug_share_nous``: in Vixi mode, the same collection and upload with Vixi's notice and result."""

    @wraps(run_share_nous)
    def wrapper(args: Any, *, log_lines: int, redact: bool) -> None:
        if mode() != "vixi" or (os.environ.get("HERMES_DIAGNOSTICS_BASE_URL") or "").strip():
            return run_share_nous(args, log_lines=log_lines, redact=redact)
        from hermes_cli.debug_redaction import redact_debug_support_text
        from hermes_cli.diagnostics_upload import share_to_nous

        print(VIXI_PRIVACY_NOTICE)
        if not module["_confirm_upload"](args):
            return None
        if not redact:
            print("⚠️  --no-redact is set: secrets in your logs will NOT be redacted before upload.\n")
        print("Collecting debug report...")
        module["_best_effort_sweep_expired_pastes"]()
        bundle = module["collect_share_bundle"](log_lines=log_lines, redact=redact)
        print("Uploading to Vixi diagnostics storage...")
        try:
            res = share_to_nous(module["build_nous_bundle"](bundle, redact=redact))
        except vixi_api.NotSignedIn as exc:
            print(f"\nNothing was uploaded. {exc}\n"
                  "Or run `vixi debug share --local > vixi-debug.txt` and attach the file instead.", file=sys.stderr)
            sys.exit(1)
        except Exception as exc:  # health: allow BLE001 -- the CLI's last stop, as upstream's _run_debug_share_nous: print the redacted failure and exit 1
            print(f"\nVixi upload failed: {redact_debug_support_text(exc)}\n\n"
                  "Run `vixi debug share --local > vixi-debug.txt` to save the report to a file instead, "
                  "or `vixi debug share` to upload the public summary.\n", file=sys.stderr)
            sys.exit(1)
        print("\nDebug bundle sent to Vixi (private):")
        print(f"  Report ID  {res.get('id', '?')}")
        expires_at = res.get("expiresAt") or res.get("expires_at")
        print(f"\n⏱  Deleted on {expires_at[:10]} ({RETENTION_DAYS}-day retention)." if isinstance(expires_at, str)
              else f"\n⏱  Deleted after {RETENTION_DAYS} days.")
        print("\nQuote the report ID in your support request so the team can open it:\n"
              f"  Vixi support  {SUPPORT_URL}")
        return None

    return wrapper


def without_nous_help(build_debug_parser: Callable[..., None]) -> Callable[..., None]:
    """Wrap ``build_debug_parser``: ``--vixi`` (same flag as ``--nous``, which stays parseable but leaves
    ``--help``), or with the switch off no private upload in the help at all."""

    @wraps(build_debug_parser)
    def wrapper(subparsers: Any, **kwargs: Any) -> None:
        build_debug_parser(subparsers, **kwargs)
        m = mode()
        if m == "nous":
            return
        import argparse

        flag = "--vixi" if m == "vixi" else "--local"
        debug_parser = subparsers.choices["debug"]
        tail = (" to a public paste, or 'vixi debug share --vixi' to send full redacted logs to private Vixi "
                "storage." if m == "vixi" else
                " to a public paste, or 'hermes debug share --local' to print the full redacted report here.")
        debug_parser.description = (debug_parser.description or "").split(" to a public paste,")[0] + tail
        epilog = [line for line in (debug_parser.epilog or "").split("\n") if "--nous" not in line]
        if m == "vixi":
            at = next((i for i, line in enumerate(epilog) if "debug delete" in line), len(epilog))
            epilog.insert(at, "    hermes debug share --vixi       Upload full redacted logs to private Vixi storage")
        debug_parser.epilog = "\n".join(epilog)
        sub_action = next((a for a in debug_parser._actions if isinstance(a, argparse._SubParsersAction)), None)
        if sub_action is None:
            return
        for choice in sub_action._choices_actions:
            if choice.dest == "share":
                choice.help = (choice.help or "").replace("(full logs: --nous)", f"(full logs: {flag})")
        share = sub_action.choices.get("share")
        if share is None:
            return
        for action in share._actions:
            if "--nous" in action.option_strings:
                if m == "vixi" and "--vixi" not in share._option_string_actions:
                    share.add_argument("--vixi", dest="nous", action="store_true", help=(
                        "Upload the debug bundle to private Vixi storage instead of a public paste service: tied "
                        "to your Vixi account, viewable only by Vixi staff, deleted after "
                        f"{RETENTION_DAYS} days. Still force-redacts secrets unless --no-redact is also passed."))
                action.help = argparse.SUPPRESS
            elif action.help and action.help is not argparse.SUPPRESS:
                action.help = (action.help.replace("with --nous / --local", f"with {flag}" if m == "off" else "with --vixi / --local")
                               .replace("logs sent with --nous or printed", "logs sent with --vixi or printed" if m == "vixi" else "logs printed"))

    return wrapper


def with_vixi_banner(collect_public_summary: Callable[..., str], module: dict) -> Callable[..., str]:
    """Wrap ``collect_public_summary``: the banner atop the public paste (``PUBLIC_SUMMARY_BANNER``) names the
    mode's private path; set on each call from ``_UPSTREAM_PUBLIC_SUMMARY_BANNER``."""

    @wraps(collect_public_summary)
    def wrapper(*args: Any, **kwargs: Any) -> str:
        upstream = module["_UPSTREAM_PUBLIC_SUMMARY_BANNER"]
        m = mode()
        module["PUBLIC_SUMMARY_BANNER"] = upstream if m == "nous" else upstream.replace(_BANNER_NOUS, _BANNER[m])
        return collect_public_summary(*args, **kwargs)

    return wrapper


# ── the upload client ──────────────────────────────────────────────────────────────────────────────

def vixi_upload_url(request_upload_url: Callable[..., dict], module: dict) -> Callable[..., dict]:
    """Wrap ``diagnostics_upload.request_upload_url``: in Vixi mode (and without upstream's
    ``HERMES_DIAGNOSTICS_BASE_URL`` override) ask the Vixi API, as this agent or the signed-in account."""

    @wraps(request_upload_url)
    def wrapper(content_type: str = "application/gzip", size_bytes: int | None = None) -> dict:
        if mode() != "vixi" or (os.environ.get("HERMES_DIAGNOSTICS_BASE_URL") or "").strip():
            return request_upload_url(content_type=content_type, size_bytes=size_bytes)
        from hermes_cli.debug_redaction import redact_debug_support_text

        payload: dict = {"contentType": content_type}
        if size_bytes is not None:
            payload["sizeBytes"] = int(size_bytes)
        headers = {"Content-Type": "application/json", "Accept": "application/json",
                   "Authorization": f"Bearer {vixi_api.bearer()}"}
        body = module["_urlopen_checked"](
            f"{vixi_api.api_url()}/api/diagnostics/upload-url", json.dumps(payload).encode("utf-8"), "POST", headers,
            timeout=module["_REQUEST_TIMEOUT"], what="Vixi diagnostics upload-url request").decode("utf-8")
        try:
            result = json.loads(body)
        except ValueError as exc:
            raise RuntimeError("Vixi diagnostics upload-url returned non-JSON: "
                               f"{redact_debug_support_text(body, max_chars=200)}") from exc
        if not isinstance(result, dict) or not result.get("uploadUrl"):
            raise RuntimeError("Vixi diagnostics upload-url response missing 'uploadUrl'")
        return result

    return wrapper
