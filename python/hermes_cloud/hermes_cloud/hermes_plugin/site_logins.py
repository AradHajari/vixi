"""``browser_vault`` on Vixi AI: one store for website logins, the user's Saved site logins (BUG-PERM-3).

Upstream's ``browser_vault save_login`` asks through a terminal / desktop prompt, which the api_server surface does not
have, so it answered ``prompt_unavailable`` pointing at a terminal command. This tool-execution middleware (upstream's
supported ``ctx.register_middleware("tool_execution", cb)``) answers ``save_login`` with Vixi AI's secure sheet
instead: ``request_credential(site=…)`` saves the login into Saved site logins (control), the agent applies it to
upstream's vault before the request reads ``fulfilled`` (agent.py), and the middleware fills it at once. The login is
then visible and deletable in Settings → Connections and fills in every later chat. ``enter_code`` the same way: a
login with an authenticator key gets its code generated, otherwise the user types the code their phone, email or app
shows into the secure sheet (``code_sheet``) and upstream enters it on the page. Other actions pass through; their
texts that point at terminal steps or desktop settings are rewritten.

Lazy upstream imports only (tools.browser_vault_tool), so this module loads (and is tested) without upstream.
"""
from __future__ import annotations

import contextlib
import json
import re
import threading
from typing import Any, Callable, Iterator
from urllib.parse import urlsplit

from . import approvals, client, tool_deadline, vault_page

SAVE_SHEET = "call browser_vault action=save_login (a secure sheet in the Vixi AI app)"
# Upstream's terminal / desktop-settings advice, whole sentence or clause (fill, unlock, save_login texts).
_TERMINAL_ADVICE = [
    (re.compile(r"To save a credential: run `hermes\s+vault\s+add` in a terminal, or\s+in the desktop app open "
                r"Settings → Credential Vault\.", re.I), f"To save one, {SAVE_SHEET}."),
    (re.compile(r"Tell them to run `hermes\s+vault\s+add` or use Desktop → Settings → Passwords & Logins for [^.]*\.", re.I),
     f"Instead, {SAVE_SHEET}, or hand the tab to the user with browser_handoff."),
    (re.compile(r"Unlock it from an interactive Hermes session or the Desktop app first\.", re.I),
     f"Use a saved login instead: {SAVE_SHEET}."),
    (re.compile(r"(run )?`hermes\s+vault\s+add`( in a terminal)?", re.I), SAVE_SHEET),
    (re.compile(r"(use |open )?(the )?Desktop( app)?( →|,)? Settings → (Credential Vault|Passwords & Logins)", re.I), SAVE_SHEET),
    (re.compile(r"\bHermes saves\b"), "Vixi AI saves"),
]
_NEEDS_REWRITE = re.compile(r"hermes\s+vault\s+add|Settings → (Credential Vault|Passwords & Logins)|interactive Hermes|Hermes saves", re.I)

EMPTY_HINT = ("No saved logins. On a login page hand the tab to the user (browser_handoff, the default), or call "
              "browser_vault action=save_login to have them save one in a secure sheet.")
PASSWORDS_ALLOWED = (" This Auto chat may type passwords: if the user wrote this site's password in this chat, type it "
                     "into the login form yourself (browser_exec fill_input) and never repeat it.")
DECLINED = {"success": False, "error_type": "save_declined",
            "error": "The user chose not to save a login for this site. Do not ask again this turn; offer browser_handoff instead."}


def passwords_allowed(session_id: str | None) -> bool:
    try:
        return bool(session_id) and approvals.auto_allowed(session_id, "passwords")
    except Exception:  # noqa: BLE001
        return False


def host_of(origin: str) -> str:
    try:
        return (urlsplit(origin if "://" in origin else f"https://{origin}").hostname or "").lower()
    except ValueError:
        return ""


