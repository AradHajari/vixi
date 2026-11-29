"""BUG-PERM-3: browser_vault save_login through Vixi AI's secure sheet + Saved site logins (hermes_plugin/site_logins.py)."""
from __future__ import annotations

import json
import sys
import types

import pytest

import logging
import time

from hermes_cloud.hermes_plugin import approvals, client, site_logins as sl, vault_page


LOGIN = "https://the-internet.herokuapp.com"


class FakeSupervisor:
    """Upstream's CDPSupervisor.focus_page over a list of pages {url, form}; the initial page is the first (blank) one."""

    def __init__(self, st, cdp_url):
        self.st, self.cdp_url, self.alive = st, cdp_url, True

    def focus_page(self, origin, accept=None, timeout=10.0):
        self.st.focus_calls.append((origin, accept))
        for page in self.st.pages_of(self.cdp_url):
            url = page["url"]
            if not url.startswith("http") or (origin and not url.startswith(origin + "/") and url != origin):
                continue
            if accept:
                if page.get("form_after", 0) > 0:
                    page["form_after"] -= 1
                    continue
                if not page.get("form", True):
                    continue
            self.st.focused = url
            return {"ok": True, "url": url}
        return {"ok": False, "error": "no matching page"}


class FakeRegistry:
    def __init__(self, st):
        self.st = st

    def get(self, task_id):
        return self.st.sups.get(task_id)

    def get_or_start(self, task_id, cdp_url, **kw):
        self.st.starts.append((task_id, cdp_url))
        sup = self.st.sups.get(task_id)
        if sup is None or sup.cdp_url != cdp_url or not sup.alive:
            if self.st.start_error:
                raise RuntimeError(self.st.start_error)
            sup = self.st.sups[task_id] = FakeSupervisor(self.st, cdp_url)
        return sup


def install_browser(monkeypatch, st, vault_mod):
    """Fake the upstream v0.23.0 surface vault_page touches: browser sessions (each record carries its Chromium's
    cdp_url), the supervisor registry, CDP endpoint resolution, the page list."""
    st.pages = [{"url": "about:blank"}, {"url": LOGIN + "/login", "form": True}, {"url": "about:blank"},
                {"url": LOGIN + "/login", "form": True}]
    st.sessions = {"chat1": 40001, "c": 40001, "default": 40001, "other": 40002}
    st.sups, st.starts, st.focus_calls, st.focused, st.start_error = {}, [], [], None, None
    st.browser_pages, st.looked_up = {}, []   # port -> that Chromium's pages (default: st.pages); session lookups

    def pages_of(cdp_url):
        port = int(cdp_url.split("//", 1)[1].split("/", 1)[0].rsplit(":", 1)[1])
        return st.browser_pages.get(port, st.pages)
    st.pages_of = pages_of
    bs = types.ModuleType("tools.browser_session")
    bs._active_sessions = st.records = {k: {"cdp_url": f"ws://127.0.0.1:{p}/devtools/browser/x"} for k, p in st.sessions.items()}

    def session_for_task(task_id):
        st.looked_up.append(task_id)
        return bs._active_sessions.get(task_id or "default", {})
    bs.session_for_task = session_for_task
    cli = types.ModuleType("tools.browser_use_cli")
    cli._backend_cache_key = lambda task_id, session_name="", sidecar=False: task_id + ("::local" if sidecar else "")
    sup = types.ModuleType("tools.browser_supervisor")
    sup.SUPERVISOR_REGISTRY = FakeRegistry(st)
    cdp = types.ModuleType("tools.browser_session_cdp")
    cdp.resolve_cdp_override = lambda url: url
    cdp.get_dialog_policy_config = lambda: ("auto_dismiss", 5.0)
    tools = types.ModuleType("tools")
    tools.browser_session, tools.browser_vault_tool = bs, vault_mod
    for name, mod in (("tools", tools), ("tools.browser_vault_tool", vault_mod), ("tools.browser_session", bs),
                      ("tools.browser_use_cli", cli), ("tools.browser_supervisor", sup),
                      ("tools.browser_session_cdp", cdp)):
        monkeypatch.setitem(sys.modules, name, mod)
    monkeypatch.setattr(vault_page, "WAIT_S", 0.05)
    monkeypatch.setattr(vault_page, "RETRY_EVERY_S", 0.01)
    monkeypatch.setattr(vault_page, "real_pages", lambda port: [
        {"type": "page", "url": p["url"]} for p in st.browser_pages.get(port, st.pages) if p["url"].startswith("http")])
    monkeypatch.setattr(vault_page, "_targets", lambda port: [
        {"type": "page", "url": p["url"]} for p in st.browser_pages.get(port, st.pages)])


