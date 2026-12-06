"""What is refused and what always asks: allowed apps, secret fields, typing freshness, and item-specific risk rules."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from hermes_node.tools import ToolError
from hermes_node.tools.computer.constants import INPUT_TOOLS, MUTATING, SNAPSHOT_MAX_AGE_S, TARGETED, TYPING_TOOLS
from hermes_node.tools.computer import xplat
from hermes_node.tools.computer.driver import is_protected

if TYPE_CHECKING:
    from hermes_node.tools.computer.memory import ScreenMemory

SECRET_ROLES = ("securetextfield", "secure", "password", "passcode", "passphrase", "recovery key", "api key", "secret key",
                "card number", "security code", "one-time code", "verification code")
# Short words only count as whole words ("pin" must not match "pinned" or "spinner").
SECRET_WORDS = re.compile(r"\b(pin|cvv|cvc|ssn|otp|2fa|mfa|iban)\b")
# Text inputs a secret can be typed into. A document's text area is not one: its label is its own content, and nobody types a password
# into a multi-line document (a secure text area still counts through its subrole).
SECRET_INPUT_ROLES = {"AXTextField", "AXComboBox", "AXSearchField", "AXSecureTextField",
                      # Windows UI Automation / Linux AT-SPI single-line inputs (a Linux "text" is also a whole document: not listed)
                      "Edit", "ComboBox", "edit", "combo box", "entry", "password text", "spin button"}
SECRET_KEYWORDS = ("password", "passcode", "passphrase", "recovery key", "api key", "secret key", "card number", "security code",
                   "one-time code", "verification code")


def mentions_secret(el: dict[str, Any]) -> bool:
    """Redaction: does anything about this element (any role) name a secret? Its VALUE is never shown to the model or logged."""
    hay = " ".join(str(el.get(k, "")) for k in ("role", "subrole", "label", "title", "description", "placeholder", "help")).lower()
    return any(s in hay for s in SECRET_ROLES) or bool(SECRET_WORDS.search(hay))


def is_secret(el: dict[str, Any]) -> bool:
    """Input gate: is this a field a secret is typed INTO? A secure text field always; a single-line text input whose own label /
    placeholder / description names a secret. Never a menu item, button, checkbox, static text, window or a document's text area
    ("Passwords…" in the menu bar, "Show password", a letter about passwords). An element with no role is checked by its words."""
    role, sub = str(el.get("role") or ""), str(el.get("subrole") or "")
    if "SecureTextField" in role or "SecureTextField" in sub or "password" in role.lower() or el.get("is_password") is True:
        return True     # AX secure field, AT-SPI "password text", UIA IsPassword
    if role and role not in SECRET_INPUT_ROLES:
        return False
    hay = " ".join(str(el.get(k, "")) for k in ("label", "title", "description", "placeholder", "help")).lower()
    return any(s in hay for s in SECRET_KEYWORDS) or bool(SECRET_WORDS.search(hay))


def sheet_tokens(elements: list[Any]) -> set[str]:
    """Tokens of everything inside an AXSheet (a Save As panel drawn over its document window): the rest of that window is blocked."""
    out: set[str] = set()
    depth: int | None = None
    for e in elements:
        if not isinstance(e, dict):
            continue
        d = e.get("depth") if isinstance(e.get("depth"), int) else None
        if depth is not None and d is not None and d > depth:
            if e.get("element_token"):
                out.add(str(e["element_token"]))
            continue
        depth = d if e.get("role") == "AXSheet" else None
    return out


def web_tokens(elements: list[Any]) -> tuple[set[str], set[str]]:
    """(tokens inside a web page, tokens of its virtualised rows). A browser's page is an AXWebArea whose renderer ignores accessibility
    value writes and whose tree holds thousands of rows; rows with no real size (height or width of about a pixel) are scrolled out of
    view and cannot be acted on."""
    inside: set[str] = set()
    hidden: set[str] = set()
    depth: int | None = None
    for e in elements:
        if not isinstance(e, dict):
            continue
        d = e.get("depth") if isinstance(e.get("depth"), int) else None
        if depth is not None and d is not None and d > depth:
            tok = str(e.get("element_token") or e.get("element_index"))
            inside.add(tok)
            f = e.get("frame") if isinstance(e.get("frame"), dict) else None
            if f and (f.get("h", f.get("height", 9)) or 0) <= 2 or f and (f.get("w", f.get("width", 9)) or 0) <= 2:
                hidden.add(tok)
            continue
        depth = d if e.get("role") == "AXWebArea" else None
    return inside, hidden


def bundle_of(e: Any) -> str | None:
    if isinstance(e, dict):
        for k in ("bundle_id", "bundleId", "bundle_identifier", "app_bundle_id"):
            if isinstance(e.get(k), str):
                return e[k]
    return None


# ---------------------------------------------------------------- what still asks every time, grant or not
# An item is risky when it LEADS with a destructive verb ("Delete", "Send Message", "Empty Trash"); the same word elsewhere in a
# label ("Order by name", "Sort order", "Reset zoom", "Sleep timer") is not. Verbs that are harmless without their object
# ("remove", "reset", "order", "close") only count with it. Sending to the back or front is drawing, not sending.
# Each verb belongs to one Auto-mode key (docs/AUTO-MODE.md): in an Auto chat the user can let that kind run without asking.
VERB_KEYS: tuple[tuple[str, re.Pattern[str]], ...] = tuple((k, re.compile(p, re.I)) for k, p in (
    ("quit_close", r"^(?:quit|force quit|log ?out|sign ?out|shut ?down|restart|sleep$)\b"),
    ("destructive", r"^(?:delete|erase|empty|reformat|format (?:disk|drive|volume)|remove (?:account|user|device|app|all)\b|"
                    r"remove from (?:library|device|icloud)|reset (?:all|settings|device|network|iphone|ipad|mac|password)|discard|"
                    r"don.?t save|overwrite|replace(?! with)|move to (?:trash|bin))\b"),
    ("send_as_you", r"^send(?! (?:to back|to front|backward|forward))\b"),
    ("payments", r"^(?:pay|buy|purchase|transfer|confirm purchase|place order|order now|confirm order|complete order)\b"),
    ("submit_forms", r"^submit\b"),
    ("install", r"^(?:install|uninstall)\b"),
))
# Closing only counts where it can lose work: a document menu item or the window's own close button, not a panel's "Close".
CLOSE_ITEM = re.compile(r"^close(?: window| all| document| file)?$", re.I)
CHORD_KEYS: tuple[tuple[frozenset[str], str], ...] = (
    (frozenset({"cmd", "q"}), "quit_close"), (frozenset({"cmd", "w"}), "quit_close"), (frozenset({"cmd", "option", "esc"}), "quit_close"),
    (frozenset({"ctrl", "cmd", "q"}), "quit_close"), (frozenset({"cmd", "option", "w"}), "quit_close"),
    (frozenset({"cmd", "delete"}), "destructive"), (frozenset({"cmd", "backspace"}), "destructive"),
    (frozenset({"cmd", "shift", "delete"}), "destructive"),
)
# Windows and Linux only (the model names these keys directly there; cmd+q/w above still count, the driver sends them as ctrl+q/w).
CHORD_KEYS_XPLAT: tuple[tuple[frozenset[str], str], ...] = (
    (frozenset({"alt", "f4"}), "quit_close"), (frozenset({"ctrl", "q"}), "quit_close"), (frozenset({"ctrl", "w"}), "quit_close"),
    (frozenset({"ctrl", "shift", "w"}), "quit_close"), (frozenset({"ctrl", "f4"}), "quit_close"),
    (frozenset({"ctrl", "alt", "delete"}), "quit_close"), (frozenset({"ctrl", "shift", "esc"}), "quit_close"),
    (frozenset({"ctrl", "shift", "escape"}), "quit_close"), (frozenset({"win", "l"}), "quit_close"), (frozenset({"super", "l"}), "quit_close"),
    (frozenset({"win", "r"}), "quit_close"), (frozenset({"win", "x"}), "quit_close"), (frozenset({"ctrl", "alt", "backspace"}), "quit_close"),
    *((frozenset({"ctrl", "alt", f"f{n}"}), "quit_close") for n in range(1, 13)),
    (frozenset({"shift", "delete"}), "destructive"), (frozenset({"ctrl", "shift", "delete"}), "destructive"),
)
RISKY_CHORDS = tuple(c for c, _ in CHORD_KEYS)


def chord_keys() -> tuple[tuple[frozenset[str], str], ...]:
    return CHORD_KEYS + CHORD_KEYS_XPLAT if xplat.is_xplat() else CHORD_KEYS


# Apps with nothing destructive to click: never asked beyond the normal grant.
NO_RISK_APPS = {"com.apple.calculator"}


def _name(text: Any) -> str:
    return re.sub(r"^[^\w]+|[\s….:]+$", "", str(text or "")).strip()


def label_keys(label: Any, *, menu: bool = False) -> set[str]:
    """The Auto-mode keys a menu item or button label needs ("Delete…" -> destructive, "Close Window" -> quit_close). Plain
    "Close" only counts as a menu item: a panel's own Close button loses nothing."""
    name = _name(label)
    if not name:
        return set()
    out = {k for k, rx in VERB_KEYS if rx.match(name)}
    if menu and CLOSE_ITEM.match(name):
        out.add("quit_close")
    return out


