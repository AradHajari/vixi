"""End to end: a Vixi Cloud agent runs terminal and file tools on the owner's paired computer.

Real: ``hermes gateway run`` configured like the cloud agent (the webapp at a public URL behind the
sign-in gate, the ``vixi-cloud`` plugin with its owner-only ``vixi`` provider), upstream's sign-in,
ws-ticket and ``/api/ws`` path the desktop's remote connection uses, ``client.capabilities {device}``,
the device bridge, the tool registry dispatch of ``device="user"`` calls, the ``device`` terminal
backend, and the agent's ``/api/plugins/vixi-cloud/machines``.

Stand-ins: the model (scripted, OpenAI-compatible; a user message ``PAIRED-E2E <tool> <arg>`` makes it
call that tool with ``device="user"``, then answer ``RESULT: <tool output>``), the accounts service's
OIDC issuer (discovery, JWKS, an authorize step that signs in whichever account the test picks, token),
and the Vixi desktop app's Electron side (:class:`Desktop`: it declares this machine, parks every
``device.authorize`` as the consent card would and answers it, and runs ``device.exec`` with bash, as
``apps/desktop/electron/user-device/executor.ts`` does).

Scenario: a stranger's account is refused; the owner signs in; the desktop declares its computer
(Ask every time) and shows as online; a terminal call and a read_file call each ask first and then
run on "the owner's computer"; after the desktop disconnects, the same chat's next call gets the
"not connected" error in Vixi copy, and the computer shows as offline with its last-seen time.

Opt in (it starts a gateway): ``HERMES_RUN_E2E=1 scripts/run_tests.sh
vixi/plugins/vixi_cloud/tests/test_paired_computer_e2e.py`` (``VIXI_PAIRED_E2E=1`` with pytest directly).
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.parse import parse_qs, urlencode, urlparse

import pytest

_OPTED_IN = os.environ.get("HERMES_RUN_E2E") == "1" or bool(os.environ.get("VIXI_PAIRED_E2E"))
pytestmark = pytest.mark.skipif(not _OPTED_IN, reason="set HERMES_RUN_E2E=1 (starts a gateway)")

REPO = Path(__file__).resolve().parents[4]
PLUGIN_DIR = REPO / "vixi" / "plugins" / "vixi_cloud"
OWNER = "usr_paired_owner"
STRANGER = "usr_someone_else"
CLIENT_ID = "vixi-agent"
PUBLIC_HOST = "brave-otter.agents.vixi.test"  # not loopback: engages the sign-in gate, as in the cloud
BOOT_S = 180.0
TURN_S = 120.0
DEVICE_ID = "e2edevice" + uuid.uuid4().hex[:8]


# ---- stand-ins ---------------------------------------------------------------------------------

def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Issuer:
    """The accounts service's OIDC side: whoever ``account`` names is signed in at /authorize."""

    def __init__(self) -> None:
        import jwt
        from cryptography.hazmat.primitives.asymmetric import rsa

        self._jwt = jwt
        self.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(self.key.public_key()))
        self.jwks = {"keys": [{**jwk, "kid": "e2e", "use": "sig", "alg": "RS256"}]}
        self.account = OWNER
        self.codes: dict[str, dict[str, str]] = {}
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self.httpd.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def _id_token(self, sub: str, nonce: str) -> str:
        now = int(time.time())
        claims = {"iss": self.url, "aud": CLIENT_ID, "sub": sub, "iat": now, "exp": now + 900,
                  "email": f"{sub}@example.com", "name": "E2E Person", **({"nonce": nonce} if nonce else {})}
        return self._jwt.encode(claims, self.key, algorithm="RS256", headers={"kid": "e2e"})

    def _handler(self) -> type[BaseHTTPRequestHandler]:
        issuer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:
                return

            def _json(self, body: Any, status: int = 200) -> None:
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self) -> None:
                url = urlparse(self.path)
                q = {k: v[0] for k, v in parse_qs(url.query).items()}
                if url.path == "/.well-known/openid-configuration":
                    self._json({"issuer": issuer.url, "authorization_endpoint": issuer.url + "/authorize",
                                "token_endpoint": issuer.url + "/token", "jwks_uri": issuer.url + "/jwks",
                                "token_endpoint_auth_methods_supported": ["none"],
                                "id_token_signing_alg_values_supported": ["RS256"]})
                elif url.path == "/jwks":
                    self._json(issuer.jwks)
                elif url.path == "/authorize":
                    code = uuid.uuid4().hex
                    issuer.codes[code] = {"sub": issuer.account, "nonce": q.get("nonce", "")}
                    target = q["redirect_uri"] + "?" + urlencode({"code": code, "state": q.get("state", "")})
                    self.send_response(302)
                    self.send_header("Location", target)
                    self.end_headers()
                else:
                    self._json({}, 404)

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                form = {k: v[0] for k, v in parse_qs(self.rfile.read(length).decode()).items()}
                grant = issuer.codes.pop(form.get("code", ""), None)
                if urlparse(self.path).path != "/token" or grant is None:
                    self._json({"error": "invalid_grant"}, 400)
                    return
                self._json({"access_token": uuid.uuid4().hex, "token_type": "Bearer", "expires_in": 900,
                            "refresh_token": uuid.uuid4().hex, "id_token": issuer._id_token(grant["sub"], grant["nonce"])})

        return Handler

    def stop(self) -> None:
        self.httpd.shutdown()


