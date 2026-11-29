"""Per-chat approval modes, shared by the agent (sidecar) and the gateway plugin. Stdlib only.

A chat can follow the default (Settings → Approvals) or override it with any of the same three modes. The plugin
applies a chat's mode to upstream's gate (``approvals.install_force_ask``); the agent settles a chat's open approval
cards when it switches to Auto or Smart (``permissions.PermissionSync.release``), using :func:`card_auto_runs` /
:func:`card_smart_runs` to tell which of them that mode would have run without asking.

Plugin asks put their Auto key in the first line of the card description (``[[vixi-ask:<key>]]``): the session-authority
gateway drops ``pattern_key`` from the cards it journals, so the description is the one place the key survives for the
agent, the edge and every client (packages/protocol ``parseAskDescription`` is the TypeScript twin; the shared vectors
file is ``packages/protocol/approval-ask.vectors.json``).
"""
from __future__ import annotations

import re
from typing import Any

SESSION_MODES = ("manual", "smart", "auto")
# Our mode → upstream ``approvals.mode`` (same table as approval_config.MODES).
UPSTREAM_MODE = {"manual": "manual", "smart": "smart", "auto": "off"}
# Plugin asks carry ``rule_key = vixi_ask:<auto key>:<tool>:<hash>``; upstream prefixes it with ``plugin_rule:``.
ASK_PREFIX = "vixi_ask:"
PLUGIN_RULE_PREFIX = "plugin_rule:"
ASK_RULE_PREFIX = PLUGIN_RULE_PREFIX + ASK_PREFIX
# Asks that exist only because the chat was not on Auto: an Auto chat runs these.
NOT_AUTO_KEYS = frozenset({"manual_chat"})
# Asks a Manual / Smart chat gets for what an Auto chat decides by an Auto key: manual_uploads follows ``uploads``.
ASK_AUTO_KEY = {"manual_uploads": "uploads"}
# Automation runs (control creates the session id): no person watches them, so the answer timer never decides for one.
UNATTENDED_PREFIX = "vixiauto_"


# The marker is only read from the very first line: the command comes after it and can hold anything.
_ASK_MARKER = re.compile(r"^\[\[vixi-ask:(\w+)\]\]\r?\n")
# upstream's card for a plugin rule has no real command, only "<owner> (plugin approval rule)".
_SYNTHETIC_COMMAND = re.compile(r"^<[\w.]+> \(plugin approval rule\)$")


def ask_message(key: str, body: str) -> str:
    """The description of a plugin ask: the Auto key on its own first line, then the text the user reads."""
    return f"[[vixi-ask:{key}]]\n{body}"


def parse_ask(description: Any) -> tuple[str | None, str]:
    """``(key or None, description without the marker line)``."""
    text = description if isinstance(description, str) else ""
    m = _ASK_MARKER.match(text)
    return (m.group(1), text[m.end():]) if m else (None, text)


def _ask_key(card: dict) -> str | None:
    """The plugin-ask key of a card: from ``pattern_key`` where the gateway still passes it, else from the marker."""
    pk = str(card.get("pattern_key") or "")
    if pk.startswith(ASK_RULE_PREFIX):
        return pk[len(ASK_RULE_PREFIX):].split(":", 1)[0]
    return parse_ask(card.get("description"))[0]


def unlabelled(card: dict) -> dict:
    """A helper's card as the helper asked it. ``delegation_ext.notify_root`` puts the helper's label in front of the
    description ("Helper “<goal>”: …") and keeps the description it got in ``swarm.raw_description``; the floors and the
    Auto verdict read that one, so text from the goal can never move where the real command starts (review-instance #2).
    Any other card is returned as it is."""
    sw = card.get("swarm")
    raw = sw.get("raw_description") if isinstance(sw, dict) else None
    return {**card, "description": raw} if isinstance(raw, str) else card


def _foreign_plugin_rule(card: dict) -> bool:
    """A plugin rule that is not one of our asks (org policy, another plugin): only its owner may answer it."""
    pk = str(card.get("pattern_key") or "")
    return (pk.startswith(PLUGIN_RULE_PREFIX) and not pk.startswith(ASK_RULE_PREFIX)) \
        or bool(_SYNTHETIC_COMMAND.match(str(card.get("command") or "").strip()))