def risk_keys(tool: str, args: dict[str, Any], element: dict[str, Any] | None, bundle: str | None) -> set[str]:
    """The Auto-mode keys (docs/AUTO-MODE.md) this call needs: empty for routine calls, which a grant or an Auto chat covers.
    A call on a protected app (driver.is_protected) also needs "protected_apps"."""
    keys: set[str] = set()
    if bundle and is_protected(bundle) and tool in MUTATING:
        keys.add("protected_apps")
    if tool == "kill_app":
        return keys | {"quit_close"}
    if tool in ("clipboard_read", "clipboard_write"):
        return keys | {"clipboard"}       # not an Auto-mode setting: it asks in every mode
    if tool == "record":
        return keys | {"recording"}
    if bundle and bundle.lower() in NO_RISK_APPS and tool != "hotkey":
        return keys
    if tool == "hotkey":
        parts = {str(k).lower().replace("command", "cmd").replace("control", "ctrl") for k in (args.get("keys") or []) if k}
        parts = {{"windows": "win", "esc": "escape"}.get(p, p) for p in parts}
        return keys | {k for chord, k in chord_keys() if chord <= parts}
    if tool == "invoke_menu":
        # Only the item that is chosen counts, not the menus on the way to it ("Format > Shapes and Lines" is a drawing menu).
        path = [str(x) for x in (args.get("path") or []) if x]
        return keys | (label_keys(path[-1], menu=True) if path else set())
    if tool in ("click", "double_click", "right_click") and element:
        if str(element.get("subrole") or "") in ("AXCloseButton", "CloseButton"):
            keys.add("quit_close")
        for k in ("label", "title", "description"):
            keys |= label_keys(element.get(k))
    return keys


