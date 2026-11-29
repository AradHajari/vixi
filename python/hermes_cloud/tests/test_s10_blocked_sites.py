"""S10: a retail site that refuses the cloud browser (bestbuy.ca / Akamai from a datacenter IP). Every route the agent reads a
page by must recognise the refusal page, say it is not the store, and hand the site to the user's own Chrome. Fake pages
only; nothing here evades a block."""
from __future__ import annotations

import json
import shutil
import subprocess

import pytest

from hermes_cloud import browser_view
from hermes_cloud.hermes_plugin import browser, client, connectors, shop_verify, site_block, site_logins, web_fallback

AKAMAI_HTML_TEXT = ("Access Denied\n\nYou don't have permission to access \"http://www.bestbuy.ca/en-ca/product/x/123\" on this "
                    "server.\n\nReference #18.d3f1e2c8.1763764400.2b1f6a9e\n\nhttps://errors.edgesuite.net/18.d3f1e2c8.1763764400.2b1f6a9e")
CLOUDFLARE_TEXT = "Just a moment...\n\nChecking your browser before accessing shop.example.\nEnable JavaScript and cookies to continue\nCloudflare Ray ID: 8a1"
CAPTCHA_TEXT = "Robot or human?\n\nActivate and hold the button to confirm that you're human. Captcha"
GOOGLE_SORRY = "About this page\n\nOur systems have detected unusual traffic from your computer network. Please try again later."
NORMAL_PAGE = ("Logitech MX Master 3S Wireless Mouse\n\nPrice $99.99. In stock. " + "Great mouse for work. " * 120 +
               "\n\nFooter: access denied messages mean your account is locked; contact support. We use a captcha at sign in. "
               "Security check completed.")


@pytest.mark.parametrize("title,text,status,vendor", [
    ("Access Denied", AKAMAI_HTML_TEXT, 403, "akamai"),
    ("Access Denied", AKAMAI_HTML_TEXT, 200, "akamai"),            # HTTP 200 refusal page
    ("", "# Access Denied\n\n" + AKAMAI_HTML_TEXT.split("\n", 1)[1], None, "akamai"),   # a markdown extract
    ("Just a moment...", CLOUDFLARE_TEXT, 503, "cloudflare"),
    ("Robot or human?", CAPTCHA_TEXT, 200, "captcha"),
    ("", GOOGLE_SORRY, 429, "captcha"),
    ("Pardon Our Interruption", "Pardon Our Interruption\nAs you were browsing something about your browser made us think you were a bot.", 200, "imperva"),
    ("403 Forbidden", "403 Forbidden\nnginx", 403, "refused"),
])
def test_block_pages_are_recognised(title, text, status, vendor):
    assert site_block.classify(status, title, text) == vendor


@pytest.mark.parametrize("title,text,status", [
    ("Logitech MX Master 3S", NORMAL_PAGE, 200),                    # long page that merely contains the words
    ("Account help", "If access is denied to your account, reset your password. " * 3, 200),
    ("Checkout", "Your order is confirmed. Thank you.", 200),
    ("Best Buy Canada", "", 200),
])
def test_normal_pages_never_trigger(title, text, status):
    assert site_block.classify(status, title, text) is None


def test_web_extract_block_page_with_http_200_gets_the_chrome_handoff():
    r = json.dumps({"results": [{"url": "https://www.bestbuy.ca/en-ca/product/x/123", "title": "Access Denied", "content": AKAMAI_HTML_TEXT},
                                {"url": "https://ok.example/p", "title": "Mouse", "content": NORMAL_PAGE}]})
    out = json.loads(web_fallback.transform_tool_result(tool_name="web_extract", result=r))
    bad, ok = out["results"]
    assert bad["blocked"] == "akamai" and "www.bestbuy.ca" in bad["fallback"]
    assert "THEIR Chrome" in bad["fallback"] and "user_browser_open" in bad["fallback"] and 'id="chrome"' in bad["fallback"]
    assert "never quote or guess" in bad["fallback"]
    assert "fallback" not in ok and "blocked" not in ok


def test_web_extract_http_failure_still_offers_chrome_after_the_cloud_browser():
    r = json.dumps({"results": [{"url": "https://www.bestbuy.ca/x", "title": "", "content": "", "error": "HTTP 403"}]})
    fb = json.loads(web_fallback.transform_tool_result(tool_name="web_extract", result=r))["results"][0]["fallback"]
    assert "browser_exec" in fb and "THEIR Chrome" in fb and "connectors" in fb


