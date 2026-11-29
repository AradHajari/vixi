"""Tool risk scoring and policy decisions (docs/enterprise/CONTRACT.md §3), python mirror of
``packages/protocol/src/risk.ts``.

The table is ``packages/protocol/risk.json``, embedded in ``risk_table.py`` because the instance image copies only
the plugin's ``*.py`` files. Regenerate it after editing the JSON::

    python -m hermes_cloud.hermes_plugin.risk sync ../../packages/protocol/risk.json

pytest checks the embedded copy matches and runs ``packages/protocol/risk.vectors.json`` against both
implementations. Stdlib only (runs inside the Hermes gateway).
"""
from __future__ import annotations

import base64
import binascii
import math
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .risk_table import TABLE

EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})")
LIST_KEYS = frozenset({"to", "cc", "bcc", "recipients", "ids", "records", "users", "channels", "targets", "documents"})
DIMENSIONS = ("reversibility", "money", "reach", "sensitivity", "blast")


@dataclass
class Profile:
    tool: str
    action: str
    reach: str
    read_only: bool
    egress: bool
    shadow_safe: bool
    recipients: list[str] = field(default_factory=list)
    known: bool = True


def _matches(cond: Any, present: bool, value: Any) -> bool:
    if isinstance(cond, list):
        if not present:
            return "*missing" in cond
        s = str(value).lower()
        return any(c != "*missing" and c.lower() == s for c in cond)
    return present and isinstance(value, str) and re.search(cond, value, re.I) is not None


def _b64url_decode(s: str) -> str | None:
    if not re.fullmatch(r"[A-Za-z0-9_\-+/=]+", s):
        return None
    t = s.replace("-", "+").replace("_", "/").rstrip("=")
    if len(t) % 4 == 1:
        return None
    t += "=" * ((4 - len(t) % 4) % 4)
    try:
        return base64.b64decode(t, validate=True).decode("latin-1")
    except (binascii.Error, ValueError):
        return None


def _walk_strings(v: Any, out: list[str], key: str = "") -> None:
    if isinstance(v, str):
        out.append(v)
        if key == "raw":
            dec = _b64url_decode(v)
            if dec:
                out.append(dec)
    elif isinstance(v, list):
        for x in v:
            _walk_strings(x, out, key)
    elif isinstance(v, dict):
        for k, x in v.items():
            _walk_strings(x, out, str(k))


def find_recipients(args: Any) -> list[str]:
    strings: list[str] = []
    _walk_strings(args, strings)
    return sorted({m.group(0).lower() for s in strings for m in EMAIL_RE.finditer(s)})


def in_org(email_or_domain: str, org_domains: list[str] | None) -> bool:
    d = str(email_or_domain).lower().split("@")[-1]
    for o in org_domains or []:
        od = str(o).lower().lstrip(".")
        if od and (d == od or d.endswith("." + od)):
            return True
    return False


def classify_tool(tool: str, args: Any) -> Profile:
    a = args if isinstance(args, dict) else {}
    d = TABLE["tools"].get(tool)
    base = d if d is not None else TABLE["default"]
    action, reach = base["action"], base["reach"]
    for rule in base.get("rules") or []:
        if all(_matches(cond, k in a and a[k] is not None, a.get(k)) for k, cond in rule["when"].items()):
            action, reach = rule["action"], rule["reach"]
            break
    recipients = find_recipients(a) if base.get("recipients") and action != "read" else []
    return Profile(tool, action, reach, action == "read", bool(base.get("egress")), bool(base.get("shadowSafe")),
                   recipients, d is not None)


def _bucket(n: float, breaks: list[int]) -> int:
    i = 0
    while i < len(breaks) and n >= breaks[i]:
        i += 1
    return i


def parse_amount_text(s: str) -> float | None:
    """The largest number in an amount typed as text ("$50,000", "USD 50000", "50 000", "50.000,00", "12,50").

    Of two separators the last is the decimal point; a lone one followed by exactly 3 digits is a thousands separator
    (the larger reading). None when there is no digit. Mirrors parseAmountText in packages/protocol/src/risk.ts.
    """
    best = 0.0
    toks = re.findall(r"[0-9][0-9.,]*", re.sub(r"[\s\u00a0\u202f']", "", s))
    if not toks:
        return None
    for tok in toks:
        dot, comma = tok.rfind("."), tok.rfind(",")
        dec = ""
        if dot >= 0 and comma >= 0:
            dec = "." if dot > comma else ","
        elif dot >= 0 or comma >= 0:
            sep = "." if dot >= 0 else ","
            at = tok.rfind(sep)
            if tok.find(sep) == at and not (len(tok) - at - 1 == 3 and tok[:at] != "0"):
                dec = sep
        if dec:
            at = tok.rfind(dec)
            n = float(re.sub(r"[.,]", "", tok[:at]) + "." + tok[at + 1:])
        else:
            n = float(re.sub(r"[.,]", "", tok))
        best = max(best, n)
    return best


def _amount_minor(d: dict[str, Any], a: dict[str, Any]) -> int:
    ma = d.get("amountMinorArg")
    if ma and isinstance(a.get(ma), (int, float)) and not isinstance(a.get(ma), bool):
        return max(0, a[ma])
    arg = d.get("amountArg")
    if not arg:
        return 0
    v = a.get(arg)
    if isinstance(v, str) and v.strip():
        n = parse_amount_text(v)
        if n is None:
            return 2**53 - 1  # no digits at all: an unknown amount is the top money bucket, never "no money"
    elif isinstance(v, (int, float)) and not isinstance(v, bool):
        n = float(v)
    else:
        n = math.nan
    return math.floor(n * 100 + 0.5) if math.isfinite(n) and n > 0 else 0


