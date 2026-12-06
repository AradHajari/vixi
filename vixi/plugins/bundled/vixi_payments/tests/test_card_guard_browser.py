"""End to end in a real headless Chrome: the vixi-payments card guard over upstream's real
``browser_vault`` fill, on a local Stripe-like checkout page, with Stripe test card numbers.

Opt-in (``HERMES_E2E_BROWSER=1``, Chrome installed), like upstream's real-browser tests. The run:

* loads the bundled plugin through the real plugin manager (``plugins.enabled``) and sends every
  call through ``tools.calls.handle_function_call``, the agent's own tool path (pre_tool_call
  hooks, then the registry);
* answers the approval prompts through the gateway approval path (the desktop/web/mobile card);
* reads the checkout page over its own CDP connection, never through the agent.

Chrome runs with ``--use-mock-keychain --password-store=basic`` and a throwaway profile, so it
never touches the login keychain.
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

SESSION = "test:vixi-payments:browser"
TEST_CARD = "4242 4242 4242 4242"
REAL_CARD = "4147 2021 5500 1234"  # Luhn-shaped, not a Stripe test number

CHECKOUT = """<!doctype html><html><head><meta charset="utf-8"><title>Checkout · Example Shop</title>
<style>body{font:15px system-ui;margin:40px auto;max-width:420px}label{display:block;margin:12px 0 4px}
input{width:100%;padding:8px;font:inherit}button{margin-top:18px;padding:10px 18px}</style></head>
<body><h1>Pay Example Shop</h1><p>Desk lamp — 12.00 USD</p>
<form id="pay" method="post" action="/pay" autocomplete="on">
<label for="name">Name on card</label><input id="name" name="name" autocomplete="cc-name">
<label for="number">Card number</label><input id="number" name="number" autocomplete="cc-number" inputmode="numeric">
<label for="exp">Expiry (MM/YY)</label><input id="exp" name="exp" autocomplete="cc-exp">
<label for="cvc">CVC</label><input id="cvc" name="cvc" autocomplete="cc-csc">
<button type="submit">Pay 12.00 USD</button></form></body></html>"""


def _chrome() -> str | None:
    for candidate in ("google-chrome", "chromium", "chromium-browser"):
        if path := shutil.which(candidate):
            return path
    mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    return mac if os.path.exists(mac) else None


pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(os.environ.get("HERMES_E2E_BROWSER", "").strip() != "1",
                       reason="real-browser E2E: set HERMES_E2E_BROWSER=1 to opt in"),
    pytest.mark.skipif(_chrome() is None, reason="Chrome/Chromium not installed"),
]


class Shop(ThreadingHTTPServer):
    def __init__(self):
        super().__init__(("127.0.0.1", 0), _ShopHandler)
        self.paid: list[dict] = []

    @property
    def origin(self) -> str:
        return f"http://127.0.0.1:{self.server_address[1]}"


class _ShopHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, body: str):
        data = body.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self._send(CHECKOUT)

    def do_POST(self):
        from urllib.parse import parse_qs
        form = parse_qs(self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode())
        self.server.paid.append({k: v[0] for k, v in form.items()})
        self._send("<p>Paid</p>")


@pytest.fixture
def shop():
    server = Shop()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()


@pytest.fixture
def chrome(tmp_path):
    profile = tempfile.mkdtemp(prefix="vixi-pay-e2e-")
    proc = subprocess.Popen(
        [_chrome(), "--headless=new", "--use-mock-keychain", "--password-store=basic", f"--user-data-dir={profile}",
         "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "--disable-gpu",
         "about:blank"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    port = None
    for _ in range(80):
        try:
            port = int((Path(profile) / "DevToolsActivePort").read_text().splitlines()[0])
            urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=1)
            break
        except Exception:
            time.sleep(0.25)
    assert port, "Chrome did not expose CDP"
    yield port
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
    shutil.rmtree(profile, ignore_errors=True)


def _page_ws(port: int) -> str:
    targets = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list").read())
    return next(t["webSocketDebuggerUrl"] for t in targets if t["type"] == "page")


def _cdp(port: int, *calls: tuple[str, dict]) -> list[dict]:
    """Run CDP calls on the first page target over our own connection (not the agent's)."""
    import websockets

    async def run():
        out = []
        async with websockets.connect(_page_ws(port), max_size=16 * 1024 * 1024) as ws:
            for n, (method, params) in enumerate(calls, 1):
                await ws.send(json.dumps({"id": n, "method": method, "params": params}))
                while True:
                    msg = json.loads(await ws.recv())
                    if msg.get("id") == n:
                        out.append(msg.get("result", msg))
                        break
        return out

    return asyncio.run(run())


def _navigate(port: int, url: str) -> None:
    _cdp(port, ("Page.navigate", {"url": url}))
    for _ in range(40):
        state = _cdp(port, ("Runtime.evaluate", {"expression": "document.readyState + location.href",
                                                 "returnByValue": True}))[0]["result"]["value"]
        if state.startswith("complete") and url in state:
            return
        time.sleep(0.25)
    raise AssertionError(f"page did not load: {state}")


def _fields(port: int) -> dict:
    expr = "JSON.stringify(Object.fromEntries([...document.querySelectorAll('input')].map(i => [i.id, i.value])))"
    return json.loads(_cdp(port, ("Runtime.evaluate", {"expression": expr, "returnByValue": True}))[0]["result"]["value"])


@pytest.fixture
def agent(monkeypatch, chrome, tmp_path):
    """The bundled plugin loaded by the real plugin manager, Chrome as the agent's browser, and a
    gateway approval channel that answers ``state['answer']`` and records every card."""
    from approval import context as approval_context
    from approval import gate as approval_gate
    from approval.context import set_current_session_key
    from hermes_cli.config import save_config
    from hermes_cli.plugins import discover_plugins, get_plugin_manager

    monkeypatch.setenv("BROWSER_CDP_URL", f"http://127.0.0.1:{chrome}")
    save_config({"plugins": {"enabled": ["vixi-payments"]}}, merge_existing=True)
    discover_plugins(force=True)
    assert "vixi-payments" in {p.manifest.name for p in get_plugin_manager()._plugins.values() if p.enabled}

    set_current_session_key(SESSION)
    monkeypatch.setenv("HERMES_SESSION_KEY", SESSION)
    monkeypatch.setenv("HERMES_GATEWAY_SESSION", "1")
    monkeypatch.setattr(approval_context, "_get_approval_config", lambda: {"mode": "manual", "timeout": 30})
    state = {"answer": "once", "cards": []}

    def notify(data):
        state["cards"].append(data)
        approval_gate.resolve_gateway_approval(SESSION, state["answer"])

    approval_gate.register_gateway_notify(SESSION, notify)
    results: list[str] = []

    def call(name, **args):
        from tools.calls import handle_function_call
        raw = handle_function_call(name, args, task_id="e2e", session_id=SESSION)
        results.append(raw)
        return json.loads(raw)

    state["call"], state["results"] = call, results
    yield state
    approval_gate.unregister_gateway_notify(SESSION)
    from browser.supervisor import SUPERVISOR_REGISTRY
    SUPERVISOR_REGISTRY.stop_all()


def _card(number: str, origin: str) -> str:
    from agent.vault_store import get_vault_store
    return get_vault_store().add_item(kind="payment", label="Visa", origin=origin, secret={
        "card_number": number, "exp_month": "12", "exp_year": "2030", "cvc": "123", "cardholder_name": "Ada Lovelace"}).id


def test_card_guard_end_to_end(agent, shop, chrome):
    call = agent["call"]
    test_card = _card(TEST_CARD, shop.origin)
    real_card = _card(REAL_CARD, shop.origin)
    _navigate(chrome, shop.origin + "/checkout")
    # The task's browser session on the CDP endpoint, as the agent's first browser_exec call opens it.
    from browser.session import get_session_info
    get_session_info("e2e")

    # 1. No approved purchase: the fill is blocked before the vault is asked, nothing reaches the page.
    blocked = call("browser_vault", action="fill", handle=test_card)
    assert "payments_request" in json.dumps(blocked), blocked
    assert agent["cards"] == [] and _fields(chrome)["number"] == ""

    # 2. The purchase is approved by the user (one approval card), then the test card fills.
    approved = call("payments_request", merchant="Example Shop", merchant_url="https://127.0.0.1",
                    amount="12.00", currency="USD", category="shopping", purpose="Desk lamp")
    assert approved["status"] == "approved", approved
    assert len(agent["cards"]) == 1 and "12.00 USD" in agent["cards"][0]["command"]

    # 3. A real card stays blocked in test mode, even with the purchase approved.
    refused = call("browser_vault", action="fill", handle=real_card)
    assert "not a Stripe test card" in json.dumps(refused), refused
    assert _fields(chrome)["number"] == ""

    # 4. The test card: the guard allows it, upstream asks its own card-fill confirmation, the vault fills.
    filled = call("browser_vault", action="fill", handle=test_card)
    assert filled.get("success") is True, filled
    assert len(agent["cards"]) == 2 and "payment card" in agent["cards"][1]["command"].lower()
    page = _fields(chrome)
    assert page["number"].replace(" ", "") == TEST_CARD.replace(" ", "") and page["cvc"] == "123"

    # The model never saw the card: no tool result carries the number or the CVC.
    for raw in agent["results"]:
        assert "4242" not in raw and "4147" not in raw and '"123"' not in raw

    # 5. The shop gets the test card; the agent records the charge and the window closes.
    _cdp(chrome, ("Runtime.evaluate", {"expression": "document.getElementById('pay').submit()"}))
    for _ in range(40):
        if shop.paid:
            break
        time.sleep(0.25)
    assert shop.paid and shop.paid[0]["number"].replace(" ", "") == TEST_CARD.replace(" ", "")
    done = call("payments_complete", purchase_id=approved["purchase_id"], amount="12.00", reference="EX-1001")
    assert done["status"] == "completed", done
    _navigate(chrome, shop.origin + "/checkout")
    again = call("browser_vault", action="fill", handle=test_card)
    assert "payments_request" in json.dumps(again), again
    assert _fields(chrome)["number"] == ""

    # 6. The ledger holds it all.
    status = call("payments_status")
    assert status["spent_this_month"] == "12.00 USD"
    assert [p["status"] for p in status["recent"]] == ["completed"]
