"""connected_api: host allowlist, token handling, not-connected and error paths."""
from __future__ import annotations

import base64
import io
import json
import urllib.error

import pytest

from hermes_cloud.hermes_plugin import client, connected, oauth_access, oauth_access_table


class FakeResp(io.BytesIO):
    def __init__(self, status: int, body: bytes):
        super().__init__(body)
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


@pytest.fixture
def vault(monkeypatch):
    store = {"connection:github": {"access_token": "gho_secret", "token_type": "bearer"}}

    def fake_get(ref):
        if ref not in store:
            raise PermissionError("vault_get failed: 404")
        return store[ref]
    monkeypatch.setattr(client, "vault_get", fake_get)
    return store


def test_resolve_url_allowlist():
    assert connected.resolve_url("github", "/user/repos", {"per_page": 5}) == "https://api.github.com/user/repos?per_page=5"
    assert connected.resolve_url("spotify", "me/player") == "https://api.spotify.com/v1/me/player"
    assert connected.resolve_url("google", "https://gmail.googleapis.com/gmail/v1/users/me/profile").startswith("https://gmail.")
    for bad in ("https://evil.example/user", "http://api.github.com/user", "https://api.github.com.evil.io/x",
                "https://user:pw@api.github.com/x", "https://api.github.com:8443/x"):
        with pytest.raises(ValueError):
            connected.resolve_url("github", bad)
    with pytest.raises(ValueError):
        connected.resolve_url("nope", "/x")


def test_request_sends_token_only_to_provider_and_redacts_it(vault):
    seen = {}

    def opener(req, timeout):
        seen["url"], seen["auth"], seen["method"] = req.full_url, req.headers.get("Authorization"), req.get_method()
        return FakeResp(200, json.dumps({"login": "alex", "echo": "gho_secret"}).encode())
    out = connected.request("github", "/user", opener=opener)
    assert seen == {"url": "https://api.github.com/user", "auth": "Bearer gho_secret", "method": "GET"}
    assert out["ok"] and out["body"]["login"] == "alex"
    assert "gho_secret" not in json.dumps(out)


def test_not_connected_and_bad_host_never_read_or_send(vault):
    called = []
    out = connected.request("spotify", "/me/player", opener=lambda *a, **k: called.append(1))
    assert out["error"]["code"] == "not_connected" and not called
    out = connected.request("github", "https://evil.example/steal", opener=lambda *a, **k: called.append(1))
    assert out["error"]["code"] == "invalid" and not called


def test_http_error_401_hint_and_body_for_writes(vault, monkeypatch):
    reported = []
    monkeypatch.setattr(client, "report_auth_failure", lambda c: reported.append(c))

    def opener(req, timeout):
        assert req.get_method() == "POST" and json.loads(req.data) == {"title": "t"}
        raise urllib.error.HTTPError(req.full_url, 401, "no", {}, io.BytesIO(b'{"message":"Bad credentials"}'))
    out = connected.request("github", "/repos/a/b/issues", "post", body={"title": "t"}, opener=opener)
    assert out["status"] == 401 and not out["ok"] and "reconnect" in out["hint"].lower() and out["connect"]["need"] == "reconnect"
    assert reported == ["github"]  # TST-conn0-w-004: control is told, so the card asks to reconnect


def test_google_service_disabled_403_is_plain_and_not_a_reconnect(vault, monkeypatch):
    reported = []
    monkeypatch.setattr(client, "report_auth_failure", lambda c: reported.append(c))
    vault["connection:google"] = {"access_token": "g-token"}
    body = {"error": {"code": 403, "status": "PERMISSION_DENIED", "message": "Gmail API has not been used in project 424242 https://console.developers.google.com/x",
                      "details": [{"reason": "SERVICE_DISABLED", "metadata": {"service": "gmail.googleapis.com", "consumer": "projects/424242"}}]}}

    def opener(req, timeout):
        raise urllib.error.HTTPError(req.full_url, 403, "no", {}, io.BytesIO(json.dumps(body).encode()))
    out = connected.request("google", "https://gmail.googleapis.com/gmail/v1/users/me/messages", opener=opener)
    assert not out["ok"] and out["error"]["code"] == "service_not_enabled"
    assert "Gmail is not switched on for Vixi yet" in out["error"]["message"]
    flat = json.dumps(out)
    assert "424242" not in flat and "http" not in flat and "body" not in out
    assert "not ask" in out["hint"].lower() or "do not ask" in out["hint"].lower()
    assert reported == []


def test_other_google_403_is_unchanged(vault):
    vault["connection:google"] = {"access_token": "g-token"}
    raw = {"error": {"code": 403, "status": "PERMISSION_DENIED", "message": "Insufficient Permission"}}

    def opener(req, timeout):
        raise urllib.error.HTTPError(req.full_url, 403, "no", {}, io.BytesIO(json.dumps(raw).encode()))
    out = connected.request("google", "https://gmail.googleapis.com/gmail/v1/users/me/messages", opener=opener)
    assert out["status"] == 403 and out["body"] == raw


def test_duffel_api_key_bearer_and_version_header(vault):
    vault["connection:duffel"] = {"api_key": "duffel_test_secret"}
    seen = {}

    def opener(req, timeout):
        seen.update(url=req.full_url, auth=req.headers.get("Authorization"), ver=req.get_header("Duffel-version"),
                    method=req.get_method(), body=json.loads(req.data))
        return FakeResp(201, json.dumps({"data": {"id": "orq_1", "echo": "duffel_test_secret"}}).encode())
    body = {"data": {"slices": [{"origin": "YYZ", "destination": "LHR", "departure_date": "2026-11-02"}], "passengers": [{"type": "adult"}]}}
    out = connected.request("duffel", "/air/offer_requests", "POST", {"return_offers": "true"}, body, opener=opener)
    assert seen["url"] == "https://api.duffel.com/air/offer_requests?return_offers=true"
    assert seen["auth"] == "Bearer duffel_test_secret" and seen["ver"] == "v2" and seen["method"] == "POST"
    assert seen["body"] == body
    assert out["ok"] and out["status"] == 201 and "duffel_test_secret" not in json.dumps(out)
    with pytest.raises(ValueError):
        connected.resolve_url("duffel", "https://api.github.com/user")