def is_risky(tool: str, args: dict[str, Any], element: dict[str, Any] | None, bundle: str | None) -> bool:
    """Calls that ask even inside a grant (unless an Auto chat allows all of their keys)."""
    return bool(risk_keys(tool, args, element, bundle))


# ---------------------------------------------------------------- refusals
SECRETS_HINT = ("The user can let Vixi type passwords and codes in Auto chats: Settings → Auto mode → \"Type passwords and codes\".")

OFF_SPACE_MESSAGE = ("that window is on another Space (or hidden), so nothing was typed or clicked. Next: call focus_window {pid, window_id} to "
                     "bring it here, then get_window_state and retry. If it is still elsewhere, tell the user which app it is and ask them to "
                     "switch to its Space; do not type until a read returns elements.")


def check_space(tool: str, args: dict[str, Any], mem: "ScreenMemory") -> None:
    """Input to a document window the last read found on another Space: say so (the cause), not "read again" (which loops)."""
    if tool not in INPUT_TOOLS:
        return
    wid = mem.window_of(args)[1]
    if wid is not None and str(wid) in mem.elsewhere and mem.kinds.get(str(wid)) in (None, "document"):
        raise ToolError("off_space", OFF_SPACE_MESSAGE)


def check_call(tool: str, args: dict[str, Any], mem: "ScreenMemory", allowed: set[str], now: float, *, secrets_ok: bool = False,
               any_space: bool = False) -> None:
    """Raise ToolError unless this call may run: the app is allowed, the window is one the node listed, and typing is safe.
    ``secrets_ok``: an Auto chat whose user allowed "Type passwords and codes" (docs/AUTO-MODE.md) may type into secret fields.
    ``any_space``: the host desk acts in the background, which works on windows of any Space (docs/COMPUTER-USE-V2.md §1)."""
    bid = args.get("bundle_id")
    if tool == "launch_app" and not (isinstance(bid, str) and bid.lower() in allowed):
        raise ToolError("app_not_allowed", f"{bid or 'that app'} is not in the allowed apps")
    t = mem.target(args)
    if t and t[0].lower() not in allowed and tool not in ("list_apps", "list_windows"):
        raise ToolError("app_not_allowed", f"{t[0]} is not in the allowed apps")
    check_sheet(tool, args, mem)
    if not any_space:
        check_space(tool, args, mem)
    unreadable = str(mem.window_of(args)[1]) in mem.unresolved and mem.kinds.get(str(mem.window_of(args)[1])) != "document"
    if tool in TYPING_TOOLS and not unreadable:         # (a panel with no readable tree has no fields to check: the node routes input to it)
        has_id = any(args.get(k) is not None for k in ("element_token", "element_index"))
        el = mem.element(args)
        if has_id and el is None:
            raise ToolError("stale_element", "that element is not in the last window read. Next: call get_window_state {pid, window_id}, then use the element_token from that picture")
        if not mem.snapshots or mem.focus_dirty or now - mem.snap_at > SNAPSHOT_MAX_AGE_S:
            raise ToolError("stale_snapshot", "read the window again before typing or pressing keys. Next: call get_window_state {pid, window_id}, then retry")
        if el is not None and is_secret(el) and not secrets_ok:
            raise ToolError("secret_field", "typing into password fields is blocked. Tell the user to type the secret themselves (or use the vault) and stop; do not look for another way. " + SECRETS_HINT)
        if el is None and _types_text(tool, args) and mem.secret_may_have_focus() and not secrets_ok:
            raise ToolError("secret_field", "a password field may be focused, so typing and key presses are blocked. Click a different field first, or ask the user to type it themselves. " + SECRETS_HINT)
    named = any(args.get(k) is not None for k in ("window_id", "pid"))
    by_element = any(args.get(k) is not None for k in ("element_token", "element_index"))
    if tool in TARGETED and ((named and t is None) or not (named or by_element)):
        raise ToolError("needs_target", "name an allowed app's window: call list_windows, then pass its pid and "
                                        "window_id (or an element from get_window_state)")


