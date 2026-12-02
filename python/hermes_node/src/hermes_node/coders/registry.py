"""Detection, Connect, BYOK keys, run manager and the cheap-model text path for every coder driver.

Never reads or stores a subscription token: Connect runs the tool's own login command; only BYOK API keys are kept,
in the Keychain-backed secretstore, and injected into one child's environment.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from typing import Any

from .acp import AcpAdapter
from .antigravity import AntigravityAdapter
from .base import CoderAdapter, RunSpec
from .claude import ClaudeAdapter
from .codex import CodexAdapter
from .cursor import CursorAdapter
from .gemini import GeminiAdapter, signed_in as gemini_signed_in
from .opencode import OpenCodeAdapter
from hermes_node.userpath import extend_path

extend_path()   # a launch agent's short PATH must still find the person's own `claude`, `opencode`, `cursor-agent`

ADAPTERS: dict[str, type[CoderAdapter]] = {"claude_code": ClaudeAdapter, "codex": CodexAdapter, "opencode": OpenCodeAdapter,
                                           "cursor": CursorAdapter, "antigravity": AntigravityAdapter, "gemini": GeminiAdapter}
BINARY = {"claude_code": "claude", "codex": "codex", "opencode": "opencode", "cursor": "cursor-agent", "antigravity": "agy", "gemini": "gemini"}
# agy and gemini have no login command: their first screen signs in (run in Terminal)
LOGIN_ARGV = {"claude_code": ["auth", "login"], "codex": ["login"], "opencode": ["auth", "login"], "cursor": ["login"], "antigravity": [], "gemini": []}
KEY_ENV = {"claude_code": "ANTHROPIC_API_KEY", "codex": "OPENAI_API_KEY", "opencode": "OPENROUTER_API_KEY", "cursor": "CURSOR_API_KEY", "antigravity": "GEMINI_API_KEY",
           "gemini": "GEMINI_API_KEY"}
ACP_ARGV = {"cursor": ["cursor-agent", "acp"], "opencode": ["opencode", "acp"]}
_VER = re.compile(r"\d+\.\d+(?:\.\d+)?(?:[-+.][0-9A-Za-z.]+)?")
PROBE_S = 15.0


def adapter_for(agent: str, env: dict[str, str] | None = None, extra_path: list[str] | None = None) -> CoderAdapter:
    if agent.startswith("acp:"):
        return AcpAdapter(agent[4:].split(),  name=agent, env=env)
    cls = ADAPTERS.get(agent)
    if cls is None:
        raise KeyError(f"unknown coding agent {agent!r}")
    return cls(env=env)


async def _run(argv: list[str], env: dict[str, str]) -> tuple[int | None, str]:
    try:
        p = await asyncio.create_subprocess_exec(*argv, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
                                                 stderr=asyncio.subprocess.STDOUT, env=env, start_new_session=True)
    except OSError:
        return None, ""
    try:
        out, _ = await asyncio.wait_for(p.communicate(), PROBE_S)
    except asyncio.TimeoutError:
        p.kill()
        await p.wait()
        return None, ""
    return p.returncode, out.decode("utf-8", "replace")


def _connect_info(agent: str, installed: bool) -> dict[str, Any]:
    if agent in LOGIN_ARGV:
        return {"kind": "cli_login", "argv_hint": f"{BINARY[agent]} {' '.join(LOGIN_ARGV[agent])}", "api_key_env": KEY_ENV.get(agent)}
    return {"kind": "api_key" if agent in KEY_ENV else "none", "argv_hint": None, "api_key_env": KEY_ENV.get(agent)}


def _agy_signed_in() -> bool | None:
    """Antigravity keeps its sign-in in the macOS Keychain (service "gemini", account "antigravity"). Asking for the item's
    existence (no -w/-g) never reads the secret and never prompts. None = cannot tell (not macOS)."""
    if sys.platform != "darwin" or not shutil.which("security"):
        return None
    try:
        r = subprocess.run(["security", "find-generic-password", "-s", "gemini", "-a", "antigravity"], stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return None
    return r.returncode == 0


async def detect_all(env: dict[str, str] | None = None) -> dict[str, dict[str, Any]]:
    env = dict(env if env is not None else os.environ)

    async def one(agent: str) -> dict[str, Any]:
        path = shutil.which(BINARY[agent], path=env.get("PATH"))
        info: dict[str, Any] = {"installed": bool(path), "path": path, "version": None, "logged_in": False, "auth_method": None,
                                "connect": _connect_info(agent, bool(path)), "has_key": has_key(agent)}
        if not path:
            return info
        _, v = await _run([path, "--version"], env)
        m = _VER.search(v)
        info["version"] = m.group(0) if m else None
        if agent == "claude_code":
            import json
            code, out = await _run([path, "auth", "status"], env)
            try:
                j = json.loads(out)
                info["logged_in"] = bool(j.get("loggedIn"))
                info["auth_method"] = str(j.get("authMethod") or "")[:40] or None
                if isinstance(j.get("subscriptionType"), str):
                    info["subscription"] = j["subscriptionType"][:40]
            except ValueError:
                info["logged_in"] = code == 0 and "not logged in" not in out.lower()
        elif agent == "codex":
            code, out = await _run([path, "login", "status"], env)
            low = out.lower()
            info["logged_in"] = code == 0 and "not logged in" not in low and "logged in" in low
            if info["logged_in"]:
                info["auth_method"] = "chatgpt" if "chatgpt" in low else "api_key" if "api key" in low else "unknown"
        elif agent == "cursor":
            _, out = await _run([path, "status"], env)
            info["logged_in"] = "logged in" in out.lower() and "not logged in" not in out.lower()
            info["auth_method"] = "cursor" if info["logged_in"] else None
        elif agent == "opencode":
            _, out = await _run([path, "auth", "list"], env)
            rows = [l for l in out.splitlines() if l.strip() and "credentials" not in l.lower()]
            info["logged_in"] = bool(rows)
            info["auth_method"] = "environment" if any("environment" in r for r in rows) else "stored" if rows else None
        elif agent == "gemini":
            info["logged_in"] = gemini_signed_in(env)
            info["auth_method"] = "gemini" if info["logged_in"] else None
        elif agent == "antigravity":
            info["logged_in"] = _agy_signed_in()    # `agy` has no status command: its token is the Keychain item "gemini"/"antigravity"
        if info["has_key"] and not info["logged_in"]:
            info["logged_in"], info["auth_method"] = True, "api_key"
        return info

    agents = list(ADAPTERS)
    res = await asyncio.gather(*(one(a) for a in agents))
    return dict(zip(agents, res))


def coder_caps(detected: dict[str, dict[str, Any]]) -> list[str]:
    return [f"coder.{k}" for k, d in detected.items() if d.get("installed") and d.get("logged_in") is not False]


# ---- BYOK keys (Keychain-backed secretstore; value is base64url so the store's restriction holds)
def _enc(v: str) -> str:
    return base64.urlsafe_b64encode(v.encode()).decode().rstrip("=")       # the Keychain store accepts [A-Za-z0-9_-] only: no "=" padding


def _dec(v: str) -> str:
    return base64.urlsafe_b64decode((v + "=" * (-len(v) % 4)).encode()).decode()


def _acct(agent: str) -> str:
    return f"coder-key-{agent}"


def _store():
    from hermes_node import secretstore
    return secretstore.default_backend()


# Provider env names a BYOK key may be injected as (OpenCode takes any provider: Gemini, OpenRouter, Anthropic, OpenAI).
KEY_ENV_ALLOWED = {"ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "CURSOR_API_KEY"}


def _acct_env(agent: str) -> str:
    return f"coder-keyenv-{agent}"


# Presence marker: which agents have a saved key, no values. The app asks "is a key set?" on every Connections / Settings
# open; answering from the Keychain would read 5 items each time (each one a possible password prompt for a self-signed build).
KEYS_MARKER = "coder-keys.json"


def _marker_path():
    from hermes_node.store import default_home
    return default_home() / KEYS_MARKER


def keys_present() -> dict[str, bool]:
    """{agent: has a saved key} from the marker file only. Never touches the Keychain."""
    from hermes_node.store import read_json
    d = read_json(_marker_path(), {}) or {}
    have = set(d.get("agents") or []) if isinstance(d, dict) else set()
    return {a: a in have for a in KEY_ENV}


def _mark(agent: str, present: bool) -> None:
    from hermes_node.store import write_json_private
    have = {a for a, v in keys_present().items() if v}
    (have.add if present else have.discard)(agent)
    try:
        _marker_path().parent.mkdir(parents=True, exist_ok=True)
        write_json_private(_marker_path(), {"agents": sorted(have)})
    except OSError:
        pass


def set_key(agent: str, key: str, env_name: str | None = None) -> bool:
    if agent not in KEY_ENV or not key.strip():
        return False
    if env_name is not None and env_name not in KEY_ENV_ALLOWED:
        return False
    b = _store()
    if b is None:
        return False
    b.set(_acct(agent), _enc(key.strip()))
    if env_name and env_name != KEY_ENV[agent]:
        b.set(_acct_env(agent), _enc(env_name))
    else:
        b.delete(_acct_env(agent))
    _mark(agent, True)
    return True


def clear_key(agent: str) -> None:
    b = _store()
    if b is not None:
        b.delete(_acct(agent))
        b.delete(_acct_env(agent))
    _mark(agent, False)


def key_env_name(agent: str) -> str:
    try:
        b = _store()
        v = b.get(_acct_env(agent)) if b is not None else None
        name = _dec(v) if v else None
    except Exception:  # noqa: BLE001
        name = None
    return name if name in KEY_ENV_ALLOWED else KEY_ENV[agent]


def get_key(agent: str) -> str | None:
    try:
        b = _store()
        v = b.get(_acct(agent)) if b is not None else None
        return _dec(v) if v else None
    except Exception:  # noqa: BLE001
        return None


def has_key(agent: str) -> bool:
    """Marker only (no Keychain read). The key itself is read by get_key() when a run needs it."""
    return keys_present().get(agent, False)


# Logins that ask questions (OpenCode: which provider) need a terminal: they fail without a tty ("Pass an integration ID...").
TERMINAL_LOGIN = {"opencode", "antigravity", "gemini"}


async def open_terminal_login(exe: str, argv: list[str], env: dict[str, str] | None = None) -> None:
    """Open Terminal.app on this Mac running the tool's own login. Raises OSError where that is not possible."""
    if sys.platform != "darwin" or not shutil.which("osascript"):
        raise OSError(f"Open a terminal and run: {os.path.basename(exe)} {' '.join(argv)}")
    cmd = " ".join(__import__("shlex").quote(x) for x in [exe, *argv])
    script = 'tell application "Terminal" to do script "%s"' % cmd.replace("\\", "\\\\").replace('"', '\\"')
    p = await asyncio.create_subprocess_exec("osascript", "-e", script, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL,
                                             stderr=asyncio.subprocess.DEVNULL, env=env, start_new_session=True)
    asyncio.ensure_future(p.wait())