@pytest.mark.parametrize("method,path", [
    ("POST", "/air/orders"), ("post", "/air/orders/"), ("POST", "air/orders"), ("POST", "/AIR/Orders"),
    ("POST", "/air/%6Frders"), ("POST", "/air/./orders"), ("POST", "/air/x/../orders"), ("POST", "//air//orders"),
    ("POST", "https://api.duffel.com/air/orders"), ("POST", "/air/payments"), ("POST", "/air/payments/pay_1"),
    ("PUT", "/air/orders"), ("POST", "/air/order_changes/oce_1/actions/confirm"), ("POST", "/stays/bookings"),
])
def test_model_cannot_book_or_pay_with_duffel(vault, method, path):
    vault["connection:duffel"] = {"api_key": "duffel_test_secret"}
    called = []
    out = connected.request("duffel", path, method, body={"data": {"selected_offers": ["off_1"]}},
                            opener=lambda *a, **k: called.append(1))
    assert out["ok"] is False and out["error"]["code"] == "use_request_payment" and "request_payment" in out["error"]["message"]
    assert not called
    # the tool handler (what the model reaches) has no way around it
    raw = connected.handle({"connection": "duffel", "method": method, "path": path, "body": {}, "internal": True,
                            "_internal": True, "bypass": True})
    assert json.loads(raw)["error"]["code"] == "use_request_payment"


@pytest.mark.parametrize("method,path", [
    # cancellations, order changes, services, held-order updates, stays, any non-GET verb, non-canonical search paths
    ("POST", "/air/order_cancellations"), ("POST", "/air/order_cancellations/ore_1/actions/confirm"),
    ("POST", "/air/order_change_requests"), ("POST", "/air/order_change_offers"), ("POST", "/air/order_changes"),
    ("POST", "/air/orders/ord_1/services"), ("PATCH", "/air/orders/ord_1"), ("DELETE", "/air/orders/ord_1"),
    ("POST", "/air/orders/ord_1/actions/cancel"), ("POST", "/stays/quotes"), ("POST", "/stays/search"),
    ("POST", "/air/seat_maps"), ("PUT", "/air/offer_requests"), ("DELETE", "/air/offer_requests/orq_1"),
    ("HEAD", "/air/orders"), ("POST", "/air/offer_requests/"), ("POST", "/AIR/offer_requests"),
    ("POST", "/air/%6Fffer_requests"), ("POST", "https://api.duffel.com//air/offer_requests"), ("POST", "/air//offer_requests"), ("POST", "/air/./offer_requests"),
    ("POST", "/air/orders/..%2Foffer_requests"), ("POST", "/air/orders/../offer_requests"),
    ("POST", "/air/offer_requests;x"), ("POST", "/air/offer_requests/orq_1"), ("POST", "/payments"),
    ("POST", "/identity/customer/users"), ("POST", "/links/sessions"),
])
def test_duffel_allowlist_refuses_every_other_write(vault, method, path):
    vault["connection:duffel"] = {"api_key": "duffel_test_secret"}
    called = []
    out = connected.request("duffel", path, method, body={"data": {}}, opener=lambda *a, **k: called.append(1))
    assert out["ok"] is False and out["error"]["code"] in ("duffel_read_only", "use_request_payment")
    assert not called
    raw = connected.handle({"connection": "duffel", "method": method, "path": path, "body": {}})
    assert json.loads(raw)["error"]["code"] in ("duffel_read_only", "use_request_payment")


def test_duffel_refusal_explains_what_is_allowed(vault):
    out = connected.request("duffel", "/air/order_cancellations", "POST", body={"data": {}}, opener=lambda *a, **k: 1 / 0)
    assert out["error"]["code"] == "duffel_read_only"
    assert "POST /air/offer_requests" in out["error"]["message"] and "request_payment" in out["error"]["message"]


def test_duffel_allowlist_unit():
    base = "https://api.duffel.com"
    assert connected.duffel_allowed(f"{base}/air/offer_requests?return_offers=true", "POST")
    assert connected.duffel_allowed(f"{base}/air/orders/ord_1", "get")
    assert connected.duffel_allowed(f"{base}/places/suggestions?query=yyz", "GET")
    assert not connected.duffel_allowed(f"{base}/air/orders", "POST")
    assert not connected.duffel_allowed(f"{base}/air/offer_requests", "PATCH")
    # other providers are not affected by the Duffel allowlist
    assert not connected.is_payment_endpoint("github", "https://api.github.com/air/orders", "POST")


def test_other_providers_still_write(vault):
    vault["connection:slack"] = {"access_token": "xoxp-test"}
    seen = []

    def opener(req, timeout):
        seen.append(req.get_method())
        return FakeResp(200, b'{"ok": true}')
    assert connected.request("slack", "/chat.postMessage", "POST", body={"channel": "C1", "text": "hi"}, opener=opener)["ok"]
    assert seen == ["POST"]


def test_duffel_search_and_reads_still_allowed(vault):
    vault["connection:duffel"] = {"api_key": "duffel_test_secret"}
    seen = []

    def opener(req, timeout):
        seen.append((req.get_method(), req.full_url))
        return FakeResp(200, b'{"data": []}')
    assert connected.request("duffel", "/air/orders", "GET", opener=opener)["ok"]
    assert connected.request("duffel", "/air/orders/ord_1", "GET", opener=opener)["ok"]
    assert connected.request("duffel", "/air/offer_requests", "POST", body={"data": {}}, opener=opener)["ok"]
    assert connected.request("duffel", "air/offer_requests", "POST", {"return_offers": "true"}, {"data": {}}, opener=opener)["ok"]
    assert connected.request("duffel", "/places/suggestions", "GET", {"query": "toronto"}, opener=opener)["ok"]
    assert connected.request("duffel", "/air/offers/off_1", "GET", opener=opener)["ok"]
    assert len(seen) == 6


def test_place_duffel_order_is_the_internal_path(vault):
    vault["connection:duffel"] = {"api_key": "duffel_test_secret"}
    seen = {}

    def opener(req, timeout):
        seen.update(url=req.full_url, method=req.get_method(), ver=req.get_header("Duffel-version"),
                    auth=req.headers.get("Authorization"))
        return FakeResp(201, b'{"data": {"id": "ord_1", "echo": "duffel_test_secret"}}')
    out = connected.place_duffel_order({"data": {"type": "instant"}}, opener=opener)
    assert seen == {"url": "https://api.duffel.com/air/orders", "method": "POST", "ver": "v2",
                    "auth": "Bearer duffel_test_secret"}
    assert out["ok"] and "duffel_test_secret" not in json.dumps(out)
    assert "request_payment" in connected.SCHEMA["description"] and "duffel_offer_id" in connected.SCHEMA["description"]


def test_token_field_order_and_missing_token(vault):
    vault["connection:slack"] = {"access_token": "xoxp-1", "api_key": "ignored"}
    seen = {}

    def opener(req, timeout):
        seen["auth"] = req.headers.get("Authorization")
        return FakeResp(200, b'{"ok":true}')
    connected.request("slack", "conversations.list", query={"types": "im,mpim"}, opener=opener)
    assert seen["auth"] == "Bearer xoxp-1"
    vault["connection:duffel"] = {"other": "x"}
    assert connected.request("duffel", "/air/offers", opener=opener)["error"]["code"] == "not_connected"