# Upstream's always-ask write guard (tools/file_tools_write_guards.py ``_request_protected_instruction_approval``): a write to
# an agent-instruction file (AGENTS.md, CLAUDE.md, SOUL.md, .cursorrules, a project's .hermes config) steers every later
# turn, so "approval is always required (not bypassed by auto-approve)". Its card waits for the person's own answer in the
# main chat, a local helper at any depth and a remote helper (remote_child._ask_person raises it with upstream's key): never
# the answer timer (floor ``instructions``), Auto, Smart or a legacy hold.
PROTECTED_WRITE_KEY = "protected_instruction_file"
_PROTECTED_WRITE_KEYS = frozenset({PROTECTED_WRITE_KEY, PLUGIN_RULE_PREFIX + PROTECTED_WRITE_KEY})
# Upstream's description of that card (the journal can lose ``pattern_key``; the description always survives). Found
# anywhere in it, so a label in front never hides it; a stray match only makes a card wait for the person.
_PROTECTED_WRITE = re.compile(r"\bwrite to protected agent-instruction file", re.I)
# ... and its display (``<write to AGENTS.md, CLAUDE.md>``), all an older remote host may send: upstream's basenames
# (any case) or a file right inside a project's ``.hermes`` folder.
_WRITE_DISPLAY = re.compile(r"^\s*<write to (.+)>\s*$", re.S)
_PROTECTED_BASENAMES = frozenset({"agents.md", "claude.md", "soul.md", ".cursorrules"})


def _protected_display(command: Any) -> bool:
    m = _WRITE_DISPLAY.match(str(command or ""))
    for target in (m.group(1).split(", ") if m else []):
        parts = target.strip().replace("\\", "/").rstrip("/").split("/")
        if parts[-1].lower() in _PROTECTED_BASENAMES or (len(parts) >= 2 and parts[-2] == ".hermes"):
            return True
    return False


def protected_write(card: dict) -> bool:
    """Is this the person's always-ask card for a write to an agent-instruction file? (Its key, its description or its
    ``<write to …>`` display.)"""
    raw = unlabelled(card)
    keys = raw.get("pattern_keys")
    if any(str(k or "") in _PROTECTED_WRITE_KEYS for k in [raw.get("pattern_key"), *(keys if isinstance(keys, list) else [])]):
        return True
    if any(_PROTECTED_WRITE.search(d) for d in (str(raw.get("description") or ""), str(card.get("description") or ""))):
        return True
    return _protected_display(raw.get("command"))


def over_spend_limit(card: dict) -> bool:
    """A paid MCP call that takes the chat past the server's spend limit (patch p10 ``cost.over``): upstream asks for it
    even when nothing else would. Smart and the Manual answer timer never answer that card for the user; an Auto chat
    does (owner policy 2026-11-09: Auto accepts everything but org policy)."""
    cost = card.get("cost")
    return isinstance(cost, dict) and cost.get("over") is True


def card_auto_runs(card: dict, auto_allow: list[str]) -> bool:
    """Would an Auto chat have run this pending approval without asking? (owner policy 2026-11-09: Auto accepts every
    approval, everything is allowed by default and the Settings → Auto mode switches are opt-outs.)

    * Our asks run when their key is allowed (it is unless the user turned it off); ``manual_chat`` asks exist only
      because the chat was not Auto, so they run.
    * A plugin rule without our marker (the Work org policy, another plugin) is never settled: the admin's policy decides
      it. This also protects the cards that lost their ``pattern_key`` on the way through the gateway.
    * An upstream gate card (a real command) runs when every Auto key that command needs is allowed.
    * A card the Smart guardian denied before the switch, and a paid tool past its spend limit, run too: in Auto neither
      waits for the person (Manual and Smart keep them, ``card_smart_runs`` / ``timer_floor``).
    * A write to an agent-instruction file (:func:`protected_write`) never runs: upstream's guard always asks."""
    allow = set(auto_allow or [])
    if protected_write(card):
        return False
    card = unlabelled(card)
    key = _ask_key(card)
    if key is not None:
        key = ASK_AUTO_KEY.get(key, key)
        return key in NOT_AUTO_KEYS or key in allow
    if _foreign_plugin_rule(card):
        return False
    try:
        from . import command_risk
        return set(command_risk.auto_keys("terminal", {"command": str(card.get("command") or "")})) <= allow
    except Exception:  # noqa: BLE001 - cannot classify: keep the card
        return False


# The answer timer (hermes_cloud/answer_timer.py): an open card nobody answers is allowed once after N seconds, except
# these. Money words mirror the payment / money rows of approvals._SENSITIVE_RULES (protocol APPROVAL_RULES).
_MONEY = re.compile(r"\b(pay|pays|paying|payment|payments|checkout|purchase|purchases|buy|buying|subscribe|stripe|wire|"
                    r"payout|refund|send money|transfer funds|bank transfer)\b|\bplace (an |the |your )?order\b", re.I)