# ---- Connect: the tool's own login. We never see the token.
_URL = re.compile(r"https?://[^\s\x1b\"'<>]+")
_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
LOGIN_WAIT_S = 300.0      # a login nobody finishes is ended after this


def login_command(agent: str, path: str | None = None) -> str:
    """The command a person types in Terminal to sign in (agy has no login subcommand: its first screen asks)."""
    return " ".join([os.path.basename(path or BINARY.get(agent, agent)), *LOGIN_ARGV.get(agent, [])])


async def connect(agent: str, env: dict[str, str] | None = None) -> dict[str, Any]:
    """Start the tool's own sign-in. Browser tools (Claude Code, Codex, Cursor): the tool opens the browser itself; we keep its first
    seconds of output only to hand the person the link ("url") in case no browser window appeared. Tools that ask questions (OpenCode)
    or only sign in on their first screen (Antigravity) open in Terminal. Always answers at once: {started, method, message, url?, command?}."""
    agent = agent.replace("-", "_")
    env = dict(env if env is not None else os.environ)
    path = shutil.which(BINARY.get(agent, ""), path=env.get("PATH")) if agent in BINARY else None
    if not path:
        return {"started": False, "error": f"{agent} is not installed on this computer."}
    if agent not in LOGIN_ARGV:
        return {"started": False, "error": "This agent signs in on its own; open it once, or paste an API key."}
    cmd = login_command(agent, path)
    if agent in TERMINAL_LOGIN:
        try:
            await open_terminal_login(path, LOGIN_ARGV[agent], env)
        except OSError as e:
            return {"started": False, "error": f"{e} Or add an API key for {agent} in Settings.", "command": cmd}
        return {"started": True, "method": "terminal", "command": cmd, "message": "Sign in in the Terminal window that opened."}
    import tempfile
    with tempfile.TemporaryFile() as log:                    # the tool's own words, read for a few seconds, then dropped
        p = await asyncio.create_subprocess_exec(path, *LOGIN_ARGV[agent], stdin=asyncio.subprocess.DEVNULL, stdout=log, stderr=log,
                                                 env=env, start_new_session=True)
        url, deadline = None, time.monotonic() + 6.0
        while time.monotonic() < deadline and p.returncode is None and not url:
            await asyncio.sleep(0.25)
            log.seek(0)
            m = _URL.search(_ANSI.sub("", log.read(8192).decode("utf-8", "replace")))
            url = m.group(0).rstrip(".,)") if m else None
        if p.returncode not in (None, 0):
            return {"started": False, "error": f"{os.path.basename(path)} could not start its sign-in.", "command": cmd}

    async def reap() -> None:
        try:
            await asyncio.wait_for(p.wait(), LOGIN_WAIT_S)
        except asyncio.TimeoutError:
            try:
                p.kill()
            except ProcessLookupError:
                pass
    asyncio.ensure_future(reap())
    return {"started": True, "method": "browser", "url": url, "command": cmd, "message": "Finish signing in in the browser window that opened."}