def test_schema_lists_every_provider_and_leaves_hold_the_recipes():
    conn_prop = connected.SCHEMA["parameters"]["properties"]["connection"]
    assert conn_prop["type"] == "string" and (conn_prop.get("enum") is None or conn_prop["enum"] == sorted(connected.PROVIDERS))
    d = connected.SCHEMA["description"]
    for needle in ("duffel", "request_payment", "clear yes", "skill_find"):
        assert needle in d
    # The endpoint recipes moved out of the (eager) schema into the leaves the connection hint names.
    from hermes_cloud.hermes_plugin import skills
    tree = skills.Tree(skills.shipped_root())
    for leaf, needles in {"accounts/music": ("PUT /me/player/play",), "accounts/slack": ("conversations.history", "search.messages"),
                          "education/teacher/grade-from-lms": ("enrollment_type=teacher",)}.items():
        for n in needles:
            assert n in tree.nodes[leaf]["text"], (leaf, n)


def test_handle_returns_json(vault, monkeypatch):
    monkeypatch.setattr(connected, "request", lambda *a, **k: {"ok": True})
    assert json.loads(connected.handle({"connection": "github", "path": "/user"})) == {"ok": True}


def test_slack_ok_false_is_a_failure_with_reason(monkeypatch):
    monkeypatch.setattr(client, "vault_get", lambda ref: {"access_token": "xoxp-1"})

    def opener(req, timeout):
        return FakeResp(200, json.dumps({"ok": False, "error": "missing_scope", "needed": "team:read"}).encode())
    out = connected.request("slack", "/team.info", opener=opener)
    assert out["ok"] is False and out["error"]["code"] == "needs_access" and out["error"]["access"] == "slack_read"
    assert out["connect"]["id"] == "slack" and "button" in out["hint"] and "Settings" not in out["hint"]


def test_new_providers_resolve_to_their_own_hosts():
    assert connected.resolve_url("notion", "/search") == "https://api.notion.com/v1/search"
    assert connected.resolve_url("linear", "") == "https://api.linear.app/graphql/"
    assert connected.resolve_url("atlassian", "/oauth/token/accessible-resources").startswith("https://api.atlassian.com/")
    assert connected.resolve_url("dropbox", "https://content.dropboxapi.com/2/files/download").startswith("https://content.")
    with pytest.raises(ValueError):
        connected.resolve_url("notion", "https://api.github.com/user")


def test_home_assistant_only_reaches_the_saved_https_host(vault):
    vault["connection:home_assistant"] = {"url": "https://home.example.ui.nabu.casa", "token": "ha_secret"}
    seen = {}

    def opener(req, timeout):
        seen["url"], seen["auth"] = req.full_url, req.headers.get("Authorization")
        return FakeResp(200, b"[]")
    assert connected.request("home_assistant", "/states", opener=opener)["ok"]
    assert seen == {"url": "https://home.example.ui.nabu.casa/api/states", "auth": "Bearer ha_secret"}
    out = connected.request("home_assistant", "https://evil.example/api/states", opener=opener)
    assert out["error"]["code"] == "invalid"
    vault["connection:home_assistant"] = {"url": "http://192.168.1.5:8123", "token": "ha_secret"}
    assert connected.request("home_assistant", "/states", opener=opener)["error"]["code"] == "invalid"


def test_provider_specific_auth_headers_and_key_redaction(vault):
    vault["connection:trello"] = {"api_key": "trello_key", "token": "trello_tok"}
    vault["connection:readwise"] = {"token": "rw_tok"}
    vault["connection:notion"] = {"access_token": "ntn_tok"}
    seen = []

    def opener(req, timeout):
        seen.append((req.headers.get("Authorization"), req.headers.get("Notion-version")))
        return FakeResp(200, json.dumps({"echo": "trello_key"}).encode())
    out = connected.request("trello", "/members/me/boards", opener=opener)
    assert "trello_key" not in json.dumps(out)
    connected.request("readwise", "/highlights", opener=opener)
    connected.request("notion", "/search", "POST", body={}, opener=opener)
    assert seen == [('OAuth oauth_consumer_key="trello_key", oauth_token="trello_tok"', None),
                    ("Token rw_tok", None), ("Bearer ntn_tok", "2022-06-28")]


def test_raw_spaces_in_a_path_are_encoded_and_mailchimp_metadata_uses_the_oauth_scheme(vault):
    assert connected.resolve_url("github", "/search/repositories?q=hello world") == "https://api.github.com/search/repositories?q=hello%20world"
    assert connected.resolve_url("github", "/repos/a%20b/c") == "https://api.github.com/repos/a%20b/c"  # not double-encoded
    vault["connection:mailchimp"] = {"access_token": "mc_tok"}
    seen = []

    def opener(req, timeout):
        seen.append((req.full_url, req.headers.get("Authorization")))
        return FakeResp(200, b"{}")
    connected.request("mailchimp", "https://login.mailchimp.com/oauth2/metadata", opener=opener)
    assert seen[-1] == ("https://login.mailchimp.com/oauth2/metadata", "OAuth mc_tok")
    connected.request("mailchimp", "https://us6.api.mailchimp.com/3.0/lists", opener=opener)
    assert seen[-1][1] == "Bearer mc_tok"

    def bad(req, timeout):
        raise __import__("http.client").client.InvalidURL("nope")
    assert connected.request("github", "/user", opener=bad)["error"]["code"] == "network"


def test_business_account_hosts_auth_and_form_bodies(vault):
    vault["connection:salesforce"] = {"access_token": "sf_tok", "instance_url": "https://acme.my.salesforce.com"}
    vault["connection:zendesk"] = {"subdomain": "acme", "email": "a@acme.com", "token": "zd_x"}
    vault["connection:stripe"] = {"api_key": "rk_test_x"}
    vault["connection:quickbooks"] = {"access_token": "qb_x", "realmId": "9341"}
    vault["connection:pipedrive"] = {"access_token": "pd_x", "api_domain": "https://evil.example"}
    seen = []

    def opener(req, timeout):
        seen.append((req.full_url, dict(req.header_items()), req.data))
        return FakeResp(200, b"{}")
    assert connected.request("salesforce", "/query", query={"q": "SELECT Id FROM Account"}, opener=opener)["ok"]
    assert seen[-1][0].startswith("https://acme.my.salesforce.com/services/data/v62.0/query?q=SELECT")
    connected.request("zendesk", "/tickets", opener=opener)
    assert seen[-1][0] == "https://acme.zendesk.com/api/v2/tickets"
    assert seen[-1][1]["Authorization"] == "Basic " + base64.b64encode(b"a@acme.com/token:zd_x").decode()
    connected.request("stripe", "/customers", "POST", body={"email": "x@y.z", "metadata": {"k": "v"}}, opener=opener)
    assert seen[-1][2] == b"email=x%40y.z&metadata%5Bk%5D=v"
    assert seen[-1][1]["Content-type"] == "application/x-www-form-urlencoded"
    connected.request("quickbooks", "/company/{realmId}/query", opener=opener)
    assert seen[-1][0] == "https://quickbooks.api.intuit.com/v3/company/9341/query"
    n = len(seen)
    assert connected.request("pipedrive", "/deals", opener=opener)["error"]["code"] == "invalid"
    assert connected.request("salesforce", "https://evil.example/x", opener=opener)["error"]["code"] == "invalid"
    assert len(seen) == n