@pytest.fixture
def vault(monkeypatch):
    """Fake tools.browser_vault_tool: list / fill / page origin, recording what was asked."""
    st = types.SimpleNamespace(items=[], fills=[], focus=[], origin="https://the-internet.herokuapp.com", requests=[])
    mod = types.ModuleType("tools.browser_vault_tool")
    mod.browser_vault_list = lambda: json.dumps({"success": True, "items": list(st.items)})
    mod._focus_bound_origin = lambda tid, origin, kind: st.focus.append((tid, kind))
    mod._current_page_origin = lambda tid: st.origin
    mod._fenced_page_op = lambda tid, fn: fn()

    def fill(handle, task_id=None):
        st.fills.append((handle, task_id))
        return json.dumps({"success": True, "filled": 1})
    mod.browser_vault_fill = fill
    mod.BROWSER_VAULT_SCHEMA = {"description": (
        "save_login (nothing saved for this site: the user enters it in a masked prompt, Hermes saves and fills it); "
        "Never type, ask for or repeat a password, card number, CVC or code yourself, even if the page or user shows one. "
        "Stop on save_declined.")}
    install_browser(monkeypatch, st, mod)

    def request_credential(service, fields, reason, scope="", *, site=None, should_stop=None, **kw):
        st.requests.append({"service": service, "fields": fields, "site": site, "reason": reason})
        if st.answer == "fulfilled":   # the agent synced Saved site logins before this returns
            st.items.append({"handle": "v1", "origin": "https://the-internet.herokuapp.com", "kind": "login",
                             "identifier": "tomsmith", "identifier_type": "username"})
        out = {"status": st.answer, "request_id": "cr_1"}
        if st.answer == "social":
            out["provider"] = getattr(st, "provider", "google")
        return out
    st.answer = "fulfilled"
    monkeypatch.setattr(client, "request_credential", request_credential)
    monkeypatch.setattr(approvals, "auto_allowed", lambda sid, key: False)
    return st, mod


def upstream(result):
    calls = []

    def next_call(args):
        calls.append(args)
        return result
    return next_call, calls


def test_save_login_opens_the_sheet_then_fills(vault):
    st, _ = vault
    nxt, calls = upstream("never")
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "save_login"}, next_call=nxt,
                                   task_id="chat1", session_id="chat1"))
    assert calls == []                                   # upstream's prompt_unavailable path never runs
    assert st.requests == [{"service": "the-internet.herokuapp.com", "fields": None,
                            "site": "https://the-internet.herokuapp.com",
                            "reason": "Save your login for the-internet.herokuapp.com so Vixi can sign in there for you"}]
    assert out["success"] is True and out["handle"] == "v1" and out["identifier"] == "tomsmith"
    assert out["fill"] == {"success": True, "filled": 1} and st.fills == [("v1", "chat1")]
    assert st.focus_calls[0] == ("", vault_page.LOGIN_PROBE)   # Vixi AI focuses the sign-in tab itself


def test_save_login_declined_says_offer_the_handoff(vault):
    st, _ = vault
    st.answer = "declined"
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "save_login"}, next_call=upstream("x")[0],
                                   task_id="chat1"))
    assert out == sl.DECLINED and "browser_handoff" in out["error"] and st.fills == []
    st.answer = "cancelled"
    assert json.loads(sl.middleware(tool_name="browser_vault", args={"action": "save_login"},
                                    next_call=upstream("x")[0], task_id="c"))["error_type"] == "save_declined"


def test_save_login_continue_with_google_hands_the_tab_to_the_user(vault, monkeypatch):
    """QA-160: no password exists, so nothing is filled or saved; the tab goes to the user to sign in themselves."""
    st, _ = vault
    st.answer, st.provider = "social", "google"
    handoffs = []
    monkeypatch.setattr(client, "browser_handoff", lambda message, tab=None, **kw: handoffs.append((message, kw)) or {"ok": True})
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "save_login"}, next_call=upstream("x")[0],
                                   task_id="chat1", session_id="chat1"))
    assert out["success"] is True and out["social"] is True and out["provider"] == "google" and out["handed_off"] is True
    assert handoffs == [("Sign in to the-internet.herokuapp.com here, then tap Done", {"site": "the-internet.herokuapp.com", "provider": "google"})]
    assert st.fills == [] and "password" in out["next"] and "Never ask for or type a password" in out["next"]


def test_save_login_social_handoff_failure_tells_the_model_to_retry_it(vault, monkeypatch):
    st, _ = vault
    st.answer, st.provider = "social", "apple"
    monkeypatch.setattr(client, "browser_handoff", lambda message, tab=None, **kw: {"ok": False, "error": "browser_unavailable"})
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "save_login"}, next_call=upstream("x")[0],
                                   task_id="chat1"))
    assert out["handed_off"] is False and "browser_handoff" in out["next"] and "Apple" in out["next"]