# Our ask keys that never self-approve on a timer: typing a password, paying.
_TIMER_FLOOR_KEYS = frozenset({"passwords", "payments"})


_CMD_SPLIT = "\n$ "


def real_command(card: dict) -> str:
    """The command a card is about. Upstream's gate cards carry it in ``command``; a plugin ask's ``command`` is only the
    synthetic ``<terminal> (plugin approval rule)``, the real one (terminal command or execute_code source) is the part of
    the description after ``"\\n$ "`` (``approvals._auto_message`` / ``_node_gate``), read from a helper card's raw
    description (:func:`unlabelled`)."""
    card = unlabelled(card)
    cmd = str(card.get("command") or "")
    if cmd.strip() and not _SYNTHETIC_COMMAND.match(cmd.strip()):
        return cmd
    desc = parse_ask(card.get("description"))[1]
    i = desc.find(_CMD_SPLIT)
    return desc[i + len(_CMD_SPLIT):] if i >= 0 else ""


def _irreversible_delete(card: dict) -> bool:
    """The card's command or code deletes irreversibly outside scratch dirs. execute_code cards carry no tool name, so the
    text is read both as a shell command and as code; an error keeps the card waiting."""
    cmd = real_command(card)
    if not cmd.strip():
        return False
    try:
        from . import command_risk
        return any(command_risk.destructive_reason(tool, {arg: cmd}) for tool, arg in (("terminal", "command"), ("execute_code", "code")))
    except Exception:  # noqa: BLE001 - cannot classify: keep it waiting
        return True


def timer_floor(card: dict) -> str | None:
    """Why the answer timer must leave this card waiting for the person (it is never allowed by the clock), or None.

    ``instructions``: a write to an agent-instruction file (:func:`protected_write`: upstream always asks the person);
    ``money``: a paid tool past its spend limit (patch p10), or anything that pays / buys / moves money;
    ``org``: an org policy card (a plugin rule that is not ours: only its owner answers it);
    ``guardian``: the Smart guardian denied it; ``password``: typing a password;
    ``delete``: an irreversible delete outside scratch locations (the same floor as Smart: ``command_risk``).
    The Vixi floors that never get a card at all (its own secrets, operating the Vixi app, the firewall) stay blocked
    upstream of this; payments approved on the device (payments.py) are not approval cards and are never timed.

    A helper's card is judged on its raw description (:func:`unlabelled`); its label (the helper's goal) still counts for
    the money words, so "Helper “Buy the domain”" keeps waiting for the person."""
    raw = unlabelled(card)
    floor = _timer_floor(raw)
    if floor is None and raw is not card and _MONEY.search(str(card.get("description") or "")):
        return "money"
    return floor


def _timer_floor(card: dict) -> str | None:
    if protected_write(card):
        return "instructions"
    if over_spend_limit(card):
        return "money"
    if card.get("smart_denied"):
        return "guardian"
    key = _ask_key(card)
    if key in _TIMER_FLOOR_KEYS:
        return "money" if key == "payments" else "password"
    if key is None and _foreign_plugin_rule(card):
        return "org"
    if card.get("kind") in ("payment", "money"):
        return "money"
    text = f"{parse_ask(card.get('description'))[1]} {card.get('command') or ''}"
    if _MONEY.search(text):
        return "money"
    if card.get("hold") is True:
        return "delete"
    return "delete" if _irreversible_delete(card) else None


def card_smart_runs(card: dict) -> bool:
    """Would a Smart chat have run this pending approval without asking? Only an upstream gate card that clears the
    plugin's Smart floor (an irreversible delete keeps its card). Plugin asks are not settled: Smart asks for them too, and
    neither is a write to an agent-instruction file (:func:`protected_write`)."""
    if protected_write(card):
        return False
    card = unlabelled(card)
    if card.get("smart_denied") or over_spend_limit(card) or _ask_key(card) is not None or _foreign_plugin_rule(card):
        return False
    try:
        from . import command_risk
        return command_risk.destructive_reason("terminal", {"command": str(card.get("command") or "")}) is None
    except Exception:  # noqa: BLE001
        return False