def check_typing_target(tool: str, args: dict[str, Any], mem: "ScreenMemory") -> None:
    """Keys and text go to the window the agent has been looking at. Typing at another window it never read (no element named) is how a
    stray word ends up in the wrong document: refuse and say which window the last picture was of."""
    if tool not in TYPING_TOOLS or args.get("pid") is None or any(args.get(k) is not None for k in ("element_token", "element_index")):
        return
    seen = mem.last_view or {}
    if seen.get("pid") is None or str(seen["pid"]) == str(args["pid"]):
        return
    app = (mem.targets.get(("pid", str(seen["pid"]))) or ("", "that window"))[1]
    raise ToolError("wrong_window", f"you are typing into pid {args['pid']}, but the last picture was of {app} (pid {seen['pid']}). "
                                    "Next: call get_window_state for the window you mean, then type with its element_token")


SHEET_HINT = ("Do this: get_window_state with the sheet's window_id; then set_value on the field's element_token (for a Save panel the "
              "'Save As:' field) with the new name, and click the Save button by its element_token. Do not click by position and do not "
              "use the menu bar. In a panel Return confirms, Escape cancels, cmd+shift+g opens Go to folder.")


def check_sheet(tool: str, args: dict[str, Any], mem: "ScreenMemory") -> None:
    """Nothing is sent to a window that a sheet is blocking: the keys would be dropped with a beep (or land in the document)."""
    if tool not in INPUT_TOOLS:
        return
    pid, wid = mem.window_of(args)
    modal = mem.modal.get(str(pid)) if pid is not None else None
    tok = args.get("element_token", args.get("element_index"))
    if tok is not None and str(tok) in mem.sheet_tokens:
        return       # an element of the sheet: the node acts on it through the screen (Actions.act_in_sheet)
    if modal and wid is not None and str(wid) != str(modal["window_id"]):
        raise ToolError("sheet_open", f"a sheet ({modal.get('title') or 'dialog'}, window_id {modal['window_id']}) is open over window "
                                      f"{wid} and blocks it. {SHEET_HINT}")
    if mem.sheet_view and tok is not None and (pid, wid) == mem.sheet_view and str(tok) not in mem.sheet_tokens and str(tok) in mem.snapshots:
        raise ToolError("sheet_open", f"a sheet is open in this window and blocks everything outside it. {SHEET_HINT}")


def _types_text(tool: str, args: dict[str, Any]) -> bool:
    """Does this call put characters into whatever has focus? Only that is held back from a possible password field: Delete, Escape,
    Return, Tab, arrows and shortcuts (cmd/ctrl chords) type nothing, so a context menu, a popover or a canvas never gets them refused."""
    if tool in ("type_text", "paste_text", "set_value"):
        return True
    if tool == "hotkey":        # a paste or cut puts content into / takes it out of the field; other chords type nothing
        keys = {str(k).lower() for k in (args.get("keys") or [])}
        return "v" in keys and bool(keys & {"cmd", "command", "ctrl", "control"})
    if tool == "press_key":
        mods = {str(m).lower() for m in (args.get("modifiers") or [])}
        return len(str(args.get("key") or "")) == 1 and not mods & {"cmd", "command", "ctrl", "control", "option", "alt"}
    return False
