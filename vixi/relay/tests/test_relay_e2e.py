"""End to end: a Vixi Cloud agent container uses this machine's Chrome and (dry-run) computer through the relay.

Real: the agent image (``vixi/agent``, as the provisioner runs it), its gateway, upstream's browser and
computer-use tools, approvals and API server, the relay on both sides, and a headless Chromium on this
machine. Stand-ins (``e2e_stubs``): the model (scripted, OpenAI-compatible) and the one Vixi API call the
relay makes (``GET /api/me``), served over TLS from a throwaway CA the agent trusts like the dev stack's.

The page the agent opens is served on this machine's loopback, which the container cannot reach itself:
its title coming back proves the agent drove this machine's Chrome.

Opt in (it starts a container): ``VIXI_RELAY_E2E=1 scripts/run_tests.sh vixi/relay/tests/test_relay_e2e.py``.
``VIXI_RELAY_E2E_IMAGE`` picks the image (default ``vixi/agent:relay-e2e``; build it with
``docker build -f vixi/cloud/images/agent/Dockerfile -t vixi/agent:relay-e2e .``), ``VIXI_RELAY_E2E_CHROME``
the Chromium binary (default: the one upstream's package manager installed).
"""

from __future__ import annotations

import json
import os
import secrets
import shutil
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(not os.environ.get("VIXI_RELAY_E2E") or shutil.which("docker") is None,
                                reason="set VIXI_RELAY_E2E=1 (needs Docker and the agent image)")

IMAGE = os.environ.get("VIXI_RELAY_E2E_IMAGE", "vixi/agent:relay-e2e")
OWNER = "usr_relay_owner"
TOKEN = "relay-e2e-" + secrets.token_hex(8)
API_KEY = "relay-e2e-api-key"

# Runs inside the agent container: one chat turn through the API server (streamed), answering any approval
# request with argv[2] ("once" or "deny"). Prints {"content", "approvals", "responses"}.
CHAT = r'''
import json, sys, urllib.request, urllib.error
prompt, answer = sys.argv[1], sys.argv[2]
base, H = "http://127.0.0.1:8642", {"Authorization": "Bearer API_KEY", "Content-Type": "application/json"}
body = {"model": "hermes-agent", "stream": True, "messages": [{"role": "user", "content": prompt}]}
req = urllib.request.Request(base + "/v1/chat/completions", data=json.dumps(body).encode(), headers=H)
content, approvals, responses, event = "", [], [], None
with urllib.request.urlopen(req, timeout=300) as resp:
    for raw in resp:
        line = raw.decode("utf-8", "replace").rstrip("\r\n")
        if not line:
            event = None
            continue
        if line.startswith("event:"):
            event = line[6:].strip()
            continue
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if data == "[DONE]":
            break
        obj = json.loads(data)
        if event == "approval.request":
            approvals.append(obj)
            reply = {"choice": answer}
            for key in ("request_id", "execution_generation"):
                if key in obj:
                    reply[key] = obj[key]
            run_id = obj.get("run_id") or obj.get("id")
            ar = urllib.request.Request(base + "/v1/runs/" + run_id + "/approval", data=json.dumps(reply).encode(), headers=H)
            try:
                responses.append(json.loads(urllib.request.urlopen(ar, timeout=30).read() or b"{}"))
            except urllib.error.HTTPError as exc:
                responses.append({"status": exc.code, "body": exc.read().decode()})
            continue
        for choice in obj.get("choices") or []:
            content += (choice.get("delta") or {}).get("content") or ""
print(json.dumps({"content": content, "approvals": approvals, "responses": responses}))
'''.replace("API_KEY", API_KEY)


def _docker(*args: str, check: bool = True, timeout: float = 120) -> str:
    out = subprocess.run(["docker", *args], capture_output=True, text=True, timeout=timeout, check=False)
    if check and out.returncode != 0:
        raise RuntimeError(f"docker {' '.join(args[:3])}… failed: {out.stderr.strip()[-2000:]}")
    return out.stdout