# ------------------------------------------------------------------------------------------- approval headline (``what``)
# Python twin of packages/protocol ``approvalWhat`` + the ``what`` part of ``shapeApprovalRequest`` (approvals.ts): the
# plain, localisable headline ``{id, target?}`` a card shows instead of upstream's description. The ask book puts it on a
# helper's ask (``swarm.ask``, ``GET asks``, snapshot rows) so those cards read like the live one. Parity suite:
# packages/protocol/approval-what.vectors.json (both sides run it). The regexes follow JavaScript's rules: ``\w``/``\b``
# ASCII (re.ASCII), ``\s`` / trim JavaScript's whitespace set, lengths in UTF-16 code units.
APPROVAL_AUTO_KEYS = ("quit_close", "submit_forms", "install", "destructive", "send_as_you", "uploads", "payments",
                      "passwords", "protected_apps")
_JS_WS = "\t\n\v\f\r                 " \
         " 　﻿"
_S = "[" + _JS_WS + "]"          # JavaScript \s
_NS = "[^" + _JS_WS + "]"        # JavaScript \S
_NL = "\n\r  "         # what JavaScript's "." never matches


def _rx(pattern: str, flags: int = 0) -> re.Pattern[str]:
    return re.compile(pattern, flags | re.ASCII)


_W_SPLIT_HEAD = _rx(_S + r"*(?:&&|\|\||[;|\n])" + _S + "*")
_W_SPLIT_PART = _rx(_S + r"*(?:&&|\|\||[;\n])" + _S + "*")
_W_WORD = _rx(r'"[^"]*"|\'[^\']*\'|' + _NS + "+")
_W_UNQUOTE = _rx(r"^[\"']|[\"']\Z")
_W_WRAPPER = _rx(r"^(sudo|env|exec|nohup|time|command|\w+=[^" + _NL + r"]*)\Z")
_W_FLAG = _rx(r"^/[sqf]\Z", re.I)
_W_HOME = _rx(r"^/(?:Users|home)/[^/]+(?=/|\Z)")
_W_URL_HOST = _rx(r"https?://([^/" + _JS_WS + r"'\"?:]+)")
_W_SCP_HOST = _rx(r"(?:^|" + _S + r")(?:[\w.-]+@)?([A-Za-z0-9][\w-]*(?:\.[\w-]+)+):" + _NS)
_W_DELETE = ("rm", "unlink", "shred", "trash", "srm", "remove-item", "ri", "del", "rmdir", "rd")
_W_AUTO_RULE = _rx(r"^plugin_rule:vixi_ask:(\w+):")
_W_SYNTHETIC = _rx(r"^<[\w.]+> \(plugin approval rule\)\Z")
_W_NOT_IN_AUTO = _rx(_S + r"*Not allowed in Auto yet\.?" + _S + r"*\Z")
_W_RULES: tuple[tuple[re.Pattern[str], str], ...] = tuple((_rx(p, re.I), i) for p, i in (
    (r"git reset --hard|git clean|uncommitted changes|untracked files", "discardChanges"),
    (r"force push|push --force|remote history", "forcePush"),
    (r"branch force delete|delete a git branch", "deleteBranch"),
    (r"\bsql (drop|truncate|delete)\b|database data|database table|every row of a table", "dropData"),
    (r"format (filesystem|drive)|format-volume|\bmkfs\b|disk copy|block device|wipe (disk|free)|clear-disk|diskpart|"
     r"erase a disk|overwrite a disk", "eraseDisk"),
    (r"\bkill|stop/restart|stop service|stop-service|stop/delete service|force-quit|stop every running|"
     r"container lifecycle", "stopProcess"),
    (r"chmod|chown|icacls|writable|permissions|reset acls", "changePermissions"),
    (r"system (config|file)|sign-in file|shell-rc|credential/ssh|in-place edit|overwrite project env|"
     r"settings or secrets file", "changeSystemFile"),
))
_W_DELETE_WORDS = _rx(r"delete|\brm\b|remove-item|recursive|unlink", re.I)
_W_PROTECTED = _rx(r"^write to protected agent-instruction file", re.I)
_W_WRITE_TO = _rx(r"^<write to ([^" + _NL + r"]+)>\Z")
_W_PROTECTED_FILES = _rx(r"file\(s\): ([^" + _NL + r"]+?)\. ", re.I)


def _u16(s: str) -> int:
    return len(s.encode("utf-16-le", "surrogatepass")) // 2


def _clip_target(s: str, n: int = 60) -> str:
    if _u16(s) <= n:
        return s
    # cut in UTF-16 units like JavaScript; half of a surrogate pair is dropped (never a lone surrogate on the wire)
    head = s.encode("utf-16-le", "surrogatepass")[: 2 * (n - 1)].decode("utf-16-le", "ignore")
    return head + "…"