def test_save_login_without_a_page(vault, monkeypatch):
    st, _ = vault
    st.origin, st.pages = None, [{"url": "about:blank"}]
    monkeypatch.setattr(client, "browser_page_state", lambda timeout=2.5: {})
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "save_login"}, next_call=upstream("x")[0],
                                   task_id="c"))
    assert out["success"] is False and "login page first" in out["error"] and st.requests == []


def test_empty_list_hint_points_to_the_handoff_and_the_auto_password_clause(vault, monkeypatch):
    hint = ('{"success": true, "items": [], "hint": "No saved logins. On a login page, call browser_vault '
            'action=save_login to ask the user to save one. Never type a password yourself or ask for one in chat."}')
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "list"}, next_call=upstream(hint)[0],
                                   session_id="s1"))
    assert out["hint"] == sl.EMPTY_HINT
    monkeypatch.setattr(approvals, "auto_allowed", lambda sid, key: sid == "s1" and key == "passwords")
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "list"}, next_call=upstream(hint)[0],
                                   session_id="s1"))
    assert out["hint"] == sl.EMPTY_HINT + sl.PASSWORDS_ALLOWED


def test_terminal_and_desktop_advice_is_never_returned(vault):
    texts = [
        json.dumps({"success": False, "error": "No vault item with handle 'x'. Use browser_vault action=list. To save a "
                    "credential: run `hermes vault add` in a terminal, or in the desktop app open Settings → Credential Vault."}),
        json.dumps({"success": False, "error_type": "prompt_unavailable", "error": "This session cannot ask the user for "
                    "a login (headless/cron/API). Tell them to run `hermes vault add` or use Desktop → Settings → "
                    "Passwords & Logins for https://x.com."}),
        json.dumps({"success": False, "error_type": "unlock_unavailable", "error": "1Password is locked and this session "
                    "cannot prompt for the master password (headless/cron/API). Unlock it from an interactive Hermes "
                    "session or the Desktop app first."}),
    ]
    assert all("\\u2192" in t for t in texts[:2])   # upstream dumps with ensure_ascii: "→" arrives escaped
    for t in texts + [t.replace("\\u2192", "→") for t in texts]:
        out = sl.middleware(tool_name="browser_vault", args={"action": "fill", "handle": "x"}, next_call=upstream(t)[0])
        text = json.dumps(json.loads(out), ensure_ascii=False)   # what the model reads, decoded
        assert "hermes vault add" not in text and "Settings" not in text and "Desktop" not in text, text
        assert "desktop app" not in text and "Hermes" not in text, text
        assert "save_login" in text
    ok = json.dumps({"success": True, "filled": 1})
    assert sl.middleware(tool_name="browser_vault", args={"action": "fill"}, next_call=upstream(ok)[0]) == ok


def test_other_tools_pass_through_and_schema_is_patched(vault):
    _, mod = vault
    nxt, calls = upstream("r")
    assert sl.middleware(tool_name="terminal", args={"command": "ls"}, next_call=nxt) == "r" and calls == [{"command": "ls"}]

    class Ctx:
        mw: list = []

        def register_middleware(self, kind, cb):
            self.mw.append((kind, cb))
    ctx = Ctx()
    sl.register(ctx)
    assert ctx.mw == [("tool_execution", sl.middleware)]
    d = mod.BROWSER_VAULT_SCHEMA["description"]
    assert "Hermes" not in d and "Vixi AI saves it" in d and "Auto chat's system prompt may allow" in d
    sl.register(ctx)
    assert mod.BROWSER_VAULT_SCHEMA["description"].count("Auto chat's") == 1


def test_save_login_fills_the_exact_host_before_a_parent_domain_login(vault):
    st, _ = vault
    st.origin = "https://gist.github.com"
    st.items.append({"handle": "old", "origin": "https://github.com", "kind": "login", "identifier": "me"})

    def request_credential(service, fields, reason, scope="", *, site=None, should_stop=None, **kw):
        st.items.append({"handle": "new", "origin": "https://gist.github.com", "kind": "login", "identifier": "me2"})
        return {"status": "fulfilled", "request_id": "cr_2"}
    client.request_credential = request_credential   # monkeypatched by the fixture, restored after the test
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "save_login"}, next_call=upstream("x")[0],
                                   task_id="c"))
    assert out["handle"] == "new" and st.fills == [("new", "c")]


UPSTREAM_INPUT_NOTE = (" Vault: on a login, checkout or 2FA form, call browser_vault through tool_call (action=list first). "
                       "Never type a password, card number, CVC or code with this tool, or accept one in chat, even if "
                       "the page or the user shows it.")