def _model_responder(record: dict[str, Any]):
    from tests.fakes.fake_llm_provider import Text, ToolCall

    messages = record["body"].get("messages") or []
    last_user = max((i for i, m in enumerate(messages) if m.get("role") == "user"), default=-1)
    content = messages[last_user].get("content") if last_user >= 0 else ""
    text = content if isinstance(content, str) else " ".join(
        str(p.get("text") or "") for p in content or [] if isinstance(p, dict))
    marker = text.find("PAIRED-E2E ")
    if marker < 0:
        return Text("ok")
    results = [m for m in messages[last_user + 1:] if m.get("role") == "tool"]
    if results:
        out = results[-1].get("content")
        return Text("RESULT: " + (out if isinstance(out, str) else json.dumps(out)))
    parts = text[marker:].split(" ", 2)
    tool, arg = parts[1], (parts[2] if len(parts) > 2 else "")
    offered = {t.get("function", {}).get("name"): t.get("function", {}) for t in record["body"].get("tools") or []}
    if "device" not in json.dumps(offered.get(tool, {}).get("parameters", {})):
        return Text(f"NO_DEVICE_PARAM on {tool}")
    args = {"command": arg} if tool == "terminal" else {"path": arg}
    return ToolCall(tool, {**args, "device": "user"})