def _chrome_binary() -> str:
    explicit = os.environ.get("VIXI_RELAY_E2E_CHROME")
    if explicit:
        return explicit
    from browser.launcher import _resolve_executable
    found = _resolve_executable()
    if not found:
        pytest.skip("no Chromium: run `vixi pm install chromium` or set VIXI_RELAY_E2E_CHROME")
    return found


@pytest.fixture(scope="module")
def chrome():
    """A headless Chromium on this machine with a DevTools port (the owner's Chrome)."""
    profile = tempfile.mkdtemp(prefix="vixi-relay-e2e-chrome-")
    proc = subprocess.Popen([
        _chrome_binary(), "--headless=new", "--remote-debugging-port=0", f"--user-data-dir={profile}",
        "--no-first-run", "--no-default-browser-check", "--disable-gpu",
        "--use-mock-keychain", "--password-store=basic", "about:blank",  # never the macOS keychain
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    port_file = Path(profile) / "DevToolsActivePort"
    deadline = time.time() + 30
    while time.time() < deadline and not port_file.exists():
        time.sleep(0.2)
    assert port_file.exists(), "Chromium did not open a DevTools port"
    port = int(port_file.read_text().splitlines()[0])
    yield f"http://127.0.0.1:{port}"
    proc.terminate()
    try:
        proc.wait(10)
    except subprocess.TimeoutExpired:
        proc.kill()
    shutil.rmtree(profile, ignore_errors=True)


@pytest.fixture(scope="module")
def stack(tmp_path_factory):
    from vixi.relay.tests.e2e_stubs import AccountsStub, PageServer, ScriptedModel, make_tls

    work = tmp_path_factory.mktemp("relay-e2e")
    tls = make_tls(work / "tls")
    model = ScriptedModel().start()
    accounts = AccountsStub(owner=OWNER, token=TOKEN, tls=tls).start()
    title = f"Vixi relay e2e {secrets.token_hex(4)}"
    page = PageServer(title).start()

    name = f"vixi-relay-e2e-{secrets.token_hex(4)}"
    volume = f"{name}-data"
    # The test's turns go through the API server, whose upstream toolset leaves computer_use out (the
    # webapp's chat has it); give that surface the full toolset and keep tools eager so the scripted model
    # sees computer_use without a tool search. The page is on this machine's loopback, a private address:
    # let the browser open it (upstream's SSRF guard refuses private addresses on any browser it cannot
    # treat as local, the owner's included).
    _docker("volume", "create", volume)
    _docker("run", "--rm", "-v", f"{volume}:/opt/data", "--entrypoint", "sh", IMAGE, "-c",
            "printf '%s' \"$0\" > /opt/data/config.yaml",
            "platform_toolsets:\n  api_server: [hermes-cli]\ntools:\n  tool_search:\n    enabled: 'off'\n"
            "browser:\n  allow_private_urls: true\n")
    accounts_url = f"https://host.docker.internal:{accounts.port}"
    env = {
        "VIXI_OIDC_ISSUER": f"{accounts_url}/api/auth", "VIXI_OIDC_CLIENT_ID": "vixi-agent", "VIXI_OWNER_SUB": OWNER,
        "VIXI_PUBLIC_URL": "https://relay-e2e.agents.localhost:8443", "VIXI_API_URL": accounts_url,
        "VIXI_INSTANCE_TOKEN": "instance-token", "VIXI_MODEL_BASE_URL": f"http://host.docker.internal:{model.port}/v1",
        "VIXI_MODEL_API_KEY": "sk-relay-e2e", "VIXI_DEFAULT_MODEL": "claude-sonnet-5-5",
        "VIXI_MODELS": "claude-sonnet-5-5", "VIXI_PLAN": "pro", "VIXI_WEBAPP_PORT": "9120",
        "VIXI_TRUSTED_PROXY_CIDR": "172.16.0.0/12", "API_SERVER_ENABLED": "true", "API_SERVER_KEY": API_KEY,
    }
    args = ["run", "-d", "--name", name, "--add-host", "host.docker.internal:host-gateway", "-p", "127.0.0.1::9120",
            "-v", f"{volume}:/opt/data", "-v", f"{tls['ca']}:/etc/vixi/ca.pem:ro",
            "--cap-drop", "NET_RAW", "--cap-drop", "MKNOD", "--security-opt", "no-new-privileges:true"]
    for key, value in env.items():
        args += ["-e", f"{key}={value}"]
    _docker(*args, IMAGE, "gateway", "run")
    try:
        port = int(_docker("port", name, "9120/tcp").strip().rsplit(":", 1)[1])
        agent_url = f"http://127.0.0.1:{port}"
        deadline = time.time() + 240
        while True:
            try:
                with urllib.request.urlopen(agent_url + "/api/health", timeout=3) as resp:
                    if json.load(resp).get("ok"):
                        break
            except Exception:
                pass
            if time.time() > deadline:
                raise RuntimeError("agent never became healthy:\n" + _docker("logs", "--tail", "80", name, check=False))
            time.sleep(2)
        # The API server listens on the gateway's own loopback; wait for it too.
        deadline = time.time() + 120
        while _docker("exec", name, "curl", "-s", "-o", "/dev/null", "-w", "%{http_code}",
                      "http://127.0.0.1:8642/health", check=False).strip() not in ("200", "401"):
            if time.time() > deadline:
                raise RuntimeError("API server never came up")
            time.sleep(2)
        yield {"name": name, "agent_url": agent_url, "model": model, "accounts": accounts, "page": page,
               "title": title}
    finally:
        if os.environ.get("VIXI_RELAY_E2E_KEEP"):
            print(f"kept container {name}")
        else:
            _docker("rm", "-f", name, check=False)
            _docker("volume", "rm", "-f", volume, check=False)
        for server in (model, accounts, page):
            server.stop()


def _chat(stack, prompt: str, answer: str = "deny") -> dict:
    # A fresh conversation each time: the API server keys sessions on the conversation's fingerprint.
    prompt = f"[{secrets.token_hex(4)}] {prompt}"
    out = _docker("exec", stack["name"], "/opt/hermes/.venv/bin/python3", "-c", CHAT, prompt, answer, timeout=360)
    return json.loads(out.strip().splitlines()[-1])


def _client(stack, *, token: str = TOKEN, browser: bool = False, cdp: str = "", computer: bool = False):
    from vixi.relay.audit import AuditLog
    from vixi.relay.client import RelayClient

    audit = AuditLog(Path(tempfile.mkdtemp(prefix="vixi-relay-e2e-audit-")) / "relay.jsonl", side="desktop")
    return RelayClient(agent_url=stack["agent_url"], token=lambda: token, share_browser=browser,
                       share_computer=computer, cdp_source=(lambda: cdp) if browser else None,
                       computer_mode="dry_run", device="e2e-desktop", audit=audit).start()


def _wait(client, states: set[str], timeout: float = 30) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        status = client.status()
        if status["state"] in states:
            return status
        time.sleep(0.2)
    raise AssertionError(f"relay stayed {client.status()}")


def _agent_audit(stack) -> list[dict]:
    raw = _docker("exec", stack["name"], "cat", "/opt/data/logs/vixi-relay.jsonl", check=False)
    return [json.loads(line) for line in raw.splitlines() if line.strip()]


def test_refuses_a_token_the_accounts_service_rejects(stack):
    client = _client(stack, token="not-a-real-token", computer=True)
    try:
        status = _wait(client, {"error"})
        assert status["error_code"] == "signed_out"
    finally:
        client.stop()
    assert any(e["event"] == "relay.refused" and e["reason"] == "token_rejected" for e in _agent_audit(stack))


def test_refuses_another_vixi_account(stack):
    client = _client(stack, token="other-user-token", computer=True)
    try:
        assert _wait(client, {"error"})["error_code"] == "signed_out"
    finally:
        client.stop()
    assert any(e["event"] == "relay.refused" and e["reason"] == "not_owner" for e in _agent_audit(stack))


def test_without_sharing_the_agent_has_no_connected_chrome(stack):
    tools = json.loads(_chat(stack, "RELAY-E2E tools")["content"].split("TOOLS=", 1)[1])
    assert "browser_cdp" not in tools  # offered only while a CDP endpoint (the owner's Chrome) is connected


def test_agent_opens_a_page_in_the_owners_chrome_and_reads_its_title(stack, chrome):
    client = _client(stack, browser=True, cdp=chrome)
    try:
        _wait(client, {"connected"})
        tools = json.loads(_chat(stack, "RELAY-E2E tools")["content"].split("TOOLS=", 1)[1])
        assert "browser_cdp" in tools and "browser_exec" in tools

        url = f"http://127.0.0.1:{stack['page'].port}/"
        reply = _chat(stack, f"RELAY-E2E browser {url}")["content"]
        # (upstream's harness prefixes the title of the tab it drives with a marker, visible to the owner)
        assert "TITLE=" in reply and stack["title"] in reply, reply
        assert "HeadlessChrome" in reply  # this machine's headless Chromium, not the container's browser

        activity = [a["text"] for a in client.status()["activity"]]
        assert any(url in text for text in activity), activity
        events = _agent_audit(stack)
        assert any(e["event"] == "relay.connected" and e.get("browser") for e in events)
        assert any(e["event"] == "browser.navigate" and e.get("url") == url for e in events)
    finally:
        client.stop()
        client.join(10)
    # Stopping withdraws the owner's Chrome at once.
    deadline = time.time() + 20
    while time.time() < deadline:
        if any(e["event"] == "relay.disconnected" for e in _agent_audit(stack)):
            break
        time.sleep(0.5)
    tools = json.loads(_chat(stack, "RELAY-E2E tools")["content"].split("TOOLS=", 1)[1])
    assert "browser_cdp" not in tools


def test_computer_use_dry_run_with_upstream_approvals(stack):
    client = _client(stack, computer=True)
    try:
        _wait(client, {"connected"})
        # A read-only capture needs no approval; it comes from the owner's computer (here the dry run).
        reply = _chat(stack, "RELAY-E2E computer-capture")
        assert "Dry run screen" in reply["content"] or "Vixi dry run" in reply["content"], reply
        assert "owner's own computer" in reply["content"]
        assert not reply["approvals"]

        # A click needs approval (upstream's gate); denied, nothing reaches this computer.
        before = len(client._computer.backend.actions)
        denied = _chat(stack, "RELAY-E2E computer-click", answer="deny")
        assert denied["approvals"], denied
        assert len(client._computer.backend.actions) == before

        # Approved once, it is forwarded and the dry run records it without touching anything.
        approved = _chat(stack, "RELAY-E2E computer-click", answer="once")
        assert approved["approvals"], approved
        assert "Dry run: would click element #1" in approved["content"], approved
        assert client._computer.backend.actions[-1]["op"] == "click"

        # Typed text reaches the dry run but never an audit log.
        typed = _chat(stack, "RELAY-E2E computer-type secret-words-123", answer="once")
        assert "Dry run: would type" in typed["content"], typed
        assert all("secret-words-123" not in json.dumps(e) for e in _agent_audit(stack))
    finally:
        client.stop()


def test_stop_cuts_the_agent_off_immediately(stack):
    client = _client(stack, computer=True)
    _wait(client, {"connected"})
    client.stop()
    deadline = time.time() + 20
    while time.time() < deadline:
        events = _agent_audit(stack)
        if events and events[-1]["event"] == "relay.disconnected":
            break
        time.sleep(0.5)
    events = _agent_audit(stack)
    assert any(e["event"] == "relay.stopped" for e in events)
    reply = _chat(stack, "RELAY-E2E computer-capture")
    assert "Dry run" not in reply["content"]