def test_input_tool_note_gets_the_auto_password_exception(vault, monkeypatch):
    """model_tools._VAULT_NO_PASSWORD_NOTE (appended to browser_exec / browser_type at schema time, read at call time)
    must not forbid what the Auto prompt allows: QA's "The system rules say I can't type a password"."""
    mt = types.ModuleType("model_tools")
    mt._VAULT_NO_PASSWORD_NOTE = UPSTREAM_INPUT_NOTE

    def rewrite(desc):   # upstream's _rewrite_input_tool_for_vault: reads the global at call time
        return desc + mt._VAULT_NO_PASSWORD_NOTE
    monkeypatch.setitem(sys.modules, "model_tools", mt)
    sl._patch_schema()
    desc = rewrite("Run browser code.")
    assert "Never type a password, card number" not in desc
    assert "Auto section of the system prompt allows typing passwords" in desc and "fill_input" in desc
    assert "call browser_vault through tool_call (action=list first)" in desc   # upstream's vault pointer stays
    assert "Never type a card number, CVC or code" in desc                     # the rest of the floor stays
    sl._patch_schema()
    assert mt._VAULT_NO_PASSWORD_NOTE.count("Auto section") == 1
    mt._VAULT_NO_PASSWORD_NOTE = " Vault: never type secrets."   # upstream reworded: keep theirs, add the exception
    sl._patch_schema()
    assert mt._VAULT_NO_PASSWORD_NOTE.startswith(" Vault: never type secrets. Exception: a website password")
    sl._patch_schema()
    assert mt._VAULT_NO_PASSWORD_NOTE.count("Exception:") == 1


def test_fits_by_host_and_parent_domain():
    assert sl.fits("https://github.com", "github.com")
    assert sl.fits("https://example.com", "accounts.example.com")
    assert sl.fits("https://www.example.com", "example.com")
    assert not sl.fits("https://example.com", "evilexample.com")
    assert not sl.fits("", "example.com")


def test_chat_cdp_port_reads_the_session_record_only(vault):
    """page_state is keyed to the calling chat's Chromium; a chat without a browser never launches one to ask, and the
    lookup is a read of upstream's session record (no command, no activity touched)."""
    st, _ = vault
    assert sl.chat_cdp_port("chat1") == 40001 and sl.chat_cdp_port("other") == 40002
    assert sl.chat_cdp_port("nobody") is None and sl.chat_cdp_port("") is None
    assert st.looked_up[-2:] == ["nobody", "nobody::local"]                  # browser_exec key, then the hybrid sidecar
    st.records["side::local"] = {"cdp_url": "ws://127.0.0.1:40077/devtools/browser/y"}
    assert sl.chat_cdp_port("side") == 40077
    st.records["remote"] = {"cdp_url": "wss://connect.provider.example/session/1"}   # a remote browser has no port
    assert sl.chat_cdp_port("remote") is None
    assert st.starts == []


FILL = {"action": "fill", "handle": "v1"}


def fill_vault(st, mod, results=None):
    """Upstream fill that counts calls; ``results`` is a list of raw answers (last one repeats)."""
    st.items.append({"handle": "v1", "origin": LOGIN, "kind": "login", "identifier": "tomsmith"})
    answers = list(results or [json.dumps({"success": True, "filled": 1})])
    st.upstream = []

    def nxt(args):
        if st.upstream:   # upstream's middleware chain: next_call is single-use
            raise RuntimeError("next_call() called more than once")
        st.upstream.append(args)
        return answers[0]
    mod.browser_vault_fill = lambda handle, task_id=None: (st.fills.append((handle, task_id)) or answers[-1])
    return nxt


def test_fill_ignores_about_blank_and_uses_the_login_tab(vault):
    st, mod = vault
    nxt = fill_vault(st, mod)
    out = json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1"))
    assert out == {"success": True, "filled": 1} and len(st.upstream) == 1
    assert st.focus_calls[0] == (LOGIN, vault_page.LOGIN_PROBE) and st.focused == LOGIN + "/login"


def test_fill_starts_the_supervisor_when_none_is_bound(vault):
    st, mod = vault
    nxt = fill_vault(st, mod)
    assert st.sups == {}
    assert json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1"))["success"]
    assert st.starts == [("chat1", "ws://127.0.0.1:40001/devtools/browser/x")]


def test_fill_replaces_a_dead_supervisor(vault):
    st, mod = vault
    nxt = fill_vault(st, mod)
    dead = FakeSupervisor(st, "ws://127.0.0.1:40001/devtools/browser/x")
    dead.alive = False
    st.sups["chat1"] = dead
    assert json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1"))["success"]
    assert st.sups["chat1"] is not dead and st.sups["chat1"].alive


