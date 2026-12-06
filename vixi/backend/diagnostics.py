"""``hermes debug share --nous`` in Vixi: off, with the local report offered instead.

Upstream's ``--nous`` (and ``/debug nous upload``) uploads the full log bundle to Nous's diagnostics storage,
readable only by Nous staff, so it can never help a Vixi user and would hand their logs to Nous. With
``nousDiagnosticsUpload`` off (``vixi/backend/switches.py``) the command explains that and names the local
alternative upstream already has: ``--local`` prints the same redacted bundle, which the user can save to a
file and attach to a Vixi support request. The default ``hermes debug share`` (an allowlisted summary on a
public paste the user confirms) and ``--local`` are unchanged.

Installed from the end of ``hermes_cli/debug.py`` (vixi/UPSTREAM-EDITS.md).
"""

from __future__ import annotations

import sys
from functools import wraps
from typing import Any, Callable

from vixi.backend.switches import nous_service_on

NOUS_UPLOAD_UNAVAILABLE = (
    "Uploading to Nous diagnostics storage is not available in Vixi: only Nous staff can read those bundles.\n"
    "Nothing was uploaded. To share your full logs with Vixi support, save the report to a file and attach it:\n"
    "\n"
    "  vixi debug share --local > vixi-debug.txt\n"
    "\n"
    "Secrets are redacted, but the file holds your full logs (conversation text, tool output, file paths):\n"
    "read it before you send it. `vixi debug share` uploads only a short public summary (no log text)."
)

FULL_LOGS_HINT = ("If support needs the full logs, run `vixi debug share --local > vixi-debug.txt` "
                  "and attach the file (nothing is uploaded).")

# The sentence of upstream's public-paste privacy notice that sends full logs to Nous, and Vixi's.
_NOTICE_NOUS = ("use\n`hermes debug share --nous` to send them to private Nous storage instead.")
_NOTICE_LOCAL = ("use\n`vixi debug share --local > vixi-debug.txt` to save them to a file instead.")


def upload_on() -> bool:
    return nous_service_on("nousDiagnosticsUpload")


def _refuse() -> None:
    print(NOUS_UPLOAD_UNAVAILABLE, file=sys.stderr)


def _set_copy(module: dict) -> None:
    """Point the module's printed copy at the local report while the switch is off: the hint after a public
    upload (``_FULL_LOGS_HINT``) and the public-paste privacy notice (``_PRIVACY_NOTICE``). Set on each call
    from the ``_UPSTREAM_*`` originals, so the switch is read at run time."""
    module["_FULL_LOGS_HINT"] = full_logs_hint(module["_UPSTREAM_FULL_LOGS_HINT"])
    module["_PRIVACY_NOTICE"] = privacy_notice(module["_UPSTREAM_PRIVACY_NOTICE"])


def without_nous_upload(run_debug_share: Callable[[Any], Any], module: dict) -> Callable[[Any], Any]:
    """Wrap ``run_debug_share``: ``--nous`` (without ``--local``, which upstream lets win) explains and returns."""

    @wraps(run_debug_share)
    def wrapper(args: Any) -> Any:
        _set_copy(module)
        if getattr(args, "nous", False) and not getattr(args, "local", False) and not upload_on():
            return _refuse()
        return run_debug_share(args)

    return wrapper


def with_vixi_usage(run_debug: Callable[[Any], Any], module: dict) -> Callable[[Any], Any]:
    """Wrap ``run_debug``: its usage text (``_DEBUG_USAGE``) drops ``--nous`` while the switch is off."""

    @wraps(run_debug)
    def wrapper(args: Any) -> Any:
        module["_DEBUG_USAGE"] = debug_usage(module["_UPSTREAM_DEBUG_USAGE"])
        return run_debug(args)

    return wrapper


def without_nous_slash(run_debug_slash: Callable[..., Any], module: dict) -> Callable[..., Any]:
    """Wrap ``run_debug_slash``: ``/debug nous [upload]`` explains instead of showing Nous's notice."""

    @wraps(run_debug_slash)
    def wrapper(cmd_original: str = "") -> Any:
        _set_copy(module)
        words = {w.lower() for w in cmd_original.split()[1:]}
        if "nous" in words and "local" not in words and not upload_on():
            return _refuse()
        return run_debug_slash(cmd_original)

    return wrapper


def debug_usage(text: str) -> str:
    """``hermes debug`` usage without the ``--nous`` option."""
    if upload_on():
        return text
    lines = text.split("\n")
    out: list[str] = []
    skipping = False
    for line in lines:
        if line.lstrip().startswith("--nous "):
            skipping = True
            continue
        if skipping and line.startswith("               "):  # the option's continuation line
            continue
        skipping = False
        out.append(line)
    return ("\n".join(out).replace(" (full logs: --nous)", " (full logs: --local)")
            .replace("--nous / --local", "--local"))


