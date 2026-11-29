"""See a new ``timezone:`` in config.yaml without a gateway restart (UX-CONN-13).

The sidecar writes the user's zone into config.yaml at runtime (rootfs/opt/hermes-cloud/tz_config.py). Upstream would
not notice until a restart, twice over:

* ``hermes_time._timezone_cache_identity`` keys the zone cache by the config path only. It now also keys it by the
  file's ``st_mtime_ns`` (one ``stat`` per call; ``load_user_config_effective`` already stats it), so an edit
  re-resolves the zone, like the mtime-cached model settings.
* ``gateway/run.py`` bridges ``timezone:`` into ``HERMES_TIMEZONE`` at startup, and the env var wins over the file.
  The bridge now also sets ``VIXI_TIMEZONE_BRIDGED``; ``hermes_time._env_timezone`` ignores an env value that was only
  bridged from config.yaml, so the file stays the live source. An operator-set ``HERMES_TIMEZONE`` still wins.

Upstream PR: "hermes_time: re-resolve the zone when config.yaml changes".
"""
from pathlib import Path

from install import edit, must_contain

TIME = "hermes_time.py"
RUN = "gateway/run.py"
ID_OLD = '''def _timezone_cache_identity() -> tuple[str, str]:
    tz_env = _env_timezone()
    return ("environment", tz_env) if tz_env else ("config", str(get_config_path()))
'''
ID_NEW = '''def _timezone_cache_identity() -> tuple:
    tz_env = _env_timezone()
    if tz_env:
        return ("environment", tz_env)
    # Vixi p06: keyed by mtime so a runtime edit of `timezone:` is seen without a restart.
    p = get_config_path()
    try:
        return ("config", str(p), p.stat().st_mtime_ns)
    except OSError:
        return ("config", str(p), 0)
'''
ENV_OLD = '''    if is_multiplex_active():
        return ""
    return os.getenv("HERMES_TIMEZONE", "").strip()
'''
ENV_NEW = '''    if is_multiplex_active() or os.getenv("VIXI_TIMEZONE_BRIDGED"):  # Vixi p06: bridged from config: read the file
        return ""
    return os.getenv("HERMES_TIMEZONE", "").strip()
'''
RUN_OLD = '''        os.environ["HERMES_TIMEZONE"] = _tz_cfg.strip()
'''
RUN_NEW = '''        os.environ["HERMES_TIMEZONE"] = _tz_cfg.strip()
        os.environ["VIXI_TIMEZONE_BRIDGED"] = "1"  # Vixi p06: config.yaml stays the live source (hermes_time)
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / TIME, (ID_OLD, ID_NEW), (ENV_OLD, ENV_NEW)), edit(root / RUN, (RUN_OLD, RUN_NEW))]


def verify(root: Path) -> None:
    must_contain(root / TIME, 'return ("config", str(p), p.stat().st_mtime_ns)', 'os.getenv("VIXI_TIMEZONE_BRIDGED")')
    must_contain(root / RUN, 'os.environ["VIXI_TIMEZONE_BRIDGED"] = "1"')