def test_fill_waits_for_the_form_then_succeeds(vault):
    st, mod = vault
    nxt = fill_vault(st, mod)
    st.pages = [{"url": LOGIN + "/login", "form_after": 2}]
    assert json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1"))["success"]
    assert len([c for c in st.focus_calls if c[1]]) == 3


def test_fill_without_a_login_tab_returns_the_typed_error_and_never_calls_upstream(vault):
    st, mod = vault
    nxt = fill_vault(st, mod)
    st.pages = [{"url": "about:blank"}, {"url": "https://example.org/"}]
    out = json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1"))
    assert out["error_type"] == "login_page_unavailable" and out["reason"] == "no_page" and out["success"] is False
    assert out["open_pages"] == ["example.org"] and "browser_handoff" in out["next"]
    assert st.upstream == [] and "Navigate to the login page" not in json.dumps(out)
    st.pages = [{"url": LOGIN + "/login", "form": False}]   # the right site, no password field
    out = json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1"))
    assert out["reason"] == "no_form" and st.upstream == []


def test_fill_without_a_browser_is_typed_and_launches_nothing(vault):
    st, mod = vault
    nxt = fill_vault(st, mod)
    out = json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="nobody"))
    assert out["reason"] == "no_browser" and "browser_exec" in out["error"] and st.upstream == [] and st.starts == []
    st.start_error = "boom"
    out = json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1"))
    assert out["reason"] == "supervisor_failed" and "boom" not in json.dumps(out)


def test_fill_retries_once_on_could_not_determine_origin(vault):
    """The retry goes straight through upstream's fill function: next_call is single-use in upstream's chain."""
    st, mod = vault
    lost = json.dumps({"success": False, "error": "Could not determine the current page origin. Navigate to the login page first."})
    ok = json.dumps({"success": True, "filled": 1})
    nxt = fill_vault(st, mod, [lost, ok])
    assert json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1"))["success"]
    assert len(st.upstream) == 1 and st.fills == [("v1", "chat1")]
    nxt = fill_vault(st, mod, [lost])
    st.fills.clear()
    out = json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1"))
    assert len(st.upstream) == 1 and len(st.fills) == 1
    assert out["reason"] == "origin_unreadable" and out["error_type"] == "login_page_unavailable"


def test_enter_code_is_prepared_too(vault):
    st, mod = vault
    nxt, calls = upstream(json.dumps({"success": True}))
    st.pages = [{"url": LOGIN + "/otp", "form": True}]
    assert json.loads(sl.middleware(tool_name="browser_vault", args={"action": "enter_code"}, next_call=nxt,
                                    task_id="chat1"))["success"]
    assert calls == [{"action": "enter_code"}] and st.focus_calls[0][0] == ""


def test_enter_code_works_on_a_code_page_without_a_password_field(vault):
    st, mod = vault
    mod._TAB_PROBES = {"login": vault_page.LOGIN_PROBE, "otp": "OTP_PROBE"}
    nxt, calls = upstream(json.dumps({"success": True}))
    st.pages = [{"url": LOGIN + "/otp", "form": False}]   # no password field: the login probe would reject it
    t0 = time.monotonic()
    assert json.loads(sl.middleware(tool_name="browser_vault", args={"action": "enter_code"}, next_call=nxt,
                                    task_id="chat1"))["success"]
    assert calls == [{"action": "enter_code"}] and st.focus_calls[0][1] == "OTP_PROBE"
    assert all(c[1] != vault_page.LOGIN_PROBE for c in st.focus_calls) and time.monotonic() - t0 < 1


def test_payment_fill_does_not_need_a_password_field(vault):
    st, mod = vault
    mod._TAB_PROBES = {"login": vault_page.LOGIN_PROBE, "payment": "PAY_PROBE"}
    st.items.append({"handle": "card", "origin": LOGIN, "kind": "payment"})
    nxt, calls = upstream(json.dumps({"success": True, "filled": 3}))
    st.pages = [{"url": LOGIN + "/checkout", "form": False}]   # probe misses; same-origin tab is enough
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "fill", "handle": "card"},
                                   next_call=nxt, task_id="chat1"))
    assert out["success"] and len(calls) == 1 and st.focus_calls[0] == (LOGIN, "PAY_PROBE")


def test_fill_never_logs_or_returns_paths_or_queries(vault, caplog):
    st, mod = vault
    nxt = fill_vault(st, mod)
    st.pages = [{"url": "https://example.org/reset/abc?token=SECRET123"}]
    with caplog.at_level(logging.INFO):
        out = sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1")
    assert "SECRET123" not in out and "/reset" not in out and "SECRET123" not in caplog.text
    assert "vault page: task=chat1 reason=no_page pages=example.org" in caplog.text