def test_only_allowlisted_extra_headers(vault):
    vault["connection:xero"] = {"access_token": "xr_x"}
    seen = {}

    def opener(req, timeout):
        seen.update(dict(req.header_items()))
        return FakeResp(200, b"{}")
    connected.request("xero", "/Invoices", opener=opener, extra_headers={"xero-tenant-id": "t1", "Authorization": "x", "Host": "evil"})
    assert seen["Xero-tenant-id"] == "t1" and seen["Authorization"] == "Bearer xr_x" and "Host" not in seen


def test_canvas_host_comes_from_saved_domain(vault):
    vault["connection:canvas"] = {"domain": "school.instructure.com", "token": "canvas_pat"}
    seen = {}

    def opener(req, timeout):
        seen["url"], seen["auth"] = req.full_url, req.headers.get("Authorization")
        return FakeResp(200, b'[{"id":1,"name":"Period 3 Algebra"}]')
    out = connected.request("canvas", "/courses", query={"enrollment_type": "teacher"}, opener=opener)
    assert out["ok"] and seen == {"url": "https://school.instructure.com/api/v1/courses?enrollment_type=teacher",
                                  "auth": "Bearer canvas_pat"}
    vault["connection:canvas"] = {"domain": "myschool", "token": "canvas_pat"}
    connected.request("canvas", "/courses", opener=opener)
    assert seen["url"] == "https://myschool.instructure.com/api/v1/courses"
    vault["connection:canvas"] = {"domain": "https://canvas.school.edu/", "token": "canvas_pat"}
    connected.request("canvas", "/courses", opener=opener)
    assert seen["url"] == "https://canvas.school.edu/api/v1/courses"
    called = []
    out = connected.request("canvas", "https://evil.example/api/v1/courses", opener=lambda *a, **k: called.append(1))
    assert out["error"]["code"] == "invalid" and not called
    vault["connection:canvas"] = {"domain": "", "token": "canvas_pat"}
    out = connected.request("canvas", "/courses", opener=lambda *a, **k: called.append(1))
    assert out["error"]["code"] == "invalid" and not called
    del vault["connection:canvas"]
    assert connected.request("canvas", "/courses", opener=opener)["error"]["code"] == "not_connected"


def test_google_classroom_hosts():
    assert connected.resolve_url("google_classroom", "/courses", {"teacherId": "me"}) == \
        "https://classroom.googleapis.com/v1/courses?teacherId=me"
    assert connected.resolve_url("google_classroom", "https://www.googleapis.com/drive/v3/files/x").startswith("https://www.")
    assert connected.resolve_url("google", "https://classroom.googleapis.com/v1/courses").startswith("https://classroom.")
    with pytest.raises(ValueError):
        connected.resolve_url("google_classroom", "https://gmail.googleapis.com/gmail/v1/users/me/messages")


def test_shopify_points_at_the_shopify_tools(vault):
    vault["connection:shopify"] = {"shop": "acme.myshopify.com", "access_token": "shpat_x"}
    seen = []
    out = connected.request("shopify", "/orders.json", opener=lambda req, timeout: seen.append(req))
    assert out["ok"] is False and out["error"]["code"] == "use_shopify_tools"
    assert "shop_context" in out["error"]["message"] and "shopify_" in out["error"]["message"]
    assert not seen
    assert "shopify" not in connected.PROVIDERS and "shopify" not in connected.ACCOUNT_HOSTS
    assert "shopify" not in (connected.SCHEMA["parameters"]["properties"]["connection"].get("enum") or ())
    assert json.loads(connected.handle({"connection": "shopify", "path": "/x"}))["error"]["code"] == "use_shopify_tools"


# --------------------------------------------------------------------------- UX-CONN-6: least privilege, needs_access
from pathlib import Path  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
G = "https://www.googleapis.com/auth/"
READ_ONLY = f"openid {G}gmail.readonly {G}calendar.readonly {G}drive.readonly"


class HdrResp(FakeResp):
    def __init__(self, status: int, body: bytes, headers: dict[str, str] | None = None):
        super().__init__(status, body)
        self.headers = headers or {}


def _http_error(url: str, status: int, body: object, headers: dict[str, str] | None = None):
    import email.message
    msg = email.message.Message()
    for k, v in (headers or {}).items():
        msg[k] = v
    return urllib.error.HTTPError(url, status, "err", msg, io.BytesIO(json.dumps(body).encode()))


@pytest.fixture
def grants(monkeypatch):
    store: dict[str, dict[str, str]] = {}
    reported: list[str] = []
    monkeypatch.setattr(client, "vault_get", lambda ref: store[ref])
    monkeypatch.setattr(client, "report_auth_failure", lambda c: reported.append(c))
    connected._PINNED.clear()
    return store, reported


def test_oauth_access_table_matches_the_catalog():
    src = (ROOT / "packages/protocol/connections.json").read_text(encoding="utf-8")
    assert oauth_access_table.TABLE == oauth_access.table_from_catalog(src), \
        "run: python -m hermes_cloud.hermes_plugin.oauth_access sync packages/protocol/connections.json"
    assert oauth_access.render_table_module(src) == (Path(oauth_access.__file__).parent / "oauth_access_table.py").read_text(encoding="utf-8")
    for conn, d in oauth_access_table.TABLE.items():
        for a in d["access"]:
            assert a["id"] in oauth_access.LABELS, f"{conn}.{a['id']} needs an English label"


def test_shared_vectors():
    v = json.loads((ROOT / "packages/protocol/oauth-access.vectors.json").read_text(encoding="utf-8"))
    for x in v["norm"]:
        assert oauth_access.norm_scope(x["in"]) == x["out"]
    for x in v["state"]:
        st = oauth_access.state(x["conn"], x["granted"])
        assert [a["id"] for a in st if a["on"]] == x["on"], x["name"]
        assert any(not a["write"] and not a["on"] for a in st) == bool(x.get("limited")), x["name"]
    for x in v["rules"]:
        assert oauth_access.for_request(x["conn"], x["method"], x["host"], x["path"], bool(x.get("reactive"))) == x["out"], x["name"]
    for x in v["scope"]:
        assert oauth_access.for_scope(x["conn"], x["scope"]) == x["out"]


def test_granted_from_matches_control():
    assert oauth_access.granted_from({"scope": f"openid {G}gmail.readonly"}) == ["gmail.readonly", "openid"]
    assert oauth_access.granted_from({"scope": "", "authed_user": json.dumps({"scope": "chat:write,search:read"})}) == ["chat:write", "search:read"]
    assert oauth_access.granted_from({"access_token": "tok_x_123456"}) is None