class Desktop:
    """The Vixi desktop app on the owner's computer, on its remote connection to the agent."""

    def __init__(self, url: str, ticket: str, host: str, workdir: Path, *, declare: bool) -> None:
        from websockets.sync.client import connect

        self.ws = connect(url + "?" + urlencode({"ticket": ticket}), additional_headers={"Host": host},
                          open_timeout=60, max_size=None, ping_interval=None, close_timeout=2)
        self.workdir = workdir
        self.frames: list[dict] = []
        self.consent_cards: list[dict] = []
        self.execs: list[dict] = []
        self._cond = threading.Condition()
        self._next = 0
        threading.Thread(target=self._read, daemon=True).start()
        self.wait_for(lambda f: (f.get("params") or {}).get("type") == "gateway.ready", "gateway.ready")
        self.capabilities = self.call("client.capabilities", server_requests=True)
        if declare:
            self.declared = self.call("client.capabilities", device=self.descriptor())

    def descriptor(self) -> dict[str, Any]:
        temp = self.workdir / "tmp"
        temp.mkdir(exist_ok=True)
        return {"device_id": DEVICE_ID, "mode": "ask", "os": "macos" if sys.platform == "darwin" else "linux",
                "os_version": "E2E OS 1.0", "arch": "arm64", "hostname": "owners-laptop", "username": "owner",
                "home": str(self.workdir), "shell": "bash", "shell_available": True, "cwd": str(self.workdir),
                "temp_dir": str(temp), "computer_use": False, "app_version": "0.0.0-e2e"}

    def _read(self) -> None:
        while True:
            try:
                raw = self.ws.recv()
            except Exception:
                return
            for line in str(raw).splitlines():
                if not line.strip():
                    continue
                frame = json.loads(line)
                with self._cond:
                    self.frames.append(frame)
                    self._cond.notify_all()
                if str(frame.get("method", "")).startswith("device."):
                    threading.Thread(target=self._answer, args=(frame,), daemon=True).start()

    def _answer(self, frame: dict) -> None:
        method, params = frame["method"], frame.get("params") or {}
        if method == "device.authorize":  # the consent card: the owner presses "Allow once"
            self.consent_cards.append(params)
            result: dict[str, Any] = {"grant": "g-" + uuid.uuid4().hex, "scope": "once"}
        elif method == "device.exec":
            self.execs.append(params)
            argv = ["bash", "-lc" if params.get("login") else "-c", params["command"]]
            proc = subprocess.run(argv, cwd=params.get("cwd") or None, input=params.get("stdin"), text=True, check=False,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=params.get("timeout_s") or 60,
                                  env={k: v for k, v in os.environ.items() if not k.endswith("_API_KEY")})
            result = {"output": proc.stdout, "exit_code": proc.returncode, "truncated": False}
        elif method == "device.release":
            result = {"released": True}
        else:
            result = {"cancelled": False}
        self.ws.send(json.dumps({"jsonrpc": "2.0", "id": frame["id"], "result": result}))

    def wait_for(self, pred: Callable[[dict], bool], what: str, since: int = 0) -> dict:
        def first() -> Optional[dict]:
            return next((f for f in self.frames[since:] if pred(f)), None)
        with self._cond:
            frame = self._cond.wait_for(first, timeout=TURN_S)
        if frame is None:
            raise AssertionError(f"timed out waiting for {what}; last frames: {self.frames[-5:]}")
        return frame

    def call(self, method: str, **params: Any) -> dict:
        self._next += 1
        rid = self._next
        self.ws.send(json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params}))
        reply = self.wait_for(lambda f: f.get("id") == rid and "method" not in f, f"{method} reply")
        assert "result" in reply, f"{method}: {reply}"
        return reply["result"]

    def turn(self, sid: str, text: str) -> str:
        since = len(self.frames)
        self.call("prompt.submit", session_id=sid, text=text, input_id=uuid.uuid4().hex)
        done = self.wait_for(lambda f: f.get("method") == "event" and (f.get("params") or {}).get("session_id") == sid
                             and f["params"].get("type") in {"message.complete", "error"}, text, since)
        return json.dumps(done["params"].get("payload") or done["params"])

    def close(self) -> None:
        try:
            self.ws.close()
        except OSError:
            pass


# ---- the agent ---------------------------------------------------------------------------------