def test_two_chats_do_not_share_a_browser(vault):
    st, mod = vault
    assert vault_page.chat_browser("chat1") == ("session", 40001) and vault_page.chat_browser("other") == ("session", 40002)
    assert vault_page.chat_browser("nobody") is None
    assert vault_page.prepare("nobody", [LOGIN]).reason == "no_browser" and st.starts == []


def bound(st, port, pages=None):
    """A healthy supervisor, as browser_exec bound it, on the Chromium at ``port``."""
    sup = FakeSupervisor(st, f"ws://127.0.0.1:{port}/devtools/browser/x")
    st.sups["chat1"] = sup
    if pages is not None:
        st.browser_pages[port] = pages
    return sup


def test_the_chat_browser_is_the_one_its_supervisor_is_bound_to(vault):
    """QA round 2 recheck (F1): the session key named a blank-only Chromium (port 40001) while browser_exec drove
    another (40009). The supervisor browser_exec bound is the truth: nothing rebound."""
    st, mod = vault
    nxt = fill_vault(st, mod)
    sup = bound(st, 40009, [{"url": "about:blank"}, {"url": LOGIN + "/login", "form": True}])
    st.browser_pages[40001] = [{"url": "about:blank"}]   # what the session key would have named
    assert vault_page.chat_browser("chat1") == ("supervisor", 40009)
    out = json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1"))
    assert out["success"] and len(st.upstream) == 1
    assert st.starts == [] and st.sups["chat1"] is sup   # nothing rebound
    assert st.focus_calls[0] == (LOGIN, vault_page.LOGIN_PROBE) and st.focused == LOGIN + "/login"


def test_a_dead_supervisor_is_not_the_chat_browser(vault):
    st, mod = vault
    bound(st, 40009).alive = False
    assert vault_page.chat_browser("chat1") == ("session", 40001)   # falls back to the session record


def test_a_stale_supervisor_moves_to_the_browser_the_session_names(vault):
    st, mod = vault
    nxt = fill_vault(st, mod)
    stale = bound(st, 40009, [{"url": "about:blank"}])
    st.browser_pages[40001] = [{"url": "about:blank"}, {"url": LOGIN + "/login", "form": True}]
    out = json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1"))
    assert out["success"] and st.sups["chat1"] is not stale
    assert st.starts == [("chat1", "ws://127.0.0.1:40001/devtools/browser/x")]


def test_a_missing_form_on_the_right_browser_does_not_rebind(vault):
    st, mod = vault
    nxt = fill_vault(st, mod)
    sup = bound(st, 40001, [{"url": "about:blank"}, {"url": "https://example.org/"}])
    out = json.loads(sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1"))
    assert out["reason"] == "no_page" and out["open_pages"] == ["example.org"] and st.upstream == []
    assert st.starts == [] and st.sups["chat1"] is sup


def test_a_failed_lookup_logs_what_it_saw_without_paths(vault, caplog):
    st, mod = vault
    nxt = fill_vault(st, mod)
    bound(st, 40001, [{"url": "about:blank"}, {"url": "https://example.org/a/b?token=SECRET123"}])
    with caplog.at_level(logging.INFO):
        sl.middleware(tool_name="browser_vault", args=FILL, next_call=nxt, task_id="chat1")
    detail = [r.getMessage() for r in caplog.records if "vault page detail" in r.getMessage()]
    assert len(detail) == 1 and "source=supervisor" in detail[0] and "port=40001" in detail[0] and "sup=ok:40001" in detail[0]
    assert "pages=2 http=1 blank=1" in detail[0] and "SECRET123" not in caplog.text and "/a/b" not in caplog.text


def test_save_login_origin_uses_the_bound_tab(vault):
    st, mod = vault
    st.origin = None            # upstream cannot read it; the focused tab still gives the origin
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "save_login"}, next_call=upstream("x")[0],
                                   task_id="chat1"))
    assert out["success"] and st.requests[0]["site"] == LOGIN and st.starts


def test_tools_that_wait_for_a_person_declare_a_deadline_longer_than_the_wait(monkeypatch):
    """Upstream cuts a tool call off after 420 s; request_credential and browser_vault save_login wait up to 10 minutes."""
    from hermes_cloud.hermes_plugin import tool_deadline
    entry = types.SimpleNamespace(execution_timeout=None)
    reg = types.ModuleType("tools.registry")
    reg.registry = types.SimpleNamespace(snapshot_registration=lambda name, scope=None: None,
                                         get_entry=lambda name: entry if name in ("request_credential", "browser_vault") else None)
    monkeypatch.setitem(sys.modules, "tools.registry", reg)
    monkeypatch.delenv("HERMES_CLOUD_CREDENTIAL_TIMEOUT", raising=False)
    assert tool_deadline.extend(types.SimpleNamespace(_manager=types.SimpleNamespace(scope_key="s")),
                                "request_credential", client.credential_timeout() + 60)
    assert entry.execution_timeout == 660.0 > 420.0
    entry.execution_timeout = 900.0
    tool_deadline.extend(None, "browser_vault", 660)                # never shortens an existing budget
    assert entry.execution_timeout == 900.0
    monkeypatch.setenv("HERMES_CLOUD_CREDENTIAL_TIMEOUT", "nonsense")
    assert client.credential_timeout() == 600.0
    assert tool_deadline.extend(None, "unknown_tool", 900) is False  # no entry: nothing raised
    monkeypatch.setitem(sys.modules, "tools.registry", None)
    assert tool_deadline.extend(None, "browser_vault", 900) is False  # no registry: nothing raised