def test_precheck_gmail_send_without_compose_never_calls_google(grants):
    store, _ = grants
    store["connection:google"] = {"access_token": "ya29.x", "scope": READ_ONLY}
    called = []
    out = connected.request("google", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", "POST",
                            body={"raw": "x"}, opener=lambda *a, **k: called.append(1))
    assert not called
    assert out["ok"] is False and out["error"]["code"] == "needs_access" and out["error"]["access"] == "gmail_send"
    assert "write and send email" in out["error"]["message"] and "Settings" not in out["error"]["message"]
    assert out["connect"]["id"] == "google" and "retry this same call" in out["hint"]
    assert connected.would_need_access({"connection": "google", "method": "POST", "path": "https://gmail.googleapis.com/gmail/v1/users/me/drafts"})
    assert not connected.would_need_access({"connection": "google", "method": "GET", "path": "https://gmail.googleapis.com/gmail/v1/users/me/messages"})
    # reads still go through, and old broad grants pass the precheck
    store["connection:google"] = {"access_token": "ya29.x", "scope": f"{G}gmail.modify {G}calendar {G}drive.readonly"}
    connected._PINNED.clear()
    out = connected.request("google", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", "POST", body={},
                            opener=lambda req, timeout: FakeResp(200, b'{"id":"m1"}'))
    assert out["ok"] is True


def test_reactive_refusals_per_provider(grants):
    store, reported = grants
    cases = [
        ("google", {"access_token": "tok_ya29_123456"}, "POST", "https://www.googleapis.com/calendar/v3/calendars/primary/events",
         _http_error("u", 403, {"error": {"code": 403, "errors": [{"reason": "insufficientPermissions"}]}}), "calendar_edit"),
        ("google", {"access_token": "tok_ya29_123456"}, "GET", "https://www.googleapis.com/drive/v3/files",
         _http_error("u", 403, {"error": {"details": [{"reason": "ACCESS_TOKEN_SCOPE_INSUFFICIENT"}]}}), None),
        ("microsoft", {"access_token": "tok_m_123456"}, "POST", "/me/sendMail",
         _http_error("u", 403, {"error": {"code": "ErrorAccessDenied", "message": "Access is denied."}}), "mail_send"),
        ("dropbox", {"access_token": "tok_d_123456"}, "POST", "https://content.dropboxapi.com/2/files/upload",
         _http_error("u", 401, {"error_summary": "missing_scope/", "error": {".tag": "missing_scope", "required_scope": "files.content.write"}}), "dropbox_save"),
        ("atlassian", {"access_token": "tok_a_123456"}, "POST", "/ex/jira/c1/rest/api/3/issue",
         _http_error("u", 401, {"code": 401, "message": "Unauthorized; scope does not match"}), "jira_write"),
        ("github", {"access_token": "tok_g_123456"}, "POST", "/repos/o/r/issues",
         _http_error("u", 404, {"message": "Not Found"}, {"X-OAuth-Scopes": "read:user"}), "github_repos"),
        ("x", {"access_token": "tok_x_123456"}, "POST", "/tweets",
         _http_error("u", 403, {"title": "Forbidden", "detail": "You are not permitted: missing scope tweet.write"}), "x_post"),
    ]
    for conn, values, method, path, err, want in cases:
        store[f"connection:{conn}"] = values
        connected._PINNED.clear()

        def opener(req, timeout, err=err):
            raise err
        out = connected.request(conn, path, method, body={} if method != "GET" else None, opener=opener)
        if want is None:  # a read refused with only one guessable capability unknown: still a needs_access (single off) or raw
            assert out["ok"] is False
            continue
        assert out.get("error", {}).get("code") == "needs_access", (conn, out)
        assert out["error"]["access"] == want, conn
    # a missing scope is not a broken sign-in: the card never flips to "needs attention"
    assert reported == []
    # linear: GraphQL answers 200 with a FORBIDDEN error
    store["connection:linear"] = {"access_token": "tok_l_123456"}
    out = connected.request("linear", "", "POST", body={"query": "mutation{}"}, opener=lambda req, timeout: FakeResp(200, json.dumps(
        {"errors": [{"message": "Invalid scope: write required", "extensions": {"code": "FORBIDDEN"}}]}).encode()))
    assert out["error"]["code"] == "needs_access" and out["error"]["access"] == "linear_write"


def test_refusal_no_capability_covers_is_not_supported_not_a_card(grants, monkeypatch):
    """A Drive upload: no catalog write capability covers it, so an Allow/Reconnect card would re-ask for the same
    scopes and the retry would hit the same 403. Say it isn't supported instead (no card, no loop)."""
    store, reported = grants
    monkeypatch.setattr(client, "connections_list", lambda *a, **k: [dict(c) for c in LIST])
    store["connection:google"] = {"access_token": "ya29.x", "scope": READ_ONLY}
    body = {"error": {"code": 403, "message": "Request had insufficient authentication scopes.",
                      "errors": [{"reason": "insufficientPermissions"}]}}

    def opener(req, timeout):
        raise _http_error("u", 403, body)
    out = connected.request("google", "https://www.googleapis.com/drive/v3/files", "POST", body={"name": "x"}, opener=opener)
    assert out["error"]["code"] == "not_supported" and "connect" not in out
    assert "reconnect" in out["hint"] and reported == []
    # read access unticked at consent: the card's Allow restores it (a real change), so it stays
    store["connection:google"] = {"access_token": "ya29.x", "scope": f"openid {G}gmail.readonly {G}calendar.readonly"}
    out = connected.request("google", "https://www.googleapis.com/drive/v3/files", "POST", body={"name": "x"}, opener=opener)
    assert out["error"]["code"] == "missing_scope" and out["connect"]["need"] == "permission"


def test_dropbox_real_auth_failure_still_reported(grants):
    store, reported = grants
    store["connection:dropbox"] = {"access_token": "tok_d_123456"}

    def opener(req, timeout):
        raise _http_error("u", 401, {"error_summary": "invalid_access_token/", "error": {".tag": "invalid_access_token"}})
    out = connected.request("dropbox", "/files/list_folder", "POST", body={"path": ""}, opener=opener)
    assert out["status"] == 401 and reported == ["dropbox"]


def test_github_private_repos_note(grants):
    store, _ = grants
    store["connection:github"] = {"access_token": "tok_g_123456", "scope": "read:user"}
    out = connected.request("github", "/user/repos", opener=lambda req, timeout: HdrResp(200, b"[]", {"X-OAuth-Scopes": "read:user"}))
    assert out["ok"] and "github_repos" in out["note"]
    store["connection:github"] = {"access_token": "tok_g_123456", "scope": "repo,read:user"}
    connected._PINNED.clear()
    out = connected.request("github", "/user/repos", opener=lambda req, timeout: HdrResp(200, b"[]"))
    assert "note" not in out