def _fetcher(status, body, title=""):
    html = f"<html><head><title>{title}</title></head><body>{body}</body></html>"
    return lambda url: (200 if url.endswith("robots.txt") else status, url, "text/html", "" if url.endswith("robots.txt") else html)


def test_shop_check_marks_a_refusal_page_blocked_even_with_http_200():
    res = shop_verify.check("https://www.bestbuy.ca/en-ca/product/x/123", 49.99,
                            fetcher=_fetcher(200, "<h1>Access Denied</h1><p>You don't have permission to access this on this server. "
                                                  "Reference #18.d3f1e2c8.1763764400.2b1f6a9e</p>", "Access Denied"))
    assert res["status"] == "blocked" and res["blocker"] == "akamai" and "never quote a price" in res["why"] and "Chrome" in res["why"]


def test_shop_check_normal_product_page_with_denied_word_is_not_blocked():
    body = "<h1>Mouse</h1><p>$49.99 in stock.</p><p>" + "Great mouse. " * 200 + "Access denied errors mean your login failed. Captcha at sign in.</p>"
    res = shop_verify.check("https://shop.example/product/mouse-123", 49.99, fetcher=_fetcher(200, body, "Mouse"))
    assert res["status"] != "blocked"


# ---- the cloud-browser probe (browser_view.PAGE_STATE_JS) run on fake pages, then the same tool path the agent sees
NODE = shutil.which("node")


def _probe(title: str, text: str, selectors: tuple[str, ...] = ()) -> dict:
    prog = ("const sels=%s;globalThis.document={title:%s,body:{innerText:%s},querySelector:(s)=>sels.some(x=>s.includes(x))?{}:null,"
            "querySelectorAll:()=>[]};globalThis.location={href:'https://www.bestbuy.ca/x',host:'www.bestbuy.ca'};"
            "console.log(JSON.stringify(eval(%s)))") % (json.dumps(list(selectors)), json.dumps(title), json.dumps(text),
                                                       json.dumps(browser_view.PAGE_STATE_JS))
    return json.loads(subprocess.run([NODE, "-e", prog], capture_output=True, text=True, check=True, timeout=20).stdout)


@pytest.mark.skipif(not NODE, reason="node not installed")
@pytest.mark.parametrize("title,text,sels,vendor", [
    ("Access Denied", AKAMAI_HTML_TEXT, (), "akamai"),
    ("Just a moment...", CLOUDFLARE_TEXT, ("#cf-challenge-running",), "cloudflare"),
    ("Robot or human?", CAPTCHA_TEXT, (), "captcha"),
    ("Logitech MX Master 3S", NORMAL_PAGE, (), ""),
    ("Account help", "If access is denied, reset your password.", (), ""),
])
def test_cloud_browser_probe_on_fake_pages(title, text, sels, vendor):
    assert _probe(title, text, sels)["blocked"] == vendor


@pytest.mark.skipif(not NODE, reason="node not installed")
def test_blocked_fake_page_reaches_the_model_as_a_hand_off_with_the_connect_card(monkeypatch):
    state = dict(_probe("Access Denied", AKAMAI_HTML_TEXT), host="www.bestbuy.ca", login=False)
    monkeypatch.setattr(site_logins, "chat_cdp_port", lambda sid: 9222)
    monkeypatch.setattr(client, "browser_page_state", lambda port=None, timeout=2.5: state)
    monkeypatch.setattr(client, "browsers_list", lambda timeout=4.0: [])
    monkeypatch.setattr(client, "browser_scrub", lambda text: None)
    monkeypatch.setattr(connectors, "connect_ask", lambda cid, reason=None, **kw: {"connect": {"id": "chrome", "name": "Chrome", "need": "connect"}})
    raw = json.dumps({"success": True, "exit_code": 0, "output": "Access Denied\n"})
    out = json.loads(browser.transform_tool_result("browser_exec", {}, raw, task_id="s1"))
    note = out[browser.SITE_BLOCKED_KEY]
    assert "refused the cloud browser" in note and "never guess its prices" in note and out["connect"]["need"] == "connect"