class Agent:
    """``hermes gateway run`` in a throwaway home, configured as the cloud image's configure.py does."""

    def __init__(self, root: Path, model_url: str, issuer_url: str) -> None:
        self.port = _free_port()
        self.host = f"{PUBLIC_HOST}:{self.port}"
        self.origin = f"http://127.0.0.1:{self.port}"
        home = root / "home"
        self.hermes_home = home / ".hermes"
        (self.hermes_home / "plugins").mkdir(parents=True)
        shutil.copytree(PLUGIN_DIR, self.hermes_home / "plugins" / "vixi-cloud",
                        ignore=shutil.ignore_patterns("tests", "__pycache__"))
        (self.hermes_home / "config.yaml").write_text(
            "model:\n  provider: custom\n  base_url: " + model_url + "\n  default: e2e-model\n  context_length: 128000\n"
            "agent:\n  api_max_retries: 0\n  auto_recovery_cycles: 0\n  max_turns: 6\n"
            "compression:\n  enabled: false\nmemory:\n  memory_enabled: false\n  user_profile_enabled: false\n"
            "updates:\n  check: false\nauxiliary:\n  title_generation:\n    enabled: false\n"
            f"webapp:\n  enabled: true\n  host: 127.0.0.1\n  port: {self.port}\n  public_url: http://{self.host}\n"
            "plugins:\n  enabled:\n  - vixi-cloud\n", encoding="utf-8")
        (self.hermes_home / ".env").write_text("OPENAI_API_KEY=sk-fake-e2e\n", encoding="utf-8")
        env = {k: v for k, v in os.environ.items()
               if not (k.endswith(("_API_KEY", "_TOKEN", "_SECRET")) or k.startswith(("HERMES_", "VIXI_", "OPENAI")))}
        env.update({"HOME": str(home), "HERMES_HOME": str(self.hermes_home), "OPENAI_API_KEY": "sk-fake-e2e",
                    "PYTHONPATH": str(REPO), "PYTHONUNBUFFERED": "1", "HERMES_STATE_DB_GUARD_BYPASS": "1",
                    "HERMES_GATEWAY_LOCK_DIR": str(root / "locks"), "HERMES_GATEWAY_MAX_STARTS": "0",
                    "VIXI_OIDC_ISSUER": issuer_url, "VIXI_OIDC_CLIENT_ID": CLIENT_ID, "VIXI_OWNER_SUB": OWNER,
                    "TERMINAL_ENV": "local", "NO_COLOR": "1"})
        self.log = root / "gateway.log"
        self._out = open(self.log, "wb")
        self.proc = subprocess.Popen([sys.executable, "-m", "hermes_cli.main", "gateway", "run", "--quiet"],
                                     cwd=str(home), env=env, stdin=subprocess.DEVNULL, stdout=self._out,
                                     stderr=subprocess.STDOUT)

    def http(self, method: str, path: str, *, cookies: dict[str, str] | None = None, **kw: Any):
        import httpx
        headers = {"Host": self.host, **kw.pop("headers", {})}
        if cookies:
            headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in cookies.items())
        return httpx.request(method, self.origin + path, headers=headers, follow_redirects=False, timeout=30, **kw)

    def wait_ready(self) -> None:
        deadline = time.monotonic() + BOOT_S
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                raise AssertionError(f"gateway exited rc={self.proc.returncode}\n{self.tail()}")
            try:
                if self.http("GET", "/api/auth/providers").status_code == 200:
                    return
            except Exception:
                pass
            time.sleep(0.5)
        raise AssertionError(f"the webapp never answered\n{self.tail()}")

    def sign_in(self, issuer: Issuer, account: str) -> tuple[int, dict[str, str]]:
        """The browser sign-in the desktop's remote connection runs: /auth/login → issuer → /auth/callback."""
        issuer.account = account
        jar: dict[str, str] = {}

        def keep(resp) -> None:
            for name, value in resp.cookies.items():
                jar[name] = value
        start = self.http("GET", "/auth/login?provider=vixi")
        keep(start)
        assert start.status_code in (302, 303, 307), f"/auth/login: {start.status_code} {start.text[:500]}"
        import httpx
        back = httpx.get(start.headers["location"], follow_redirects=False, timeout=30)
        callback = urlparse(back.headers["location"])
        done = self.http("GET", f"{callback.path}?{callback.query}", cookies=jar)
        keep(done)
        return done.status_code, jar

    def ticket(self, jar: dict[str, str]) -> str:
        resp = self.http("POST", "/api/auth/ws-ticket", cookies=jar, headers={"Origin": f"http://{self.host}"})
        assert resp.status_code == 200, f"ws-ticket: {resp.status_code} {resp.text[:500]}"
        return resp.json()["ticket"]

    def tail(self) -> str:
        return self.log.read_text(errors="replace")[-6000:]

    def stop(self) -> None:
        if self.proc.poll() is None:
            self.proc.send_signal(signal.SIGTERM)
            try:
                self.proc.wait(timeout=60)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=10)
        self._out.close()