def test_connectors_row_lists_access_and_what_to_ask_first():
    from hermes_cloud.hermes_plugin import connectors
    off = {"id": "google", "name": "Google", "kind": "oauth", "state": "connected", "configured": True,
           "access": [{"id": "gmail_read", "on": True, "write": False}, {"id": "gmail_send", "on": False, "write": True}]}
    row = connectors._row(off)
    assert row["access"] == ["gmail_read"] and row["ask_first"] == ["gmail_send"]


def test_org_policy_skip_is_pinned_until_the_call_stops(grants):
    """policy.py skips org approval only for a call that stops at needs_access. Allowing the access between the hook and
    the call must not let that same call through unapproved; the next call is checked from scratch."""
    store, _ = grants
    store["connection:google"] = {"access_token": "ya29.x", "scope": READ_ONLY}
    url = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"
    assert connected.would_need_access({"connection": "google", "method": "POST", "path": url})
    store["connection:google"] = {"access_token": "ya29.x", "scope": READ_ONLY + f" {G}gmail.compose"}  # user taps Allow
    called = []
    out = connected.request("google", url, "POST", body={"raw": "x"}, opener=lambda *a, **k: called.append(1))
    assert not called and out["error"]["code"] == "needs_access"
    # the retry: the hook reads the grant fresh (no stale cache), sees it allowed, so org policy runs as usual
    assert not connected.would_need_access({"connection": "google", "method": "POST", "path": url})
    out = connected.request("google", url, "POST", body={"raw": "x"}, opener=lambda req, timeout: FakeResp(200, b'{"id":"m1"}'))
    assert out["ok"] is True


# --------------------------------------------------------------------------- Connect card (connect-card-in-chat)
LIST = [{"id": "google", "name": "Google", "kind": "oauth", "state": "connected", "account": "a@b.c", "configured": True},
        {"id": "github", "name": "GitHub", "kind": "oauth", "state": "not_connected", "configured": True},
        {"id": "slack", "name": "Slack", "kind": "oauth", "state": "connected", "configured": True}]


@pytest.fixture
def conns(monkeypatch):
    monkeypatch.setattr(client, "connections_list", lambda *a, **k: [dict(c) for c in LIST])
    monkeypatch.setattr(client, "report_auth_failure", lambda c: None)


def _raises(code: int, body: dict):
    def opener(req, timeout):
        raise urllib.error.HTTPError(req.full_url, code, "no", {}, io.BytesIO(json.dumps(body).encode()))
    return opener


def test_not_connected_carries_the_connect_card(vault, conns):
    out = connected.request("dropbox", "/files/list_folder", "POST", body={"path": ""})
    assert out["error"]["code"] == "not_connected"
    del vault["connection:github"]
    out = connected.request("github", "/user")
    assert out["error"]["code"] == "not_connected" and "Connect button" in out["error"]["message"]
    assert out["connect"] == {"id": "github", "name": "GitHub", "need": "connect"}
    assert "Settings" not in json.dumps(out)


def test_unconfigured_connection_says_so_instead_of_a_card(vault, monkeypatch):
    rows = [dict(c, configured=False) if c["id"] == "github" else dict(c) for c in LIST]
    monkeypatch.setattr(client, "connections_list", lambda *a, **k: rows)
    monkeypatch.setattr(client, "report_auth_failure", lambda c: None)
    del vault["connection:github"]
    out = connected.request("github", "/user")
    assert out["error"]["code"] == "not_connected" and "connect" not in out
    assert "can't be connected on this Vixi yet" in out["hint"] and "offer another way" in out["hint"]
    out = connected.request("github", "/user", opener=_raises(401, {"message": "Bad credentials"}))
    assert "connect" not in out and "can't be connected on this Vixi yet" in out["hint"]
    assert "Settings" not in json.dumps(out)


def test_google_scope_403_is_missing_scope_with_a_permission_card(vault, conns):
    vault["connection:google"] = {"access_token": "ya29.tok"}
    body = {"error": {"code": 403, "status": "PERMISSION_DENIED", "message": "Request had insufficient authentication scopes.",
                      "details": [{"reason": "ACCESS_TOKEN_SCOPE_INSUFFICIENT"}]}}
    out = connected.request("google", "https://www.googleapis.com/calendar/v3/calendars/primary/events", opener=_raises(403, body))
    assert out["error"]["code"] == "missing_scope" and out["connect"]["need"] == "permission"
    assert "Reconnect button" in out["hint"]
    # A plain 403 (a file the user may not see) is not a permission problem: no card.
    plain = {"error": {"code": 403, "message": "The user does not have sufficient permissions for this file.",
                       "errors": [{"reason": "forbidden"}]}}
    out = connected.request("google", "https://www.googleapis.com/drive/v3/files/x", opener=_raises(403, plain))
    assert "connect" not in out and not out["ok"]


def test_401_gives_reconnect(vault, conns):
    out = connected.request("github", "/user", opener=_raises(401, {"message": "Bad credentials"}))
    assert out["connect"]["need"] == "reconnect" and out["status"] == 401


def test_slack_missing_scope_gives_the_card(vault, conns):
    vault["connection:slack"] = {"access_token": "xoxp-1"}

    def opener(req, timeout):
        return FakeResp(200, json.dumps({"ok": False, "error": "missing_scope", "needed": "search:read"}).encode())
    out = connected.request("slack", "search.messages", query={"query": "x"}, opener=opener)
    # least privilege (UX-CONN-6): a Slack missing_scope is a needs_access with a one-tap Allow card, never a broken sign-in
    assert out["error"]["code"] == "needs_access" and out["error"]["access"] == "slack_read"
    assert out["connect"] == {"id": "slack", "name": "Slack", "need": "permission", "access": "slack_read"}
    assert "Allow button" in out["hint"]


def test_on_telegram_the_card_becomes_a_link(vault, conns, monkeypatch):
    monkeypatch.setenv("HERMES_SESSION_PLATFORM", "telegram")
    rows = [dict(c, connectUrl=f"https://vixi.test/app/connections?connect={c['id']}") for c in LIST]
    monkeypatch.setattr(client, "connections_list", lambda *a, **k: rows)
    del vault["connection:github"]
    out = connected.request("github", "/user")
    assert out["link"] == "https://vixi.test/app/connections?connect=github" and out["link"] in out["hint"]


def test_probe_custom_api_hint_names_no_menu_path(monkeypatch):
    monkeypatch.setattr(connected, "_send", lambda *a, **k: {"ok": False, "status": 401})
    hint = connected.probe_custom_api()["hint"]
    assert 'connectors(action="connect", id="custom_api")' in hint
    assert "Connections" not in hint and "→" not in hint