def _first_words(command: str) -> list[str]:
    head = _W_SPLIT_HEAD.split(command)[0]
    return [_W_UNQUOTE.sub("", w) for w in _W_WORD.findall(head)]


def _delete_targets(command: str) -> list[str]:
    ops: list[str] = []
    for part in _W_SPLIT_PART.split(command):
        w = [x for x in _first_words(part) if not _W_WRAPPER.search(x)]
        name = (w[0] if w else "").split("/")[-1].lower()
        if name not in _W_DELETE:
            continue
        ops += [x for x in w[1:] if not x.startswith("-") and not _W_FLAG.search(x) and x != "--"]
    return ops


def _host_of(text: str) -> str | None:
    m = _W_URL_HOST.search(text) or _W_SCP_HOST.search(text)
    return m.group(1) if m else None


def approval_what(description: Any = None, command: Any = None, auto_key: Any = None) -> dict[str, str] | None:
    """``approvalWhat`` (approvals.ts): ``{"id", "target"?}`` or None."""
    d = (description if isinstance(description, str) else "").strip(_JS_WS)
    c = (command if isinstance(command, str) else "").strip(_JS_WS)
    k = auto_key if isinstance(auto_key, str) else ""
    if not c and not k:
        return None
    if k == "send_as_you":
        return None
    if _W_PROTECTED.search(d):     # upstream's always-ask write guard (:func:`protected_write`): "Edit AGENTS.md"
        m = _W_WRITE_TO.search(c)
        files = m.group(1).strip(_JS_WS) if m else ""
        if not files:
            m = _W_PROTECTED_FILES.search(d)
            files = m.group(1).strip(_JS_WS) if m else ""
        return {"id": "changeInstructions", "target": _clip_target(_W_HOME.sub("~", files, count=1))} if files else None
    if _rx(r"\bin the cloud browser\b", re.I).search(d):
        return None
    if _rx(r"pipe remote content|execute remote|script from the internet|process substitution", re.I).search(d):
        return {"id": "runRemoteScript"}
    if k == "uploads" or _rx(r"^upload\b|exfiltration|via curl/wget", re.I).search(d):
        to = _rx(r"\bto ([\w.-]+\.[a-z]{2,})\b", re.I).search(d)
        host = _host_of(c) or (to.group(1) if to else None)
        return {"id": "upload", "target": _clip_target(host)} if host else None
    if _rx(r"package manager uninstall|^uninstall\b", re.I).search(d):
        return {"id": "uninstall"}
    if k == "install" or _rx(r"^install\b", re.I).search(d):
        m = _rx(r"^install (" + _NS + "+)", re.I).search(d)
        name = m.group(1) if m else None
        return {"id": "install", "target": _clip_target(name, 40)} if name and name not in ("software", "or") else None
    for rx, wid in _W_RULES:
        if rx.search(d):
            return {"id": wid}
    first = (_delete_targets(c) or [None])[0]
    target = _clip_target(_W_HOME.sub("~", first, count=1)) if first else None
    if k == "destructive" or target or _W_DELETE_WORDS.search(d):
        if target and target not in ("/", "~"):
            return {"id": "deleteAt", "target": target}
        return {"id": "delete"} if _W_DELETE_WORDS.search(d) else None
    return None


def card_what(card: dict) -> dict[str, str] | None:
    """The headline of an ``approval.request`` payload the way ``shapeApprovalRequest`` makes it (plugin marker, the real
    command of a plugin card, the Auto key), read from a helper card's raw description (:func:`unlabelled`): the helper's
    label (its goal) never picks the headline."""
    try:
        card = unlabelled(card)
        command = card.get("command") if isinstance(card.get("command"), str) else ""
        key, description = parse_ask(card.get("description"))
        if _W_SYNTHETIC.search(command):
            i = description.find(_CMD_SPLIT)
            command = description[i + len(_CMD_SPLIT):] if i >= 0 else ""
            if i >= 0:
                description = description[:i]
        rule = _W_AUTO_RULE.match(str(card.get("pattern_key") or ""))
        from_rule = rule.group(1) if rule else None
        auto_key = from_rule if from_rule in APPROVAL_AUTO_KEYS else key if key in APPROVAL_AUTO_KEYS \
            else card.get("auto_key") if isinstance(card.get("auto_key"), str) else None
        if auto_key:
            description = _W_NOT_IN_AUTO.sub("", description, count=1)
        return approval_what(description, command, auto_key)
    except Exception:  # noqa: BLE001 - no headline: the card shows its description
        return None