def key_for(agent: str) -> tuple[dict[str, str], str | None]:
    """The saved BYOK key as {env name: value} for one child's environment, and its usage label. ({}, None) when none."""
    if agent not in KEY_ENV or not (k := get_key(agent)):
        return {}, None
    env_name = key_env_name(agent)
    extra = {env_name: k}
    if env_name == "GOOGLE_GENERATIVE_AI_API_KEY":   # the AI SDK google provider; GEMINI_API_KEY is what other tools read
        extra.setdefault("GEMINI_API_KEY", k)
    return extra, f"{agent}-{env_name.split('_')[0].lower()}"


# ---- Run manager (in-memory runs: coder.steer and runs started before coder.durable; new runs use coders/durable.py)
class CoderRuns:
    def __init__(self, env: dict[str, str] | None = None):
        self.env = env
        self.runs: dict[str, CoderAdapter] = {}
        self.steers: dict[str, str] = {}

    async def run(self, args: dict[str, Any], emit) -> dict[str, Any]:
        agent = str(args.get("agent") or "")
        ad = adapter_for(agent, self.env)
        extra, key_label = key_for(agent) if args.get("use_key") else ({}, None)
        real_emit = emit

        async def emit(ev: dict[str, Any]) -> None:       # noqa: F811 - BYOK runs are counted by Vixi (the tool's own meter does not see them)
            if key_label and ev.get("type") == "usage":
                try:
                    from hermes_node import usage_meter
                    usage_meter.record(agent, ev, project=os.path.basename(str(args.get("cwd") or "")) or None, key_label=key_label)
                except Exception:  # noqa: BLE001
                    pass
            r = real_emit(ev)
            if asyncio.iscoroutine(r):
                await r
        spec = RunSpec(prompt=str(args.get("prompt") or ""), cwd=str(args.get("cwd") or os.getcwd()), model=args.get("model"),
                       mode=str(args.get("mode") or "accept_edits"), session_id=args.get("session_id"), env_extra=extra)
        self.runs[ad.run_id] = ad
        rid, first = ad.run_id, True
        try:
            while True:
                steer: dict[str, str] = {}
                self.steers.pop(rid, None)

                async def wrapped(ev: dict[str, Any], _first: bool = first) -> None:
                    # a steer ends this process on purpose: its run.finished / a resumed run's run.started are not shown
                    if ev.get("type") == "run.finished" and rid in self.steers:
                        return
                    if ev.get("type") == "run.started" and not _first:
                        return
                    r = emit(ev)
                    if asyncio.iscoroutine(r):
                        await r
                res = await ad.run(spec, wrapped)
                text = self.steers.pop(rid, None)
                if not text or not (ad.session_id or spec.session_id):
                    return res
                # `coder.steer`: no coding agent here takes input mid-run, so the user's words become the next turn of the same
                # session (cancel + resume with the message), under the same run id
                nxt = adapter_for(agent, self.env)
                nxt.run_id, first = rid, False
                spec = RunSpec(prompt=text, cwd=spec.cwd, model=spec.model, mode=spec.mode, session_id=ad.session_id or spec.session_id,
                               env_extra=spec.env_extra)
                ad = nxt
                self.runs[rid] = ad
        finally:
            self.runs.pop(rid, None)
            self.steers.pop(rid, None)

    async def steer(self, run_id: str, text: str) -> bool:
        ad = self.runs.get(run_id)
        if not ad or not text.strip():
            return False
        self.steers[run_id] = text.strip()[:8000]
        await ad.cancel()
        return True

    def approve(self, run_id: str, approval_id: str, decision: str, message: str = "") -> bool:
        ad = self.runs.get(run_id)
        return bool(ad and ad.resolve(approval_id, decision, message))

    async def cancel(self, run_id: str) -> bool:
        ad = self.runs.get(run_id)
        if ad:
            await ad.cancel()
        return bool(ad)