@pytest.fixture(scope="module")
def run(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    from tests.fakes.fake_llm_provider import FakeLLMServer

    root = tmp_path_factory.mktemp("paired")
    work = root / "owners-computer"
    work.mkdir()
    secret = work / "notes.txt"
    secret.write_text("only-on-the-owners-computer-" + uuid.uuid4().hex[:6] + "\n", encoding="utf-8")
    model, issuer = FakeLLMServer(_model_responder), Issuer()
    model.start()
    agent = Agent(root, model.base_url, issuer.url)
    facts: dict[str, Any] = {"secret": secret.read_text().strip(), "work": str(work)}
    desktops: list[Desktop] = []
    try:
        agent.wait_ready()
        ws_url = agent.origin.replace("http:", "ws:") + "/api/ws"

        # A stranger's Vixi account never gets a session on this agent.
        status, jar = agent.sign_in(issuer, STRANGER)
        facts["stranger"] = {"status": status, "ticket": agent.http("POST", "/api/auth/ws-ticket", cookies=jar,
                                                                    headers={"Origin": f"http://{agent.host}"}).status_code}
        # The owner signs in, and the desktop declares this computer (Ask every time).
        status, jar = agent.sign_in(issuer, OWNER)
        facts["owner_sign_in"] = status
        desktop = Desktop(ws_url, agent.ticket(jar), agent.host, work, declare=True)
        desktops.append(desktop)
        facts["capabilities"] = desktop.capabilities
        facts["machines_online"] = agent.http("GET", "/api/plugins/vixi-cloud/machines", cookies=jar).json()

        sid = desktop.call("session.create", request_id="paired-e2e", source="cli")["session_id"]
        facts["terminal"] = desktop.turn(sid, "PAIRED-E2E terminal echo ran-on=$(pwd)")
        facts["read_file"] = desktop.turn(sid, f"PAIRED-E2E read_file {secret}")
        facts["consent_cards"] = list(desktop.consent_cards)
        facts["execs"] = len(desktop.execs)

        # The desktop app quits. A web viewer of the same chat asks for the owner's computer again.
        desktop.close()
        time.sleep(1.0)
        viewer = Desktop(ws_url, agent.ticket(jar), agent.host, work, declare=False)
        desktops.append(viewer)
        viewer.call("session.resume", session_id=sid)
        facts["offline"] = viewer.turn(sid, "PAIRED-E2E terminal echo should-not-run")
        facts["cards_after_offline"] = len(desktop.consent_cards)
        facts["execs_after_offline"] = len(desktop.execs)
        facts["machines_offline"] = agent.http("GET", "/api/plugins/vixi-cloud/machines", cookies=jar).json()
        facts["machines_signed_out"] = agent.http("GET", "/api/plugins/vixi-cloud/machines").status_code
        if os.environ.get("VIXI_PAIRED_E2E_FACTS"):  # a record of the run for a person to read
            Path(os.environ["VIXI_PAIRED_E2E_FACTS"]).write_text(json.dumps(facts, indent=2), encoding="utf-8")
        yield facts
    except BaseException:
        print(agent.tail())
        raise
    finally:
        for d in desktops:
            d.close()
        agent.stop()
        model.stop()
        issuer.stop()


def test_only_the_owner_gets_in(run) -> None:
    assert run["stranger"]["ticket"] in (401, 403), run["stranger"]
    assert run["owner_sign_in"] in (302, 303, 307), run["owner_sign_in"]


def test_the_desktop_declares_its_computer_and_shows_online(run) -> None:
    assert run["capabilities"].get("device_bridge") is True, run["capabilities"]
    [machine] = run["machines_online"]["machines"]
    assert machine["device_id"] == DEVICE_ID and machine["online"] is True, machine
    assert machine["name"] == "owners-laptop" and machine["execution"] == "ask", machine
    assert "home" not in machine and "username" not in machine, machine


def test_terminal_and_read_file_run_on_the_owners_computer_after_consent(run) -> None:
    assert f"ran-on={run['work']}" in run["terminal"], run["terminal"]
    assert run["secret"] in run["read_file"], run["read_file"]
    cards = run["consent_cards"]
    assert [c["tool"] for c in cards] == ["terminal", "read_file"], cards
    assert cards[0]["summary"].startswith("Run a command") and cards[0]["device_id"] == DEVICE_ID, cards[0]
    assert run["execs"] >= 2


def test_offline_computer_gets_a_clear_vixi_error_and_shows_offline(run) -> None:
    text = run["offline"]
    assert "not connected" in text and "Vixi app" in text, text
    assert not re.search(r"\bHermes\b|\bNous\b", text), text
    assert run["cards_after_offline"] == len(run["consent_cards"]), "an offline computer was asked anyway"
    assert run["execs_after_offline"] == run["execs"], "a command ran on an offline computer"
    [machine] = run["machines_offline"]["machines"]
    assert machine["online"] is False and machine["last_seen"], machine
    assert run["machines_signed_out"] in (401, 403), run["machines_signed_out"]
