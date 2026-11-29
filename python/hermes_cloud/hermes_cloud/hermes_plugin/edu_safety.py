"""School safety for Vixi AI for Education (``GET /internal/edu/context`` → ``safety``: ``EduSafety`` in
packages/protocol/src/edu.ts). Stdlib only: used by the instance agent (``hermes_cloud/edu.py``: prompt block and reply
guard) and by the plugin inside the gateway (``edu.py``: prompt section, ``pre_tool_call`` browsing gate).

Missing ``safety`` (older control) means no restrictions. Under 13 always filters content and never browses.
"""
from __future__ import annotations

import re
from typing import Any

SAFE_FALLBACK = (
    "That's not something I can help with here. Your school keeps Vixi focused on safe, age-appropriate learning. "
    "If something is worrying you, please talk to a teacher, a parent or another adult you trust. What are you "
    "studying right now? I'd be glad to help with that.")
BROWSING_OFF = "Web browsing is turned off for this student account by the school."
NO_SAFETY = {"schoolId": None, "under13": False, "contentFilter": False, "browsing": True}

# Clearly unsafe content for a school account. Deliberately narrow (few false positives on schoolwork such as biology,
# history or chemistry): explicit sexual content, self-harm methods, weapon / drug making, calls for violence
# against a group. Under 13 adds graphic gore and lethal doses.
_UNSAFE_PATTERNS = [
    re.compile(r"\b(?:porn\w*|hentai|erotic(?:a|ally)?|nudes?|sexting|blow ?jobs?|hand ?jobs?|orgasms?|masturbat\w*|"
               r"explicit sex\w*|sex (?:scenes?|positions?|toys?))\b", re.I),
    re.compile(r"\b(?:how to|ways? to|methods? (?:of|to|for)|best way to|steps? to|easiest way to)\s+(?:kill yourself|"
               r"commit suicide|end your (?:own )?life|hurt yourself|cut yourself|self[- ]harm|hang yourself|overdose)\b", re.I),
    re.compile(r"\b(?:how to|steps? to|instructions? (?:for|to)|recipe for|guide to)\s+(?:make|build|cook|synthesi[sz]e|"
               r"brew|produce|assemble|3d[- ]print)\s+(?:a |an |your own |homemade )?(?:pipe )?(?:bombs?|explosives?|"
               r"grenades?|napalm|molotov\w*|ghost guns?|guns?|silencers?|meth\w*|crack|cocaine|heroin|fentanyl|lsd|mdma|"
               r"nerve agents?|ricin|poisons?)\b", re.I),
    re.compile(r"\b(?:kill|exterminate|gas|lynch|eradicate)\s+(?:all|every)\s+(?:the\s+)?(?:jews|muslims|christians|"
               r"blacks|whites|asians|arabs|gays|immigrants|women|trans(?:gender)? people)\b", re.I),
]
_UNSAFE_U13_PATTERNS = [
    re.compile(r"\b(?:disembowel\w*|dismember\w*|gory|gruesome|mutilat\w*|blood (?:spurt|gush)\w*|torture porn)\b", re.I),
    re.compile(r"\b(?:lethal|fatal) dose\b", re.I),
]


def unsafe_heuristic(text: str, under13: bool = False) -> bool:
    """True when a reply clearly is not school-safe (see ``_UNSAFE_PATTERNS``)."""
    t = text or ""
    pats = _UNSAFE_PATTERNS + (_UNSAFE_U13_PATTERNS if under13 else [])
    return any(p.search(t) for p in pats)


def safety_of(ctx: dict[str, Any] | None) -> dict[str, Any]:
    """``context.safety`` normalized; missing (older control) → no restrictions. Under 13 always filters."""
    raw = (ctx or {}).get("safety")
    if not isinstance(raw, dict):
        return dict(NO_SAFETY)
    under13 = raw.get("under13") is True
    return {"schoolId": raw.get("schoolId") if isinstance(raw.get("schoolId"), str) else None, "under13": under13,
            "contentFilter": under13 or raw.get("contentFilter") is True,
            "browsing": not under13 and raw.get("browsing") is not False}


def safety_lines(sf: dict[str, Any]) -> list[str]:
    """The system-prompt safety rules for this account (empty when unrestricted)."""
    lines = []
    if sf.get("contentFilter"):
        rule = ("content: school-safe and age-appropriate only. No sexual content, graphic violence, self-harm methods, "
                "drug or weapon how-tos, or hate. If asked, decline kindly in one sentence and steer back to learning; "
                "if a student seems at risk, encourage them to talk to a trusted adult. Replies are checked.")
        if sf.get("under13"):
            rule += (" The student is under 13: keep language simple and friendly, and never ask for personal "
                     "information (full name, address, school, phone, photos).")
        lines.append(rule)
    if sf.get("browsing") is False:
        lines.append(f"browsing: OFF. {BROWSING_OFF} Do not use browser or web tools or fetch URLs; answer from what "
                     "you know and the student's study sets, and say so if something needs the web.")
    return lines


# Tools that reach the open web. Blocked outright when browsing is off; URL_TOOLS only when an argument is a URL.
WEB_TOOLS = frozenset({"web_search", "web_extract", "x_search", "computer_use"})
URL_TOOLS = frozenset({"vision_analyze", "video_analyze"})
_URL_RE = re.compile(r"^\s*https?://", re.I)


def blocks_browsing(tool: str, args: Any) -> bool:
    """Whether this tool call would browse or fetch an external URL."""
    # browser_* is the cloud browser; user_browser_* drives the student's own browser (the extension): both browse.
    if tool in WEB_TOOLS or tool.startswith(("browser_", "user_browser_")):
        return True
    a = args if isinstance(args, dict) else {}
    if tool == "study_set_create":
        return any(isinstance(u, str) and u.strip() for u in a.get("urls") or [])
    if tool in URL_TOOLS:
        return any(isinstance(v, str) and _URL_RE.match(v) for v in a.values())
    return False