# ---- cheap-model path: titles and commit messages. Vixi's own model (Gemini), never the user's coding-agent subscriptions.
CHEAP_MODEL = "gemini-3.8-flash"
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
GEMINI_KEY_NAME = "GEMINI_API_KEY_VIXI"


def gemini_key(env: dict[str, str] | None = None) -> str | None:
    """DEV OVERRIDE only (needs VIXI_DEV_GEMINI=1): $GEMINI_API_KEY_VIXI, else the macOS Keychain item of that name.
    A customer's Mac has neither and the owner's key never ships in a client: production goes through control (below)."""
    if (env or os.environ).get("VIXI_DEV_GEMINI") != "1":
        return None
    k = ((env or os.environ).get(GEMINI_KEY_NAME) or "").strip()
    if k:
        return k
    if sys.platform == "darwin" and shutil.which("security"):
        try:
            r = subprocess.run(["security", "find-generic-password", "-s", GEMINI_KEY_NAME, "-w"],
                               capture_output=True, text=True, timeout=10)
            return r.stdout.strip() or None if r.returncode == 0 else None
        except (OSError, subprocess.SubprocessError):
            return None
    return None


def _gemini_call(key: str, prompt: str, model: str = CHEAP_MODEL, timeout: float = 30) -> str:
    body = json.dumps({"contents": [{"role": "user", "parts": [{"text": prompt}]}],
                       "generationConfig": {"maxOutputTokens": 512, "temperature": 0.2}}).encode()
    req = urllib.request.Request(GEMINI_URL.format(model=model), data=body, method="POST",
                                 headers={"Content-Type": "application/json", "x-goog-api-key": key})
    with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 - fixed https URL
        data = json.loads(r.read())
    parts = (((data.get("candidates") or [{}])[0].get("content") or {}).get("parts")) or []
    return "".join(str(p.get("text") or "") for p in parts if not p.get("thought")).strip()


