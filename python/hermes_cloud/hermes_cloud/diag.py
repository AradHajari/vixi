"""Boot self-check: does the model key reach the process that needs it?

An instance that boots without HERMES_MODEL_KEY looks healthy and then answers every message with "LiteLLM Virtual Key
expected, received no-key-required". One line at agent start says where the key is (and is not): the agent's own
environment, the gateway's, the volume's ``.env`` and the provider block of ``config.yaml``. Names and lengths only,
never a value.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

KEY = "HERMES_MODEL_KEY"


def _env_len(blob: bytes, name: str) -> int | None:
    for item in blob.split(b"\0"):
        if item.startswith(name.encode() + b"="):
            return len(item) - len(name) - 1
    return None


def _gateway_pids(proc: Path) -> list[int]:
    out = []
    try:
        for d in proc.iterdir():
            if d.name.isdigit():
                try:
                    cmd = (d / "cmdline").read_bytes().replace(b"\0", b" ").decode("utf-8", "replace")
                except OSError:
                    continue
                if "gateway" in cmd and "hermes" in cmd and "python" in cmd:
                    out.append(int(d.name))
    except OSError:
        pass
    return out


def model_key_report(home: Path, *, env: dict[str, str] | None = None, proc: Path = Path("/proc")) -> str:
    env = os.environ if env is None else env
    parts = [f"agent env {KEY}: {len(env.get(KEY, ''))} chars"]
    gw = []
    for pid in _gateway_pids(proc)[:3]:
        try:
            n = _env_len((proc / str(pid) / "environ").read_bytes(), KEY)
        except PermissionError:  # the gateway is non-dumpable (image launcher): its environment is closed, as intended
            gw.append(f"pid {pid}: environment not readable (hardened)")
            continue
        except OSError:
            n = None
        gw.append(f"pid {pid}: {'unreadable' if n is None and not (proc / str(pid) / 'environ').exists() else ('absent' if n is None else f'{n} chars')}")
    parts.append("gateway " + (", ".join(gw) if gw else "process not found"))
    try:
        names = sorted(set(re.findall(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=", (home / ".env").read_text(encoding="utf-8", errors="replace"), re.M)))
        parts.append(f".env names: {','.join(n for n in names if 'KEY' in n or 'TOKEN' in n or 'ANTHROPIC' in n or 'MODEL' in n) or 'none of interest'}")
    except OSError:
        parts.append(".env: none")
    try:
        cfg = (home / "config.yaml").read_text(encoding="utf-8", errors="replace").splitlines()

        def block(name: str, limit: int) -> str:
            out, on = [], False
            for line in cfg:
                if re.match(rf"^{name}:\s*$", line):
                    on = True
                    continue
                if on and line and not line[0].isspace() and not line.startswith("#"):
                    break
                if on and line.strip() and not line.lstrip().startswith("#"):
                    out.append(line.strip())
            return "; ".join(out[:limit]) or "none"
        parts.append("config model: " + block("model", 8))
        parts.append("config providers: " + re.sub(r"(?i)(api_key|token|secret)\s*:\s*\S+", r"\1: <hidden>", block("providers", 14)))
    except OSError:
        parts.append("config.yaml: none")
    # Upstream only trusts the process env for secrets when it believes it runs its OWN profile; a leftover profile marker
    # (an `active_profile` file or a profiles/ directory) makes it think it serves another one.
    marks = []
    for base in {home, Path.home(), Path(env.get("HOME", "/nonexistent"))}:
        for rel in ("active_profile", ".hermes/active_profile", "profiles", ".hermes/profiles"):
            q = base / rel
            try:
                if q.exists():
                    marks.append(f"{q} ({', '.join(sorted(x.name for x in q.iterdir())[:6]) if q.is_dir() else q.read_text(errors='replace').strip()[:30]})")
            except OSError:
                pass
    parts.append("profile markers: " + ("; ".join(sorted(marks)) if marks else "none") + f" | HERMES_HOME={env.get('HERMES_HOME', '')} HOME={env.get('HOME', '')}")
    return " | ".join(parts)