def _max_classification(args: Any, ctx: dict[str, Any]) -> int:
    cls = TABLE["classifications"]
    best = cls.get(ctx.get("classification") or "", 0)

    def walk(v: Any) -> None:
        nonlocal best
        if isinstance(v, list):
            for x in v:
                walk(x)
        elif isinstance(v, dict):
            for k, x in v.items():
                if k == "classification" and isinstance(x, str) and x.lower() in cls:
                    best = max(best, cls[x.lower()])
                else:
                    walk(x)

    walk(args)
    return best


def score_risk(tool: str, args: Any, ctx: dict[str, Any] | None = None, profile: Profile | None = None) -> dict[str, int]:
    ctx = ctx or {}
    a = args if isinstance(args, dict) else {}
    p = profile or classify_tool(tool, a)
    d = TABLE["tools"].get(tool) or TABLE["default"]
    rev = TABLE["actions"][p.action]
    if p.egress and ctx.get("tainted"):
        rev = max(rev, TABLE["actions"]["send"])
    reach = TABLE["reach"][p.reach]
    if p.recipients:
        outside = any(not in_org(r, ctx.get("orgDomains")) for r in p.recipients)
        reach = TABLE["reach"]["external"] if outside else TABLE["reach"]["company"]
    money = _bucket(_amount_minor(d, a), TABLE["moneyMinorBreaks"])
    sens = _max_classification(a, ctx)
    count = 0
    if not p.read_only:
        count = len(p.recipients) or 1
        for k, v in a.items():
            if k in LIST_KEYS and isinstance(v, list):
                count = max(count, len(v))
    blast = _bucket(count, TABLE["blastBreaks"])
    w = TABLE["weights"]
    moving = rev >= 1 or reach >= 1 or money >= 1
    raw = max(w["reversibility"] * rev, w["money"] * money, w["reach"] * reach,
              w["sensitivity"] * sens if moving else 0, w["blast"] * blast if moving else 0)
    score = min(3, max(0, math.floor(raw + 0.5)))
    return {"reversibility": rev, "money": money, "reach": reach, "sensitivity": sens, "blast": blast, "score": score}


def glob_match(pattern: str, tool: str) -> bool:
    rx = "^" + ".*".join(re.escape(s) for s in str(pattern).split("*")) + "$"
    return re.match(rx, tool) is not None


def effective_mode(user_mode: str | None, ceiling: str | None) -> str:
    order = TABLE["modeStrictness"]
    known = [m for m in (user_mode, ceiling) if m and m in order]
    if not known:
        return "smart"
    return min(known, key=order.index)


def decide(tool: str, args: Any = None, ctx: dict[str, Any] | None = None) -> dict[str, Any]:
    """Same order and wording as risk.ts ``decide``. Returns ``{decision, reason, risk, profile}``."""
    ctx = ctx or {}
    a = args if isinstance(args, dict) else {}
    p = classify_tool(tool, a)
    risk = score_risk(tool, a, ctx, p)
    policy = ctx.get("policy") or {}
    stage_rule = TABLE["stages"].get(ctx.get("stage")) if ctx.get("stage") else None

    def out(decision: str, reason: str) -> dict[str, Any]:
        return {"decision": decision, "reason": reason, "risk": risk, "profile": p}

    if ctx.get("floorDenied"):
        return out("deny", "Blocked by a safety rule that always applies.")
    if any(glob_match(g, tool) for g in policy.get("deny") or []):
        return out("deny", f"Your organization's policy does not allow {tool}.")
    if stage_rule == "deny":
        return out("deny", f"This teammate is {ctx.get('stage')} and cannot act.")
    if stage_rule == "propose" and not p.read_only and not p.shadow_safe:
        return out("propose", "This teammate is in shadow mode: actions are proposed, not executed.")
    if ctx.get("tainted") and (risk["reversibility"] >= 2 or risk["reach"] == 3):
        return out("approve", "This run read content from outside the organization, so this action needs approval.")
    if risk["sensitivity"] >= TABLE["classifications"]["confidential"] and risk["reach"] == 3:
        return out("approve", "Confidential information would leave the organization, so this action needs approval.")
    if any(glob_match(g, tool) for g in policy.get("approve") or []):
        return out("approve", f"Your organization requires approval for {tool}.")
    if stage_rule == "supervised" and not p.shadow_safe and risk["score"] >= TABLE["supervisedThreshold"]:
        return out("approve", "This teammate is supervised: actions need approval.")
    mode = effective_mode(ctx.get("userMode"), policy.get("mode"))
    if risk["score"] >= TABLE["modeThresholds"][mode]:
        return out("approve", f"Risk {risk['score']} needs approval in {mode} mode.")
    return out("allow", "Within policy.")


def is_read_only(tool: str, args: Any = None) -> bool:
    return classify_tool(tool, args).read_only


def render_table_module(json_text: str) -> str:
    import json
    data = json.loads(json_text)
    return ('"""GENERATED from packages/protocol/risk.json by `python -m hermes_cloud.hermes_plugin.risk sync`. '
            'Do not edit."""\n'
            "import json\n\nTABLE = json.loads(r'''" + json.dumps(data, indent=1, ensure_ascii=False) + "''')\n")


def _main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[0] != "sync":
        print("usage: python -m hermes_cloud.hermes_plugin.risk sync <packages/protocol/risk.json>", file=sys.stderr)
        return 2
    src = Path(argv[1]).read_text(encoding="utf-8")
    (Path(__file__).parent / "risk_table.py").write_text(render_table_module(src), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(_main(sys.argv[1:]))