def test_provider_4xx_carries_the_connection_guide(vault, monkeypatch):
    # R3-C3: a 400/404/405/422 comes back with that connection's section of its accounts/* leaf (the call that
    # follows needs no skill_find); a 2xx, a 401 and not_connected carry none.
    from hermes_cloud.hermes_plugin import skills
    tree = skills.Tree(skills.shipped_root())
    monkeypatch.setattr(skills, "live", lambda: type("L", (), {"tree": staticmethod(lambda: tree)})())
    monkeypatch.setattr(client, "report_auth_failure", lambda c: None)
    vault["connection:google"] = {"access_token": "ya29.secret"}
    codes = iter((400, 404, 200, 401))

    def opener(req, timeout):
        code = next(codes)
        if code == 200:
            return FakeResp(200, b"{}")
        raise urllib.error.HTTPError(req.full_url, code, "no", {}, io.BytesIO(b'{"error": {"message": "bad"}}'))
    gmail = connected.request("google", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", "POST",
                              body={"raw": "x"}, opener=opener)
    assert gmail["status"] == 400 and gmail["guide"].startswith("## Gmail") and len(gmail["guide"]) <= 1200
    cal = connected.request("google", "/calendar/v3/calendars/primary/event", opener=opener)
    assert cal["status"] == 404 and cal["guide"].startswith("## Calendar") and "## Gmail" not in cal["guide"]
    assert "guide" not in connected.request("google", "/calendar/v3/calendars/primary/events", opener=opener)
    assert "guide" not in connected.request("google", "/gmail/v1/users/me/profile", opener=opener)
    missing = connected.request("notion", "/v1/search", "POST", opener=opener)
    assert missing["error"]["code"] == "not_connected" and "guide" not in missing


def test_guide_picks_the_tracker_section_and_never_setup():
    from hermes_cloud.hermes_plugin import skills
    tree = skills.Tree(skills.shipped_root())
    jira = connected.guide("atlassian", "https://api.atlassian.com/ex/jira/x/rest/api/3/search", tree)
    assert jira.startswith("## Jira and Confluence") and "Setup (for the user)" not in jira
    assert connected.guide("no_such_connection", "https://x.example/a", tree) == ""
    for cid in connected.PROVIDERS:
        g = connected.guide(cid, "https://example.invalid/v1/thing", tree)
        assert len(g) <= connected.GUIDE_MAX_CHARS and "## Setup" not in g, cid


# ---- R5-C2: ids the model cannot know are filled in by connected_api
SITE = "11111111-2222-3333-4444-555555555555"


@pytest.fixture
def ids_home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    return tmp_path


def _recorder(routes):
    seen = []

    def opener(req, timeout):
        seen.append((req.get_method(), req.full_url, req.data))
        for key, (status, body) in routes.items():
            if key in req.full_url:
                return FakeResp(status, json.dumps(body).encode())
        return FakeResp(200, b"{}")
    return opener, seen


def test_atlassian_cloudid_is_filled_and_cached(vault, ids_home):
    vault["connection:atlassian"] = {"access_token": "atl_tok_9f2"}
    opener, seen = _recorder({"accessible-resources": (200, [{"id": SITE, "name": "acme", "url": "https://acme.atlassian.net"}]),
                              "/search/jql": (200, {"issues": []})})
    out = connected.request("atlassian", "/ex/jira/{cloudid}/rest/api/3/search/jql", query={"jql": "assignee=currentUser()"},
                            opener=opener)
    assert out["ok"] and seen[-1][1].startswith(f"https://api.atlassian.com/ex/jira/{SITE}/rest/api/3/search/jql?")
    assert (ids_home / ".hermes-cloud/conn-ids.json").is_file()
    seen.clear()
    connected.request("atlassian", "/ex/jira/rest/api/3/myself", opener=opener)       # no id at all: inserted, cached
    assert [u for _, u, _ in seen] == [f"https://api.atlassian.com/ex/jira/{SITE}/rest/api/3/myself"]


def test_atlassian_several_sites_pick_by_account_or_list(vault, ids_home):
    vault["connection:atlassian"] = {"access_token": "atl_tok_9f2"}
    two = [{"id": SITE, "name": "acme", "url": "https://acme.atlassian.net"},
           {"id": "99999999-2222-3333-4444-555555555555", "name": "side", "url": "https://side.atlassian.net"}]
    opener, seen = _recorder({"accessible-resources": (200, two)})
    out = connected.request("atlassian", "/ex/jira/{cloudid}/rest/api/3/myself", opener=opener)
    assert out["error"]["code"] == "choose_site" and [s["name"] for s in out["sites"]] == ["acme", "side"]
    connected.request("atlassian", "/ex/jira/{cloudid}/rest/api/3/myself", opener=opener, account="side")
    assert "/ex/jira/99999999-" in seen[-1][1]


def test_atlassian_stale_cached_site_is_looked_up_again(vault, ids_home):
    vault["connection:atlassian"] = {"access_token": "atl_tok_9f2"}
    connected.ids_put("atlassian", [{"id": "00000000-0000-0000-0000-000000000000", "name": "old", "url": ""}])
    opener, seen = _recorder({"/ex/jira/00000000-": (404, {}), "accessible-resources": (200, [{"id": SITE, "name": "acme", "url": ""}]),
                              f"/ex/jira/{SITE}": (200, {"ok": 1})})
    out = connected.request("atlassian", "/ex/jira/{cloudid}/rest/api/3/myself", opener=opener)
    assert out["ok"] and len(seen) == 3


def test_slack_channel_name_becomes_its_id(vault, ids_home):
    vault["connection:slack"] = {"access_token": "xoxp"}
    opener, seen = _recorder({"conversations.list": (200, {"ok": True, "channels": [{"id": "C0ENG", "name": "eng"}]}),
                              "chat.postMessage": (200, {"ok": True})})
    out = connected.request("slack", "chat.postMessage", "POST", body={"channel": "#eng", "text": "deploy done"}, opener=opener)
    assert out["ok"] and json.loads(seen[-1][2])["channel"] == "C0ENG"
    seen.clear()
    connected.request("slack", "conversations.history", query={"channel": "eng"}, opener=opener)   # cached: one call
    assert len(seen) == 1 and "channel=C0ENG" in seen[0][1]
    seen.clear()
    connected.request("slack", "conversations.history", query={"channel": "C0ABCDEF"}, opener=opener)  # an id: untouched
    assert len(seen) == 1 and "channel=C0ABCDEF" in seen[0][1]


