"""Purchase guard (owner rule 2026-11-22): the agent can never buy through the user's own browser without a payment the user
approved on their device. A local test shop on 127.0.0.1 (never a real site, never a card) with a product / checkout page and a
"Place your order" button is driven through the plugin's browser tool layer (``browser.handler``) with a fake node: the order
counter on the shop is the proof that nothing was bought."""
from __future__ import annotations

import json
import re
import threading
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import Request, urlopen

import pytest

from hermes_cloud.hermes_plugin import browser as plugin_browser
from hermes_cloud.hermes_plugin import client as plugin_client
from hermes_cloud.hermes_plugin import payments, purchase_guard, ub_risk, approvals

SID = "ses_guard"
PID = "11111111-1111-4111-8111-111111111111"


# ------------------------------------------------------------------------------------------------ the local shop
class Shop:
    """127.0.0.1 test shop: GET /<page> serves HTML, POST /place-order counts an order. Pages are set per test."""

    def __init__(self) -> None:
        self.pages: dict[str, str] = {}
        self.orders = 0
        shop = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):  # noqa: D401
                pass

            def do_GET(self):  # noqa: N802
                body = shop.pages.get(self.path.split("?")[0], "<title>404</title>").encode()
                self.send_response(200)
                self.send_header("content-type", "text/html")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):  # noqa: N802
                self.rfile.read(int(self.headers.get("content-length") or 0))
                if self.path == "/place-order":
                    shop.orders += 1
                self.send_response(200)
                self.send_header("content-length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def url(self, path: str) -> str:
        """The address the "browser" reports (shop.test); the fake node fetches it from 127.0.0.1 (never a real site)."""
        return f"http://shop.test:{self.port}{path}"

    def real(self, url: str) -> str:
        return url.replace("shop.test", "127.0.0.1")

    def close(self) -> None:
        self.srv.shutdown()
        self.srv.server_close()


class _Page(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.title = ""
        self.text: list[str] = []
        self.buttons: list[tuple[str, str]] = []   # (id, label)
        self._tag = ""
        self._id = ""

    def handle_starttag(self, tag, attrs):
        self._tag = tag
        self._id = dict(attrs).get("id", "")

    def handle_endtag(self, tag):
        self._tag = ""

    def handle_data(self, data):
        d = data.strip()
        if not d:
            return
        if self._tag == "title":
            self.title = d
        elif self._tag == "button":
            self.buttons.append((self._id, d))
        else:
            self.text.append(d)


class FakeNode:
    """What the user's Chrome extension answers (docs/BROWSER.md), over the local shop."""

    def __init__(self, shop: Shop) -> None:
        self.shop = shop
        self.url = ""
        self.calls: list[tuple[str, dict]] = []
        self.refs: dict[str, str] = {}

    def _load(self) -> _Page:
        p = _Page()
        p.feed(urlopen(self.shop.real(self.url), timeout=5).read().decode())  # noqa: S310 - 127.0.0.1 only
        return p

    def __call__(self, tool: str, body: dict, timeout: float = 0):
        self.calls.append((tool, dict(body)))
        if tool == "open" or (tool == "navigate" and body.get("url")):
            self.url = body["url"]
            return {"ok": True, "node": "Chrome", "result": {"tab": "1", "url": self.url, "title": self._load().title}}
        page = self._load()
        if tool in ("snapshot", "text"):
            self.refs = {}
            out = [f"- heading \"{page.title}\""] + [f"- text \"{t}\"" for t in page.text]
            for i, (bid, label) in enumerate(page.buttons, 1):
                self.refs[f"e{i}"] = bid
                out.append(f"- button \"{label}\" [ref=e{i}]")
            key = "snapshot" if tool == "snapshot" else "text"
            return {"ok": True, "node": "Chrome", "result": {"tab": "1", "url": self.url, "title": page.title, key: "\n".join(out)}}
        if tool == "evaluate":   # ub_risk.read_control: the control a selector lands on
            sel = re.search(r'"(#[\w-]+)"', body.get("expression", ""))
            bid = sel.group(1)[1:] if sel else ""
            label = next((lab for i, lab in page.buttons if i == bid), "")
            return {"ok": True, "node": "Chrome", "result": {"value": {"label": label, "id": bid, "url": self.url, "role": "button"}}}
        if tool == "click":
            bid = self.refs.get(str(body.get("ref") or ""), "") or str(body.get("selector") or "").lstrip("#")
            if bid == "order":
                urlopen(Request(self.shop.real(self.shop.url("/place-order")), data=b"x", method="POST"), timeout=5).read()  # noqa: S310
            return {"ok": True, "node": "Chrome", "result": {"tab": "1", "clicked": True, "url": self.url, "title": page.title}}
        if tool == "press":
            if str(body.get("key")) == "Enter" and self.url.endswith("/checkout"):
                urlopen(Request(self.shop.real(self.shop.url("/place-order")), data=b"x", method="POST"), timeout=5).read()  # noqa: S310
            return {"ok": True, "node": "Chrome", "result": {"pressed": True}}
        return {"ok": True, "node": "Chrome", "result": {}}


CHECKOUT = ("<title>Checkout</title><h1>Movie night</h1><p>Rental HD</p><p>Subtotal CA$4.99</p><p>Order total: CA$4.99</p>"
            "<button id=order>Place your order</button><button id=cart>Add to cart</button>")
EXPENSIVE = CHECKOUT.replace("CA$4.99", "CA$22.99")
BUYING = CHECKOUT.replace("Place your order", "Buy now").replace("CA$4.99", "CA$4.99")
REAUTH = "<title>Checkout</title><p>Order total: CA$4.99</p><p>Your bank needs you to confirm with 3-D Secure</p><button id=order>Place your order</button>"


@pytest.fixture
def world(monkeypatch):
    shop = Shop()
    node = FakeNode(shop)
    monkeypatch.setattr(plugin_client, "browser_action", node)
    monkeypatch.setattr(ub_risk, "_live_call", lambda tool, body: node(tool, body))
    store: dict[str, dict] = {}
    canceled: list[str] = []

    def call(method, path, body=None):
        parts = path.strip("/").split("/")
        if method == "POST" and parts == ["payments"]:
            store[PID] = {"id": PID, "status": "proposed", "merchant": body["merchant"], "purpose": body["purpose"],
                          "amountMinor": body["amountMinor"], "currency": body["currency"], "items": body["items"],
                          "routes": [{"kind": "merchant_account", "available": True, "params": body["routes"]["merchantAccount"]}],
                          "route": None}
            return 201, dict(store[PID])
        if method == "GET" and parts[0] == "payments" and parts[1] in store:
            return 200, dict(store[parts[1]])
        if method == "POST" and parts[-1] == "cancel" and parts[1] in store:
            store[parts[1]]["status"] = "canceled"
            canceled.append(parts[1])
            return 200, dict(store[parts[1]])
        return 404, {"error": {"code": "not_found", "message": "no"}}

    monkeypatch.setattr(payments, "_call", call)
    payments._OPEN.clear()
    purchase_guard._PAGES.clear()
    purchase_guard._PASSED.clear()
    ub_risk._REFS.clear()
    node.store, node.canceled = store, canceled  # type: ignore[attr-defined]
    yield shop, node
    shop.close()


def tool(name, **params):
    return json.loads(plugin_browser.handler(f"user_browser_{name}")(params, session_id=SID, task_id=SID))


def request(shop, *, amount="4.99", purpose="Rent Movie night (HD rental)", merchant="Test Shop", domain=None):
    return payments.request_payment(
        {"merchant": merchant, "merchant_domain": domain, "purpose": purpose, "amount": amount, "currency": "CAD",
         "merchant_account": "Test shop", "saved_method": "Visa 4242"}, session_id=SID, timeout=0.05, poll=0.01)


def approve(world_, **extra):
    _, node = world_
    node.store[PID].update(status="authorized", route="merchant_account", approvedVia="passkey", **extra)
    payments.payment_status({"payment_id": PID}, session_id=SID, poll=0.01)   # the agent sees it approved (request_payment does too)


def go(shop, node, page, path="/checkout"):
    shop.pages[path] = page
    assert tool("open", url=shop.url(path))["ok"]
    return tool("snapshot")


def ref_of(snap, label):
    return re.search(r'"%s" \[ref=(e\d+)\]' % re.escape(label), snap["result"]["snapshot"]).group(1)


# ------------------------------------------------------------------------------------------------ the refusals
def test_click_on_place_order_is_refused_without_any_payment(world):
    shop, node = world
    snap = go(shop, node, CHECKOUT)
    out = tool("click", ref=ref_of(snap, "Place your order"))
    assert out["ok"] is False and out["error"]["code"] == "payment_approval_required"
    assert "request_payment" in out["error"]["message"] and "rent or buy" in out["error"]["message"]
    assert shop.orders == 0
    assert not [c for c in node.calls if c[0] == "click"]   # never reached the browser


def test_selector_click_press_enter_and_script_are_refused_too(world):
    shop, node = world
    go(shop, node, CHECKOUT)
    assert tool("click", selector="#order")["error"]["code"] == "payment_approval_required"          # a selector (read live)
    assert tool("press", key="Enter")["error"]["code"] == "payment_approval_required"               # Enter on a checkout page
    assert tool("type", selector="#order", text="x", submit=True)["error"]["code"] == "payment_approval_required"
    assert tool("evaluate", expression="document.querySelector('#order').click()")["error"]["code"] == "payment_approval_required"
    assert shop.orders == 0


def test_other_clicks_are_not_in_the_way(world):
    shop, node = world
    snap = go(shop, node, CHECKOUT)
    assert tool("click", ref=ref_of(snap, "Add to cart"))["ok"] is True
    assert tool("press", key="Tab")["ok"] is True


def test_a_payment_still_waiting_for_the_user_does_not_open_the_gate(world):
    shop, node = world
    snap = go(shop, node, CHECKOUT)
    res = request(shop, domain="shop.test")
    assert res["status"] == "proposed" and "STOP" in res["message"]
    out = tool("click", ref=ref_of(snap, "Place your order"))
    assert out["error"]["code"] == "payment_approval_required" and "waiting for the user" in out["error"]["message"]
    assert shop.orders == 0


def test_approval_smaller_than_the_page_total_is_refused_and_canceled(world):
    shop, node = world
    request(shop, amount="4.99", domain="shop.test")
    approve(world)
    snap = go(shop, node, EXPENSIVE)   # the page now asks 22.99
    out = tool("click", ref=ref_of(snap, "Place your order"))
    assert out["error"]["code"] == "payment_amount_changed" and "canceled" in out["error"]["message"]
    assert node.store[PID]["status"] == "canceled" and node.canceled == [PID]
    assert shop.orders == 0


def test_approval_for_another_merchant_is_refused(world):
    shop, node = world
    request(shop, domain="other-shop.example", merchant="Other Shop")
    approve(world)
    snap = go(shop, node, CHECKOUT)
    out = tool("click", ref=ref_of(snap, "Place your order"))
    assert out["error"]["code"] == "payment_approval_required" and "another merchant" in out["error"]["message"]
    assert shop.orders == 0


def test_buying_when_a_rental_was_approved_is_refused_and_canceled(world):
    """The incident: the rental was approved, the click was the BUY control."""
    shop, node = world
    request(shop, domain="shop.test")
    approve(world)
    snap = go(shop, node, BUYING)
    out = tool("click", ref=ref_of(snap, "Buy now"))
    assert out["error"]["code"] == "payment_item_changed" and node.store[PID]["status"] == "canceled"
    assert shop.orders == 0


def test_the_final_page_must_be_read_again_after_the_approval(world):
    shop, node = world
    shop.pages["/checkout"] = CHECKOUT
    tool("open", url=shop.url("/checkout"))
    snap = tool("snapshot")                       # read BEFORE the approval
    request(shop, domain="shop.test")
    approve(world)
    out = tool("click", ref=ref_of(snap, "Place your order"))
    assert out["error"]["code"] == "payment_reverify_required" and shop.orders == 0


def test_a_page_that_wants_the_user_stops_the_agent(world):
    shop, node = world
    request(shop, domain="shop.test")
    approve(world)
    snap = go(shop, node, REAUTH)
    out = tool("click", ref=ref_of(snap, "Place your order"))
    assert out["error"]["code"] == "user_action_required" and "3-D Secure" in out["error"]["message"]
    assert shop.orders == 0


# ------------------------------------------------------------------------------------------------ the allowed path
def test_matching_approved_payment_lets_the_final_click_through(world):
    shop, node = world
    request(shop, domain="shop.test")
    approve(world)
    snap = go(shop, node, CHECKOUT)               # the final page, read after the approval
    out = tool("click", ref=ref_of(snap, "Place your order"))
    assert out["ok"] is True and shop.orders == 1
    # a bigger approval than the total is fine too
    node.store[PID]["amountMinor"] = 1000
    assert tool("click", ref=ref_of(tool("snapshot"), "Place your order"))["ok"] is True and shop.orders == 2


def test_the_approval_hook_refuses_before_any_card(world):
    shop, node = world
    snap = go(shop, node, CHECKOUT)
    r = approvals.pre_tool_call(tool_name="user_browser_click", session_id=SID, task_id=SID,
                                args={"ref": ref_of(snap, "Place your order")})
    assert r and r["action"] == "block" and "payment_approval_required" in r["message"]
    ok = approvals.pre_tool_call(tool_name="user_browser_click", session_id=SID, task_id=SID, args={"ref": ref_of(snap, "Add to cart")})
    assert not (ok and ok.get("action") == "block")


# ------------------------------------------------------------------------------------------------ never left open
def test_an_approved_payment_is_canceled_when_the_turn_ends(world):
    shop, node = world
    request(shop, domain="shop.test")
    approve(world)
    payments.post_llm_call(session_id=SID)
    assert node.store[PID]["status"] == "canceled" and node.canceled == [PID]
    assert not payments._OPEN.get(SID)


def test_a_payment_waiting_for_approval_survives_the_turn_end(world):
    shop, node = world
    request(shop, domain="shop.test")
    payments.post_llm_call(session_id=SID)
    assert node.store[PID]["status"] == "proposed" and node.canceled == []


def test_a_leftover_approved_payment_is_canceled_when_the_next_turn_starts(world):
    shop, node = world
    payments.pre_llm_call(session_id=SID, turn_id="t1")
    request(shop, domain="shop.test")
    approve(world)
    payments.pre_llm_call(session_id=SID, turn_id="t1")   # same turn: nothing
    assert node.canceled == []
    payments.pre_llm_call(session_id=SID, turn_id="t2")   # the turn that held it was stopped / errored: closed
    assert node.canceled == [PID]


# ------------------------------------------------------------------------------------------------ helpers
@pytest.mark.parametrize("text,label,total", [
    ("Subtotal CA$4.99\nOrder total: CA$5.64", "", (564, "CAD")),
    ("Total 22,99 €", "", (2299, "EUR")),
    ("Estimated total $12.50\nYou save $3.00", "", (1250, None)),
    ("nothing here", "Rent HD CA$4.99", (499, "CAD")),
    ("nothing here", "Place your order", (None, None)),
])
def test_page_total(text, label, total):
    assert purchase_guard.page_total(text, label) == total


@pytest.mark.parametrize("label,final", [
    ("Place your order", True), ("Buy now", True), ("Buy with 1-Click", True), ("Confirm purchase", True), ("Confirm rental", True),
    ("Complete order", True), ("Pay now", True), ("Rent now", True), ("Rent HD CA$4.99", True), ("Subscribe", True),
    ("Start free trial", True), ("Add to cart", False), ("Proceed to checkout", False), ("Search", False),
    ("Payment methods", False), ("Sign in", False),
])
def test_final_label(label, final):
    assert bool(purchase_guard.FINAL_LABEL.search(label)) is final


def test_continue_only_buys_on_a_checkout_page():
    assert purchase_guard.checkout_context("https://www.amazon.ca/gp/video/buy/confirm") and not purchase_guard.checkout_context("https://example.com/about")
    assert purchase_guard.checkout_context("https://x.test/a", "Confirm your order")


def test_a_stop_or_turn_end_event_cancels_the_open_payment_at_once(monkeypatch):
    from types import SimpleNamespace
    from hermes_cloud.hermes_plugin import payments
    seen = []
    monkeypatch.setattr(payments, "cancel_open", lambda sid, **kw: seen.append((sid, kw.get("why"))) or [])
    payments._on_turn_event(SimpleNamespace(session_id="s1", stopped=True, kind="stop_requested"))
    payments._on_turn_event(SimpleNamespace(session_id="s2", stopped=False, kind="turn_ended"))
    payments._on_turn_event(SimpleNamespace(session_id="s3", stopped=False, kind="stop_requested"))      # nothing stopped: nothing canceled
    assert seen == [("s1", "stopped by the user"), ("s2", "turn ended")]


# ---- browsing and reading never ask; every spending action still does (sf-guard, 2026-11-23)
@pytest.mark.parametrize("url,title", [
    ("https://www.apple.com/shop/buy-iphone/iphone-17", "Buy iPhone 17 - Apple"),
    ("https://www.apple.com/ca/shop/buy-iphone/iphone-17-pro", "Shop iPhone 17 Pro"),
    ("https://www.bestbuy.com/site/searchpage.jsp?st=buy+trimmer", "Search"),
    ("https://store.example.com/products/trimmer-3000", "Trimmer 3000 reviews"),
    ("https://www.rtings.com/trimmer/reviews/best/buying-guide", "Best trimmers: comparison"),
    ("https://www.amazon.com/dp/B0123/rent-a-car", "Compare prices"),
])
def test_browsing_and_reading_pages_are_not_checkout(url, title):
    assert not purchase_guard.checkout_context(url, title)


@pytest.mark.parametrize("url,title", [
    ("https://shop.example.com/checkout", ""), ("https://shop.example.com/cart/checkout", ""), ("https://shop.example.com/payment", ""),
    ("https://shop.example.com/pay", ""), ("https://shop.example.com/account/billing", ""), ("https://shop.example.com/order/confirm", ""),
    ("https://shop.example.com/a", "Secure checkout"), ("https://shop.example.com/a", "Confirm your order"),
    ("https://shop.example.com/cart", ""), ("https://www.amazon.ca/gp/video/buy/confirm", ""), ("https://x.test/signup/plan", ""),
    ("https://shop.example.com/buy/", ""), ("https://x.test/upgrade/plan", ""), ("https://checkout.stripe.com/c/pay/cs_1", ""),
])
def test_checkout_payment_billing_pages_are_checkout(url, title):
    assert purchase_guard.checkout_context(url, title)


@pytest.mark.parametrize("label", ["Buy now", "Place order", "Pay now", "Complete purchase", "Confirm order", "Subscribe",
                                   "Start free trial", "Buy with Apple Pay", "Pay with Google Pay", "Upgrade"])
def test_spending_labels_still_final(label):
    if label == "Upgrade":
        assert not purchase_guard.FINAL_LABEL.search(label)   # alone it is a nav link; on /upgrade/plan Continue is judged by the page
    else:
        assert purchase_guard.FINAL_LABEL.search(label)


def test_reading_a_product_page_with_buy_in_the_url_does_not_ask(world):
    purchase_guard.note_result("chat", "user_browser_snapshot", {"tab": "1"}, {"url": "https://www.apple.com/shop/buy-iphone/iphone-17", "title": "Buy iPhone 17", "text": "iPhone 17 From $799"})
    assert not purchase_guard.checkout_context("https://www.apple.com/shop/buy-iphone/iphone-17", "Buy iPhone 17")