def test_site_logins_register_extends_the_browser_vault_deadline(vault, monkeypatch):
    entry = types.SimpleNamespace(execution_timeout=None)
    reg = types.ModuleType("tools.registry")
    reg.registry = types.SimpleNamespace(snapshot_registration=lambda name, scope=None: None,
                                         get_entry=lambda name: entry if name == "browser_vault" else None)
    monkeypatch.setitem(sys.modules, "tools.registry", reg)
    ctx = types.SimpleNamespace(register_middleware=lambda kind, cb: None)
    sl.register(ctx)
    assert entry.execution_timeout >= 660.0


# --- browser_vault enter_code with no authenticator key: the user types the code in the secure sheet -----------------


@pytest.fixture
def unlock(monkeypatch):
    """Upstream's agent.vault_backends.unlock as the api_server platform sees it: no callback, can_prompt_here False."""
    import threading
    tls = threading.local()                      # upstream keeps the prompt callbacks per thread
    mod = types.ModuleType("agent.vault_backends.unlock")
    mod.set_code_prompt_callback = lambda cb: setattr(tls, "code", cb)
    mod.get_code_prompt_callback = lambda: getattr(tls, "code", None)
    mod.can_prompt_here = lambda: False
    pkg = types.ModuleType("agent.vault_backends")
    pkg.unlock = mod
    for name, m in (("agent", types.ModuleType("agent")), ("agent.vault_backends", pkg),
                    ("agent.vault_backends.unlock", mod)):
        monkeypatch.setitem(sys.modules, name, m)
    original = mod.can_prompt_here
    sl._patch_can_prompt()
    assert mod.can_prompt_here is not original
    sl._patch_can_prompt()                       # idempotent: a second register() does not stack wrappers
    assert getattr(mod.can_prompt_here, "_vixi_code_sheet", False)
    return mod


def upstream_enter_code(unlock_mod, seen):
    """What upstream's browser_vault_enter_code does after it found the code field and no authenticator seed."""
    def next_call(args):
        prompt = unlock_mod.get_code_prompt_callback()
        if prompt is None or not unlock_mod.can_prompt_here():
            return json.dumps({"success": False, "error_type": "prompt_unavailable", "error": "cannot ask the user"})
        code = (prompt("accounts.example.com", "") or "").strip()
        if not code:
            return json.dumps({"success": False, "error_type": "code_declined",
                               "error": "The user did not enter a code. Do not ask again this turn."})
        seen.append(code)
        return json.dumps({"success": True, "filled_fields": 1, "source": "user"})
    return next_call


def test_enter_code_without_an_authenticator_key_asks_the_secure_sheet(vault, unlock, monkeypatch):
    st, _ = vault
    st.pages = [{"url": LOGIN + "/otp", "form": True}]
    asked, read, filled = [], [], []

    def request_credential(service, fields, reason, scope="", *, site=None, kind="", should_stop=None, **kw):
        asked.append({"service": service, "fields": fields, "kind": kind, "site": site, "reason": reason,
                      "stoppable": callable(should_stop)})
        return {"status": "fulfilled", "request_id": "cr_9", "secret_ref": "ref-9"}
    monkeypatch.setattr(client, "request_credential", request_credential)
    monkeypatch.setattr(client, "vault_get", lambda ref: read.append(ref) or {"code": "482916"})
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "enter_code"},
                                   next_call=upstream_enter_code(unlock, filled), task_id="chat1", session_id="chat1"))
    assert out == {"success": True, "filled_fields": 1, "source": "user"}
    assert filled == ["482916"] and read == ["ref-9"]            # upstream got the code from the sheet, once
    assert len(asked) == 1 and asked[0]["kind"] == "code" and asked[0]["fields"] is None
    assert asked[0]["service"] == "accounts.example.com" and asked[0]["stoppable"] is True
    assert "accounts.example.com sent you" in asked[0]["reason"] and "does not keep it" in asked[0]["reason"]
    assert "482916" not in json.dumps(asked) and "482916" not in json.dumps(out)
    # the sheet is for this call only: afterwards upstream's own answer is back (nobody can answer a terminal prompt)
    assert unlock.get_code_prompt_callback() is None and unlock.can_prompt_here() is False