# Set by the node at start (cli.py): `async (kind, text) -> str | None` that asks control's POST /v1/assist/text with the
# signed-in computer's token; control calls gemini-3.8-flash on the user's own model key and budget.
_ASSIST: Any = None


def set_assist(fn: Any) -> None:
    global _ASSIST
    _ASSIST = fn


def control_assist(api_url: str, access_token: Any) -> Any:
    async def call(kind: str, text: str) -> str | None:
        import httpx
        tok = await access_token()
        async with httpx.AsyncClient(timeout=35) as c:
            r = await c.post(api_url.rstrip("/") + "/v1/assist/text", json={"kind": kind, "text": text[:6000]},
                             headers={"authorization": f"Bearer {tok}"})
        r.raise_for_status()
        return str(r.json().get("text") or "").strip() or None
    return call


def heuristic(kind: str, text: str) -> str:
    if kind == "commit":
        files = re.findall(r"^\+\+\+ b/(.+)$", text, re.M) or re.findall(r"^diff --git a/(\S+)", text, re.M)
        return f"Update {', '.join(files[:3])}{' and more' if len(files) > 3 else ''}" if files else "Update files"
    first = re.sub(r"\s+", " ", text.strip().splitlines()[0] if text.strip() else "New chat")
    return first[:60]


async def cheap_text(kind: str, text: str, detected: dict[str, dict[str, Any]] | None = None, env: dict[str, str] | None = None) -> dict[str, Any]:
    """A short title or commit message from gemini-3.8-flash, else a local heuristic (never blocks a chat).
    `detected` is kept for the caller's signature; the user's coding agents are no longer used for this."""
    ask = ("Write a git commit message: one imperative line under 72 characters, no quotes, no prefix. Output only the line.\n\nDiff:\n" if kind == "commit"
           else "Write a 3 to 6 word title for this request. Output only the title, no quotes.\n\nRequest:\n") + text[:6000]
    if _ASSIST is not None:
        try:
            t = await _ASSIST(kind, text)
            if t:
                return {"text": t[:100 if kind == "commit" else 60], "agent": "vixi", "model": CHEAP_MODEL, "heuristic": False}
        except Exception:  # noqa: BLE001 - offline, signed out, old control without the route: heuristic
            pass
    key = gemini_key(env)
    for _attempt in range(2 if key else 0):  # one retry: the API sometimes returns an empty or 5xx answer
        try:
            out = await asyncio.to_thread(_gemini_call, key, ask)
            t = [ln.strip().strip('"').strip() for ln in out.strip().splitlines()[0:1]]
            if t and t[0]:
                return {"text": t[0][:100 if kind == "commit" else 60], "agent": "vixi", "model": CHEAP_MODEL, "heuristic": False}
        except Exception:  # noqa: BLE001 - offline, bad key, quota: the heuristic answers
            pass
    return {"text": heuristic(kind, text), "agent": None, "model": None, "heuristic": True}