def full_logs_hint(text: str) -> str:
    return text if upload_on() else FULL_LOGS_HINT


def privacy_notice(text: str) -> str:
    return text if upload_on() else text.replace(_NOTICE_NOUS, _NOTICE_LOCAL)


def without_nous_help(build_debug_parser: Callable[..., None]) -> Callable[..., None]:
    """Wrap ``build_debug_parser``: ``--nous`` stays parseable (it explains itself) but leaves ``--help``."""

    @wraps(build_debug_parser)
    def wrapper(subparsers: Any, **kwargs: Any) -> None:
        build_debug_parser(subparsers, **kwargs)
        if upload_on():
            return
        import argparse

        debug_parser = subparsers.choices["debug"]
        debug_parser.description = (debug_parser.description or "").split(" to a public paste,")[0] + (
            " to a public paste, or 'hermes debug share --local' to print the full redacted report here.")
        debug_parser.epilog = "\n".join(line for line in (debug_parser.epilog or "").split("\n") if "--nous" not in line)
        sub_action = next(a for a in debug_parser._actions if isinstance(a, argparse._SubParsersAction))
        for choice in sub_action._choices_actions:
            if choice.dest == "share":
                choice.help = (choice.help or "").replace("(full logs: --nous)", "(full logs: --local)")
        share = sub_action.choices["share"]
        for action in share._actions:
            if "--nous" in action.option_strings:
                action.help = argparse.SUPPRESS
            elif action.help and action.help is not argparse.SUPPRESS:
                action.help = (action.help.replace("with --nous / --local", "with --local")
                               .replace("logs sent with --nous or printed", "logs printed"))

    return wrapper


# The messaging gateway's /debug replies (bundled locale catalogs, every language) and the notice it sends:
# while the switch is off they name the local report, in English, instead of `--nous` (a translated
# "run --nous" would point at a command that only explains it is unavailable). Applied where the catalogs
# load (vixi/backend/brand.py ``rebrand_catalog``).
_CATALOG_OVERRIDES = {
    "gateway.debug.full_logs_hint": (
        "This summary has no log lines. If support needs full logs, run `vixi debug share --local > vixi-debug.txt` "
        "on the machine running Vixi and attach the file (nothing is uploaded)."),
    "gateway.debug.nous_refused": (
        "Nothing was uploaded. Uploads to Nous diagnostics storage aren't available in Vixi: run "
        "`vixi debug share --local > vixi-debug.txt` in a terminal and attach the file, or send `/debug upload` "
        "to upload the summary to a public paste."),
}

_GATEWAY_NOTICE_NOUS = ("full logs go only to private storage via "
                        "`hermes debug share --nous` from the CLI.")
_GATEWAY_NOTICE_LOCAL = ("for full logs, run `vixi debug share --local > vixi-debug.txt` on the machine "
                         "running Vixi and attach the file.")
_BANNER_NOUS = "Full redacted logs go only to private storage: hermes debug share --nous]"
_BANNER_LOCAL = "Full redacted logs stay on the machine: vixi debug share --local]"


def catalog_overrides(catalog: dict) -> dict:
    """``catalog`` with the gateway's ``--nous`` hints replaced while the switch is off (keys it lacks stay absent)."""
    if upload_on():
        return catalog
    return {**catalog, **{k: v for k, v in _CATALOG_OVERRIDES.items() if k in catalog}}


def gateway_notice(text: str) -> str:
    """The gateway's /debug privacy notice (read when ``hermes_cli.debug`` loads)."""
    return text if upload_on() else text.replace(_GATEWAY_NOTICE_NOUS, _GATEWAY_NOTICE_LOCAL)


def with_vixi_banner(collect_public_summary: Callable[..., str], module: dict) -> Callable[..., str]:
    """Wrap ``collect_public_summary``: the banner atop the public paste (``PUBLIC_SUMMARY_BANNER``) names the
    local report while the switch is off; set on each call from ``_UPSTREAM_PUBLIC_SUMMARY_BANNER``."""

    @wraps(collect_public_summary)
    def wrapper(*args: Any, **kwargs: Any) -> str:
        upstream = module["_UPSTREAM_PUBLIC_SUMMARY_BANNER"]
        module["PUBLIC_SUMMARY_BANNER"] = upstream if upload_on() else upstream.replace(_BANNER_NOUS, _BANNER_LOCAL)
        return collect_public_summary(*args, **kwargs)

    return wrapper