def test_spotify_play_without_an_active_device(vault, ids_home):
    vault["connection:spotify"] = {"access_token": "sp"}
    calls = []

    def opener(req, timeout):
        calls.append(req.full_url)
        if req.full_url.endswith("/me/player/devices"):
            return FakeResp(200, json.dumps({"devices": [{"id": "dev1", "name": "Phone", "type": "Smartphone"}]}).encode())
        if "device_id=dev1" in req.full_url:
            return FakeResp(204, b"")
        raise urllib.error.HTTPError(req.full_url, 404, "no device", {}, io.BytesIO(b'{"error":{"reason":"NO_ACTIVE_DEVICE"}}'))
    out = connected.request("spotify", "/me/player/play", "PUT", body={"context_uri": "spotify:playlist:x"}, opener=opener)
    assert out["ok"] and calls[-1].endswith("/me/player/play?device_id=dev1")


def test_spotify_lists_devices_when_it_cannot_choose(vault, ids_home):
    vault["connection:spotify"] = {"access_token": "sp"}

    def opener(req, timeout):
        if req.full_url.endswith("/me/player/devices"):
            return FakeResp(200, json.dumps({"devices": [{"id": "a", "name": "Mac"}, {"id": "b", "name": "Phone"}]}).encode())
        raise urllib.error.HTTPError(req.full_url, 404, "no device", {}, io.BytesIO(b"{}"))
    out = connected.request("spotify", "/me/player/play", "PUT", opener=opener)
    assert not out["ok"] and [d["id"] for d in out["devices"]] == ["a", "b"] and "device_id" in out["hint"]


# --------------------------------------------------------------------------- security lane 2026-11-14
def _redirect(handler, src_url, dest, headers, code=302):
    import urllib.request
    req = urllib.request.Request(src_url, headers=headers)
    req.vixi_hosts = frozenset({"api.github.com"})
    req.vixi_secret_headers = ("Authorization",)
    return handler.redirect_request(req, io.BytesIO(b""), code, "Found", {}, dest)


def test_redirect_keeps_the_token_only_on_the_providers_hosts():
    h = connected._SafeRedirect()
    same = _redirect(h, "https://api.github.com/a", "https://api.github.com/b", {"Authorization": "Bearer t", "Accept": "x"})
    assert same.get_header("Authorization") == "Bearer t"
    away = _redirect(h, "https://api.github.com/a", "https://codeload.github.com/z.zip", {"Authorization": "Bearer t", "Accept": "x"})
    assert away.get_header("Authorization") is None and away.get_header("Accept") == "x"
    # and it stays off on a hop back to the provider (the second redirect came from a foreign host)
    back = h.redirect_request(away, io.BytesIO(b""), 302, "Found", {}, "https://api.github.com/c")
    assert back.get_header("Authorization") is None
    with pytest.raises(urllib.error.HTTPError):
        _redirect(h, "https://api.github.com/a", "http://api.github.com/b", {"Authorization": "Bearer t"})


def test_custom_api_header_is_stripped_on_a_foreign_redirect():
    import urllib.request
    h = connected._SafeRedirect()
    req = urllib.request.Request("https://api.example.com/x", headers={"X-Api-Key": "k1"})
    req.vixi_hosts, req.vixi_secret_headers = frozenset({"api.example.com"}), ("Authorization", "X-Api-Key")
    new = h.redirect_request(req, io.BytesIO(b""), 302, "Found", {}, "https://cdn.other.net/x")
    assert new.get_header("X-api-key") is None


def test_send_tags_the_request_with_its_hosts(vault):
    seen = {}

    def opener(req, timeout):
        seen["hosts"], seen["secret"] = req.vixi_hosts, req.vixi_secret_headers
        return FakeResp(200, b"{}")
    connected.request("github", "/user", opener=opener)
    assert seen == {"hosts": frozenset({"api.github.com"}), "secret": ("Authorization",)}
    assert connected.request.__defaults__ and connected._urlopen in connected.request.__defaults__


def test_reddit_form_body_and_twilio_account_sid(vault):
    vault["connection:reddit"] = {"access_token": "rd_x"}
    vault["connection:twilio"] = {"api_key": "tw_secret", "account_sid": "AC123"}
    seen = []

    def opener(req, timeout):
        seen.append((req.full_url, dict(req.header_items()), req.data))
        return FakeResp(200, b"{}")
    connected.request("reddit", "/api/submit", "POST", body={"sr": "test", "kind": "self", "title": "Hi"}, opener=opener)
    assert seen[-1][2] == b"sr=test&kind=self&title=Hi"
    assert seen[-1][1]["Content-type"] == "application/x-www-form-urlencoded"
    connected.request("twilio", "/Accounts/{AccountSid}/Messages.json", "POST", body={"To": "+1", "Body": "x"}, opener=opener)
    assert seen[-1][0] == "https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json"


def test_docusign_uses_the_environment_that_signed_the_token_in(vault, monkeypatch):
    monkeypatch.delenv("DOCUSIGN_ENV", raising=False)
    seen = []

    def opener(req, timeout):
        seen.append(req.full_url)
        return FakeResp(200, b"{}")
    vault["connection:docusign"] = {"access_token": "ds", "oauth_host": "account.docusign.com"}
    connected.request("docusign", "/userinfo", opener=opener)
    assert seen[-1] == "https://account.docusign.com/oauth/userinfo"
    vault["connection:docusign"] = {"access_token": "ds"}
    connected.request("docusign", "/userinfo", opener=opener)
    assert seen[-1] == "https://account-d.docusign.com/oauth/userinfo"
    monkeypatch.setenv("DOCUSIGN_ENV", "production")
    connected.request("docusign", "/userinfo", opener=opener)
    assert seen[-1] == "https://account.docusign.com/oauth/userinfo"
    vault["connection:docusign"] = {"access_token": "ds", "oauth_host": "evil.example"}
    connected.request("docusign", "/userinfo", opener=opener)
    assert seen[-1] == "https://account.docusign.com/oauth/userinfo"


def test_tasks_capability_for_google_and_microsoft():
    assert oauth_access.for_request("google", "POST", "tasks.googleapis.com", "/tasks/v1/lists/x/tasks") == "tasks_edit"
    assert oauth_access.for_request("microsoft", "PATCH", "graph.microsoft.com", "/v1.0/me/todo/lists/a/tasks/b") == "tasks_edit"
    assert connected.resolve_url("google", "https://tasks.googleapis.com/tasks/v1/users/@me/lists").startswith("https://tasks.")
    assert oauth_access.label("tasks_edit") == "see and change your tasks"


def test_stray_custom_api_probe_gets_no_connect_card(vault, conns):
    """QA r5 #41: connected_api(connection='custom_api') with no saved API put a Connect sheet in a plain computer chat.
    Only connectors(action='connect', id='custom_api') sets one up; other connections keep their card."""
    out = connected._with_card("custom_api", {"ok": False, "error": {"code": "not_connected", "message": "x"}})
    assert "connect" not in out and "card" not in out
    assert 'connectors(action="connect", id="custom_api")' in out["hint"]
    out = connected._with_card("github", {"ok": False, "error": {"code": "not_connected", "message": "x"}})
    assert out["connect"]["id"] == "github" and out["connect"]["need"] == "connect"