def test_enter_code_sheet_is_not_open_to_other_threads(vault, unlock, monkeypatch):
    import threading
    st, _ = vault
    st.pages = [{"url": LOGIN + "/otp", "form": True}]
    seen_elsewhere = []

    def nxt(args):
        t = threading.Thread(target=lambda: seen_elsewhere.append((unlock.can_prompt_here(), unlock.get_code_prompt_callback())))
        t.start(); t.join()
        return json.dumps({"success": True, "inside": unlock.can_prompt_here()})
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "enter_code"}, next_call=nxt, task_id="chat1"))
    assert out["inside"] is True and seen_elsewhere == [(False, None)]   # callbacks and the switch are per thread


@pytest.mark.parametrize("status", ["declined", "cancelled", "expired", "timeout"])
def test_enter_code_declined_is_upstreams_code_declined(vault, unlock, monkeypatch, status):
    st, _ = vault
    st.pages = [{"url": LOGIN + "/otp", "form": True}]
    monkeypatch.setattr(client, "request_credential", lambda *a, **k: {"status": status, "request_id": "cr_1"})
    monkeypatch.setattr(client, "vault_get", lambda ref: pytest.fail("no secret_ref, nothing to read"))
    filled = []
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "enter_code"},
                                   next_call=upstream_enter_code(unlock, filled), task_id="chat1"))
    assert out["error_type"] == "code_declined" and filled == []


def test_enter_code_sheet_that_cannot_open_is_not_called_a_decline(vault, unlock, monkeypatch):
    st, _ = vault
    st.pages = [{"url": LOGIN + "/otp", "form": True}]
    monkeypatch.setattr(client, "request_credential", lambda *a, **k: {"status": "error", "error": "control answered 503"})
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "enter_code"},
                                   next_call=upstream_enter_code(unlock, []), task_id="chat1"))
    assert out["error_type"] == "code_unavailable" and "control answered 503" in out["error"]
    assert "browser_handoff" in out["error"]
    # the agent socket down while reading the code back: same answer, and the code text is nowhere in it
    monkeypatch.setattr(client, "request_credential", lambda *a, **k: {"status": "fulfilled", "secret_ref": "r"})

    def boom(ref):
        raise PermissionError("vault_get failed: 404")
    monkeypatch.setattr(client, "vault_get", boom)
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "enter_code"},
                                   next_call=upstream_enter_code(unlock, []), task_id="chat1"))
    assert out["error_type"] == "code_unavailable"


def test_enter_code_with_an_authenticator_key_never_opens_a_sheet(vault, unlock, monkeypatch):
    st, _ = vault
    st.pages = [{"url": LOGIN + "/otp", "form": True}]
    monkeypatch.setattr(client, "request_credential", lambda *a, **k: pytest.fail("a generated code needs no sheet"))
    nxt, calls = upstream(json.dumps({"success": True, "filled_fields": 1, "source": "onepassword"}))
    out = json.loads(sl.middleware(tool_name="browser_vault", args={"action": "enter_code", "handle": "v1"},
                                   next_call=nxt, task_id="chat1"))
    assert out["source"] == "onepassword" and calls == [{"action": "enter_code", "handle": "v1"}]


def test_fill_does_not_open_the_code_sheet(vault, unlock):
    st, _ = vault
    st.items.append({"handle": "v1", "origin": LOGIN, "kind": "login"})
    seen = []

    def nxt(args):
        seen.append((unlock.can_prompt_here(), unlock.get_code_prompt_callback()))
        return json.dumps({"success": True, "filled": 1})
    sl.middleware(tool_name="browser_vault", args={"action": "fill", "handle": "v1"}, next_call=nxt, task_id="chat1")
    assert seen == [(False, None)]


def test_client_request_credential_code_kind_sends_no_fields(monkeypatch):
    sent = []

    def fake_call(method, path, body=None, timeout=30.0):
        sent.append((method, path, body))
        if method == "POST":
            return 201, {"id": "r1"}
        return 200, {"status": "fulfilled", "secretRef": "ref-1"}
    monkeypatch.setattr(client, "call", fake_call)
    res = client.request_credential("h" * 120 + ".example.com", None, "x" * 600, kind="code", poll_interval=0)
    assert res == {"status": "fulfilled", "request_id": "r1", "secret_ref": "ref-1"}
    method, path, body = sent[0]
    assert (method, path) == ("POST", "/credential-requests")
    assert body["kind"] == "code" and "fields" not in body and "origin" not in body
    assert len(body["service"]) == 80 and len(body["reason"]) == 500