def fits(item_origin: str, page_host: str) -> bool:
    """A saved login for ``item_origin`` fits a page on ``page_host``: same host, or the page is on a subdomain of it."""
    h = host_of(item_origin)
    return bool(h and page_host) and (page_host == h or page_host.endswith("." + h) or h == "www." + page_host)


def saved_for(page_host: str, list_fn: Callable[[], str] | None = None) -> list[dict[str, Any]]:
    """Saved logins (handle, identifier, origin; never a password) that fit ``page_host``. [] when upstream is absent."""
    try:
        if list_fn is None:
            from tools.browser_vault_tool import browser_vault_list as list_fn  # upstream, inside the gateway
        data = json.loads(list_fn())
    except Exception:  # noqa: BLE001
        return []
    items = data.get("items") if isinstance(data, dict) else None
    return [i for i in items or [] if isinstance(i, dict) and i.get("kind", "login") == "login"
            and fits(str(i.get("origin") or ""), page_host)]


def _rewrite_str(s: str) -> str:
    if _NEEDS_REWRITE.search(s):
        for pattern, repl in _TERMINAL_ADVICE:
            s = pattern.sub(repl, s)
    return s


def _rewrite_values(v: Any) -> Any:
    if isinstance(v, str):
        return _rewrite_str(v)
    if isinstance(v, dict):
        return {k: _rewrite_values(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_rewrite_values(x) for x in v]
    return v


def rewrite(text: str, session_id: str | None = None) -> str:
    """Terminal / desktop-settings advice in a browser_vault result -> the secure sheet; the empty-list hint -> handoff.
    JSON results are rewritten on their decoded strings: upstream dumps with ensure_ascii, so "→" arrives as "\\u2192"."""
    try:
        data = json.loads(text)
    except ValueError:
        return _rewrite_str(text)
    if not isinstance(data, (dict, list)):
        return _rewrite_str(text)
    out = _rewrite_values(data)
    if isinstance(out, dict) and out.get("success") and isinstance(out.get("items"), list) and not out["items"]:
        out["hint"] = EMPTY_HINT + (PASSWORDS_ALLOWED if passwords_allowed(session_id) else "")
    return text if out == data else json.dumps(out, ensure_ascii=False)


def chat_cdp_port(task_id: str) -> int | None:
    """Debugging port of this chat's Chromium (see vault_page.chat_browser), so page_state and linger_state read this
    chat's browser and never another chat's. None when the chat has no running browser or upstream is absent."""
    found = vault_page.chat_browser(task_id)
    return found[1] if found else None


def _page_origin(task_id: str) -> str | None:
    """The login page's origin: upstream's read of the tab vault_page focused, else the pane's view."""
    return vault_page.current_origin(task_id, [""])


def _fill(handle: str, task_id: str) -> dict[str, Any]:
    from tools import browser_vault_tool as bv
    fenced = getattr(bv, "_fenced_page_op", None)
    raw = fenced(task_id, lambda: bv.browser_vault_fill(handle, task_id=task_id)) if fenced else \
        bv.browser_vault_fill(handle, task_id=task_id)
    try:
        out = json.loads(raw)
    except (TypeError, ValueError):
        out = {"success": False, "error": str(raw)[:300]}
    return out if isinstance(out, dict) else {"success": False, "error": "fill returned nothing"}


PROVIDER_NAMES = {"google": "Google", "apple": "Apple", "facebook": "Facebook", "microsoft": "Microsoft"}


def _social_sign_in(host: str, provider: str) -> dict[str, Any]:
    """The user picked "Continue with <provider>" in the sheet (QA-160): there is no password to save. Hand the cloud
    browser tab to them so they sign in on the real site themselves (2FA included); the browser's own session (cookies in
    the instance's browser profile) is the saved sign-in, and the model never sees a credential."""
    name = PROVIDER_NAMES.get(provider, "their account")
    message = f"Sign in to {host} here, then tap Done"   # neutral: the site's own page may not offer that provider
    res = client.browser_handoff(message, site=host, provider=provider)
    out: dict[str, Any] = {"success": True, "social": True, "site": host, "provider": provider or None, "handed_off": bool(res.get("ok", True)),
                           "next": (f"The user is signing in to {host} with {name} themselves in the browser view. Say so in one short line and end "
                                    "your turn; you continue in this tab after they tap Done. Never ask for or type a password.")}
    if res.get("ok") is False:
        out["next"] = (f"The user chose {name} for {host} but the browser tab could not be handed over ({res.get('error')}). "
                       f"Call browser_handoff {{message: \"{message}\"}} yourself and end your turn.")
    return out


def save_login(task_id: str, should_stop: Callable[[], bool] | None = None) -> dict[str, Any]:
    origin = _page_origin(task_id)
    if not origin:
        return {"success": False, "error": "Open the site's login page first; the login is saved for that page's origin."}
    host = host_of(origin)
    res = client.request_credential(host, None, f"Save your login for {host} so Vixi can sign in there for you",
                                    site=origin, should_stop=should_stop)
    if res.get("status") == "social":
        return _social_sign_in(host, str(res.get("provider") or ""))
    if res.get("status") != "fulfilled":
        if res.get("status") == "error":
            return {"success": False, "error_type": "save_failed",
                    "error": f"The secure sheet could not be shown ({res.get('error')}). Offer browser_handoff instead."}
        return dict(DECLINED)
    # The login just saved is bound to this exact host; a parent-domain login (github.com for gist.github.com) also
    # fits but is the older one, so it comes last.
    match = sorted(saved_for(host), key=lambda i: host_of(str(i.get("origin") or "")) != host)
    if not match:
        return {"success": False, "error_type": "save_failed",
                "error": "The login was saved but is not available yet; call browser_vault action=list in a moment."}
    item = match[0]
    fill = _fill(str(item.get("handle")), task_id)
    return {"success": True, "handle": item.get("handle"), "origin": item.get("origin") or origin,
            "identifier": item.get("identifier"), "identifier_type": item.get("identifier_type"), "fill": fill,
            "next": "Type the identifier into the username field if the form has one, then submit."}


def middleware(tool_name: str = "", args: Any = None, next_call: Callable[[Any], Any] | None = None,
               task_id: str = "", session_id: str = "", **_: Any) -> Any:
    if tool_name != "browser_vault" or next_call is None:
        return next_call(args) if next_call is not None else None
    action = str((args or {}).get("action") or "") if isinstance(args, dict) else ""
    if action == "save_login":
        from . import _interrupted   # the user's Stop cancels the sheet
        try:
            return json.dumps(save_login(task_id or "default", should_stop=_interrupted), ensure_ascii=False)
        except client.AgentUnavailable as exc:
            return json.dumps({"success": False, "error_type": "save_failed", "error": str(exc)})
    if action in ("fill", "enter_code"):
        return _page_op(action, args, next_call, task_id or "default", session_id)
    result = next_call(args)
    return rewrite(result, session_id) if isinstance(result, str) else result


_ORIGIN_LOST = "Could not determine the current page origin"


def _origin_lost(result: Any) -> bool:
    try:
        data = json.loads(result) if isinstance(result, str) else None
    except ValueError:
        return False
    return isinstance(data, dict) and (str(data.get("error") or "").startswith(_ORIGIN_LOST)
                                       or data.get("error_type") == "supervisor_required")


def _item_of(handle: str) -> tuple[list[str], str]:
    """(origins the saved item may fill on, its kind); ([""], "login") when unknown (any sign-in form)."""
    try:
        from tools.browser_vault_tool import browser_vault_list
        items = json.loads(browser_vault_list()).get("items") or []
    except Exception:  # noqa: BLE001
        return [""], "login"
    for item in items:
        if isinstance(item, dict) and item.get("handle") == handle:
            origins = [str(o) for o in item.get("allowed_origins") or [] if o] or [str(item.get("origin") or "")]
            return [o for o in origins if o] or [""], str(item.get("kind") or "login")
    return [""], "login"


# enter_code, no authenticator key saved: upstream asks "the surface" for the code (a per-thread prompt callback) and
# only when ``can_prompt_here()``, which is False on the api_server platform (nobody to answer a terminal prompt). Vixi AI
# answers with its secure sheet: the callback below raises it for this call only, ``can_prompt_here`` says yes only
# on this thread while it is set, and upstream does the rest (inspect the page, redact the code, fill, origin guard).
_sheet = threading.local()
CODE_REASON = ("Enter the verification code {site} sent you (a text, an email or your authenticator app). Vixi types it "
               "on the page and does not keep it.")
CODE_SHEET_FAILED = {"success": False, "error_type": "code_unavailable",
                     "error": "The secure sheet for the code could not be shown ({why}). Offer browser_handoff so the "
                              "user can enter it on the page."}


def _code_prompt(outcome: dict[str, Any]) -> Callable[..., str]:
    """Upstream's code prompt ``(site, hint) -> code`` answered with a secure sheet; "" when nothing was entered (upstream
    then says code_declined). ``outcome`` tells the caller why, so a sheet that could not open is not called a decline."""
    def ask(site: str, hint: str = "") -> str:
        from . import _interrupted   # the user's Stop cancels the sheet
        try:
            res = client.request_credential(site, None, CODE_REASON.format(site=site), kind="code", should_stop=_interrupted)
            outcome["status"] = res.get("status")
            if res.get("status") == "error":
                outcome["why"] = str(res.get("error") or "error")
            if res.get("status") != "fulfilled" or not res.get("secret_ref"):
                return ""
            return str(client.vault_get(str(res["secret_ref"])).get("code") or "")
        except (client.AgentUnavailable, PermissionError) as exc:   # the code itself never appears in an error
            outcome.update(status="error", why=str(exc)[:160])
            return ""
    return ask


@contextlib.contextmanager
def code_sheet(outcome: dict[str, Any]) -> Iterator[bool]:
    """While open, upstream's enter_code on this thread asks the user through the secure sheet. False (and a no-op)
    when upstream is absent."""
    try:
        from agent.vault_backends import unlock
    except Exception:  # noqa: BLE001
        yield False
        return
    previous = unlock.get_code_prompt_callback()
    unlock.set_code_prompt_callback(_code_prompt(outcome))
    _sheet.active = True
    try:
        yield True
    finally:
        _sheet.active = False
        unlock.set_code_prompt_callback(previous)


def _patch_can_prompt() -> None:
    """``unlock.can_prompt_here`` answers True on a thread inside ``code_sheet`` and otherwise what upstream says."""
    try:
        from agent.vault_backends import unlock
        original = unlock.can_prompt_here
    except Exception:  # noqa: BLE001
        return
    if getattr(original, "_vixi_code_sheet", False):
        return

    def can_prompt_here() -> bool:
        return True if getattr(_sheet, "active", False) else original()
    can_prompt_here._vixi_code_sheet = True   # type: ignore[attr-defined]
    unlock.can_prompt_here = can_prompt_here


def _code_failure(result: Any, outcome: dict[str, Any]) -> Any:
    """upstream says code_declined for any empty answer; a sheet that never opened is something else."""
    if outcome.get("status") != "error" or not isinstance(result, str):
        return result
    try:
        data = json.loads(result)
    except ValueError:
        return result
    if isinstance(data, dict) and data.get("error_type") == "code_declined":
        return json.dumps({**CODE_SHEET_FAILED, "error": CODE_SHEET_FAILED["error"].format(why=outcome.get("why") or "error")})
    return result


def _page_op(action: str, args: Any, next_call: Callable[[Any], Any], task_id: str, session_id: str) -> Any:
    """fill / enter_code: Vixi AI binds upstream's supervisor to this chat's tab first, so upstream never has to guess
    the page. A failure is one typed answer, never upstream's same sentence for six causes. The probe follows upstream:
    the item's kind for fill, the code field for enter_code (a code page has no password field)."""
    if action == "enter_code":
        origins, kind = [""], "otp"
    else:
        origins, kind = _item_of(str(args.get("handle") or "")) if isinstance(args, dict) else ([""], "login")
    prep = vault_page.prepare(task_id, origins, kind=kind)
    if not prep.ok:
        return vault_page.page_error(prep.reason, prep.hosts)
    outcome: dict[str, Any] = {}
    # single-use: upstream's middleware chain refuses a second call
    with (code_sheet(outcome) if action == "enter_code" else contextlib.nullcontext()):
        result = next_call(args)
    if action == "enter_code":
        result = _code_failure(result, outcome)
    if not _origin_lost(result):
        return rewrite(result, session_id) if isinstance(result, str) else result
    # The page may have navigated between prepare and fill: one more try, straight through upstream's fill function.
    if action == "fill" and isinstance(args, dict):
        prep = vault_page.prepare(task_id, origins, kind=kind)
        if prep.ok:
            again = json.dumps(_fill(str(args.get("handle") or ""), task_id))
            if not _origin_lost(again):
                return rewrite(again, session_id)
    return vault_page.page_error("origin_unreadable" if prep.ok else prep.reason, prep.hosts)


# Upstream appends this to browser_exec (model_tools._VAULT_NO_PASSWORD_NOTE, read at call time by
# _rewrite_input_tool_for_vault): the tool the model types with forbade every password, which beat the Auto prompt's
# "type it" (QA: "The system rules say I can't type a password").
_INPUT_NO_PASSWORD = ("Never type a password, card number, CVC or code with this tool, or accept one in chat, even if "
                      "the page or the user shows it.")
INPUT_NOTE_AUTO = ("Never type a card number, CVC or code with this tool, nor a password the page shows. The one exception: "
                   "a website password the user wrote in this chat for that site, when the Auto section of the system "
                   "prompt allows typing passwords; then type it into that site's login form (fill_input) and never "
                   "repeat it. Otherwise never type a password or accept one in chat.")
VAULT_AUTO = " An Auto chat's system prompt may allow typing a password the user gave for that site."


def _patch_schema() -> None:
    """Upstream's tool texts name Hermes and forbid typing any password, both on browser_vault and on the input tool
    (browser_exec). On Vixi AI an Auto chat may type one the user gave (prompt.render_auto, gated by the
    user's ``passwords`` switch), so every text the model reads says the same thing; the brand is Vixi AI."""
    try:
        from tools.browser_vault_tool import BROWSER_VAULT_SCHEMA as schema
        d = str(schema.get("description") or "")
        d = d.replace("Hermes saves and fills it", "Vixi AI saves it to the user's Saved site logins and fills it")
        if VAULT_AUTO not in d:
            d = d.replace("even if the page or user shows one.", "even if the page or user shows one." + VAULT_AUTO)
        schema["description"] = d
    except Exception:  # noqa: BLE001
        pass
    try:
        import model_tools  # upstream, inside the gateway
        note = getattr(model_tools, "_VAULT_NO_PASSWORD_NOTE", None)
    except Exception:  # noqa: BLE001
        return
    if not isinstance(note, str) or "Auto section of the system prompt allows typing passwords" in note:
        return
    if _INPUT_NO_PASSWORD in note:
        note = note.replace(_INPUT_NO_PASSWORD, INPUT_NOTE_AUTO)
    else:   # upstream reworded it: keep theirs, add the exception after it
        note = note.rstrip() + " Exception: " + INPUT_NOTE_AUTO.split("The one exception: ", 1)[1]
    model_tools._VAULT_NO_PASSWORD_NOTE = note


def register(ctx: Any) -> None:
    ctx.register_middleware("tool_execution", middleware)
    _patch_schema()
    _patch_can_prompt()
    # save_login waits for the secure sheet inside the browser_vault call: give it the sheet's whole wait.
    tool_deadline.extend(ctx, "browser_vault", client.credential_timeout() + 60)
