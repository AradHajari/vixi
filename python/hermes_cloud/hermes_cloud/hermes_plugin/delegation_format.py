"""Result offloading/compaction and goal-title formatting helpers extracted from delegation_ext.py (PY-20)."""
from __future__ import annotations

import json
import os
import re
import unicodedata
from pathlib import Path
from typing import Any

from . import swarm_events

_clip = swarm_events.clip
LARGE = 16 * 1024          # §2: bigger values never go in a row
PREVIEW = 2 * 1024
COMPACT_MAX = 3_500
COMPACT_HARD = 6_000

STEER_NOTE_LEAD = "The person messaged this helper directly"


def _facts_label(answers: list[str]) -> str:
    """The plain-text heading for Vixi's facts in a parent's result: a steer is not an approval (round-2 verifier)."""
    steered = any(isinstance(a, str) and a.startswith(STEER_NOTE_LEAD) for a in answers)
    approved = any(isinstance(a, str) and not a.startswith(STEER_NOTE_LEAD) for a in answers)
    if steered and approved:
        return "Approvals and the person's messages (recorded by Vixi, not by the helper): "
    if steered:
        return "The person's messages to this helper (recorded by Vixi, not by the helper): "
    return "Approvals (recorded by Vixi, not by the helper): "


def result_ref(run_id: str, member_id: str) -> str:
    """Where a helper's whole result lives, relative to ``$HERMES_HOME`` (board_read(member) pages it)."""
    safe = lambda s: "".join(c for c in str(s) if c.isalnum() or c in "-_")[:64] or "x"  # noqa: E731
    return f"swarm/{safe(run_id)}/{safe(member_id)}.result.txt"


def offload(run_id: str, member_id: str, text: str, home: Path | None = None) -> tuple[str, str]:
    """Write a result to ``$HERMES_HOME/swarm/<run>/<member>.result.txt``; ``(relative ref, absolute path)``."""
    home = home or Path(os.environ.get("HERMES_HOME", "/opt/data"))
    rel = result_ref(run_id, member_id)
    path = home / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return rel, str(path)


def _parse_json(text: str) -> Any:
    try:
        from tools.delegation_output_schema import extract_json_candidate
        text = extract_json_candidate(text)
    except Exception:  # noqa: BLE001
        text = text.strip()
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return None


def _size(text: str) -> int:
    return len(text.encode("utf-8"))


# (summary chars, other string chars, list items) per pass; the first pass whose view fits COMPACT_MAX wins
_COMPACT_PASSES = ((1500, 400, 12), (1000, 300, 10), (800, 220, 8), (600, 160, 6), (400, 120, 4), (300, 90, 3))


def _shrink(v: Any, chars: int, items: int, cut: list[int], depth: int = 0) -> Any:
    """``v`` with strings clipped to ``chars`` and lists to ``items`` (``cut`` counts [items dropped, texts clipped])."""
    if isinstance(v, str):
        if len(v) > chars:
            cut[1] += 1
            return _clip(v, chars)
        return v
    if isinstance(v, list):
        if len(v) > items:
            cut[0] += len(v) - items
        return [_shrink(x, chars, items, cut, depth + 1) for x in v[:items]]
    if isinstance(v, dict):
        if depth >= 3:   # deep structure: one clipped line
            text = json.dumps(v, ensure_ascii=False, default=str)
            return _shrink(text, chars, items, cut, depth)
        keys = list(v)[:24]
        cut[0] += len(v) - len(keys)
        return {k: _shrink(v[k], chars, items, cut, depth + 1) for k in keys}
    return v


def compact_view(summary: str, member_id: str, path: str, approvals: list[str] | None = None) -> str:
    """What the parent reads of a helper's result: the result itself when it is small, else a compact view that keeps
    the shape (valid JSON for a structured answer: status, summary, the first findings, artifacts, next steps...) with
    long texts and lists cut, an ``omitted`` count and where the whole result is. Always ≤ :data:`COMPACT_HARD` bytes
    (≤ :data:`COMPACT_MAX` before the approvals); the people's answers to its cards (``approvals``) are always kept."""
    where = f'board_read(member="{member_id}") pages it, or read_file {path}'
    answers = [_clip(a, 300) for a in (approvals or []) if isinstance(a, str) and a.strip()][-6:]
    parsed = _parse_json(summary)
    if isinstance(parsed, dict):
        whole = {**parsed, "approvals": answers} if answers else parsed
        text = summary if not answers and _size(summary) <= COMPACT_MAX else json.dumps(whole, ensure_ascii=False, default=str)
        if _size(text) <= COMPACT_MAX:
            return text
        body = {k: v for k, v in parsed.items() if k != "approvals"}
        for s_max, chars, items in _COMPACT_PASSES:
            cut = [0, 0]
            view: dict[str, Any] = {}
            for k, v in body.items():
                view[k] = _shrink(v, s_max if k == "summary" else chars, items, cut, 1)
            view["omitted"] = (f"{cut[0]} list items and {cut[1]} long texts cut from this view" if cut != [0, 0]
                               else "nothing")
            view["full_result"] = where
            text = json.dumps(view, ensure_ascii=False, default=str)
            if _size(text) <= COMPACT_MAX:
                break
        else:
            view = {"status": _clip(body.get("status") or "done", 20), "summary": _clip(body.get("summary") or "", 600),
                    "omitted": "the rest of the result is too long for this view", "full_result": where}
        if answers:
            view["approvals"] = answers
        text = json.dumps(view, ensure_ascii=False, default=str)
        return text if _size(text) <= COMPACT_HARD else json.dumps(
            {"status": view.get("status"), "summary": _clip(body.get("summary") or "", 300), "full_result": where,
             "approvals": answers[-2:]}, ensure_ascii=False, default=str)
    note = (_facts_label(answers) + " ".join(answers)) if answers else ""
    if _size(summary) <= COMPACT_MAX:
        return f"{summary}\n\n{note}" if note else summary
    # Plain text: its opening and its closing lines (where the outcome usually is), cut on line ends.
    head, tail = summary[:2300], summary[-900:]
    head = head[: head.rfind("\n")] if head.rfind("\n") > 1500 else head
    tail = tail[tail.find("\n") + 1:] if 0 <= tail.find("\n") < 400 else tail
    while _size(head) + _size(tail) > COMPACT_MAX - 300:
        head, tail = head[: int(len(head) * 0.9)], tail[int(len(tail) * 0.1):]
    gap = len(summary) - len(head) - len(tail)
    text = (f"{head.rstrip()}\n\n[… {gap} characters omitted. Whole result: {where}]\n\n{tail.lstrip()}"
            + (f"\n\n{note}" if note else ""))
    return text if _size(text) <= COMPACT_HARD else text[:COMPACT_HARD // 2]


def shape_result(entry: dict[str, Any], run_id: str, member_id: str, home: Path | None = None,
                 approvals: list[str] | None = None) -> Any:
    """Keep every helper's whole result in ``$HERMES_HOME/swarm/<run>/<member>.result.txt`` (``result_ref``), give the
    parent the compact view (:func:`compact_view`) in ``summary``, and return the small ``result`` for the member row
    (parsed structured output up to 16 KB, else ``{ref, preview}``)."""
    summary = entry.get("summary")
    if not isinstance(summary, str) or not summary:
        return None
    parsed = _parse_json(summary)
    rel, abs_path = offload(run_id, member_id, summary, home)
    entry["result_ref"] = rel
    entry["summary"] = compact_view(summary, member_id, abs_path, approvals)
    if _size(summary) <= LARGE:
        return parsed if isinstance(parsed, (dict, list)) else None
    short = parsed.get("summary") if isinstance(parsed, dict) and isinstance(parsed.get("summary"), str) else None
    preview = _clip(short or summary, PREVIEW)
    small = {"ref": rel, "preview": preview}
    if isinstance(parsed, dict):
        small.update({k: parsed[k] for k in ("status",) if isinstance(parsed.get(k), str)})
    return small


def envelope(result: Any, status: str, summary: Any) -> Any:
    """Every member's stored result has the default schema's ``status`` + ``summary`` (docs/SWARM.md §4): a child that
    answered in the shape its goal asked for (or plain text) keeps that answer under ``data``."""
    if isinstance(result, dict) and isinstance(result.get("status"), str) and isinstance(result.get("summary"), str):
        return result
    text = summary if isinstance(summary, str) else ""
    out: dict[str, Any] = {"status": {"done": "done", "failed": "failed", "stopped": "partial"}.get(status, "done"),
                           "summary": _clip(text.split("\n\n[Full result")[0], 600)}
    if isinstance(result, dict) and "ref" in result and "preview" in result:
        out.update({"ref": result["ref"], "preview": result.get("preview"), "summary": result.get("preview") or out["summary"]})
        if isinstance(result.get("status"), str):
            out["status"] = result["status"]
    elif result is not None:
        out["data"] = result
    return out



_TITLE_MAX = 64
_HEAD_MARK = re.compile(r"^\s*(?:#{1,6}\s+|>\s*)+")
_EMPHASIS = re.compile(r"""(^|[\s(\[{"'])(\*{1,3}|_{1,3}|~~)(?=\S)(.*?\S)\2(?=$|[\s,;:!?.)\]}"'])""")
_SENTENCE = re.compile(r"^(.{12,}?[.!?:;])(\s|$)")


def _one_line(v: Any) -> str:
    """Model-written text made safe for one line of a card or notice (review-instance #2): line breaks, control and
    format characters (escape sequences, bidi overrides) become spaces, runs of spaces one."""
    text = "".join(" " if unicodedata.category(ch) in ("Cc", "Cf", "Zl", "Zp") else ch for ch in str(v or ""))
    return re.sub(r"\s+", " ", text).strip()


# Models often write a helper's goal as a role prompt ("You are the helper named "Lead the cleanup". Do NOT ..."): its
# name is then the quoted name, else the task after the role sentence, never "You are …" (packages/client helperTitle).
_ROLE = re.compile(r"^(?:you\s+are|you['’]re|your\s+(?:name|role)\s+is|act\s+as)\b", re.I)
_ROLE_NAME = re.compile(r"""^(?:you\s+are|you['’]re|your\s+(?:name|role)\s+is|act\s+as)\b[^"“”«»「」.!?\n]{0,60}?["“«「]([^"“”«»「」\n]{2,80})["”»」]""", re.I)
# S12 F1 (prod, Fast): `You are 'Tidy scratch folders'.` (swarm-tree.ts ROLE_NAME_SQ): the single quote opens after a space
# (never an apostrophe inside a word) and closes before a space or punctuation.
_ROLE_NAME_SQ = re.compile(r"""^(?:you\s+are|you['’]re|your\s+(?:name|role)\s+is|act\s+as)\b[^"“”«»「」'‘’.!?\n]{0,60}?\s['‘]([^'‘’"“”.!?\n]{2,80})['’](?=$|[\s.,:;!?)])""", re.I)
_ROLE_END = re.compile(r"[.!?;](?:\s|$)")
_TASK_LEAD = re.compile(r"^(?:(?:your\s+(?:only\s+|main\s+|one\s+)?(?:job|task|goal|mission|assignment)(?:\s+here)?(?:\s+is|\s*:)|task|goal|title|name)\s*[:\-–—]?\s*(?:to\s+)?)", re.I)


def _clean_line(s: str) -> str:
    return _one_line(_EMPHASIS.sub(r"\1\3", _HEAD_MARK.sub("", _one_line(s)).replace("`", "")))


def _cap(s: str) -> str:
    return s[:1].upper() + s[1:] if s else s


def _past_roles(s: str) -> str:
    """``s`` without its leading role sentences ("You are a careful QA helper. ..."); "" when it is all role."""
    while s and _ROLE.match(s):
        end = _ROLE_END.search(s)
        s = s[end.end():].strip() if end else ""
    return s


def _task_lead(s: str) -> str:
    """``s`` without a "Your only job is to" / "Task:" lead, capitalised when one was removed."""
    t = _TASK_LEAD.sub("", s, count=1).strip()
    return _cap(t) if t != s else s


def _task_line(goal: str) -> str:
    """The line a helper's name comes from: the goal's first line, past a role prompt (see ``_ROLE``)."""
    lines = [ln for ln in (_clean_line(x) for x in re.split(r"\n+", goal.strip())) if ln]
    if not lines:
        return ""
    first = lines[0]
    if not _ROLE.match(first):
        return _task_lead(first)
    named = _ROLE_NAME.match(first) or _ROLE_NAME_SQ.match(first)
    if named and named.group(1).strip(" .,:;"):
        return named.group(1).strip().rstrip(".,:;")
    for line in lines:   # the role took the whole line: the task is on a later one
        task = _task_lead(_past_roles(line))
        if task:
            return task
    # Only a role: its first sentence without "You are (a|an|the)".
    end = _ROLE_END.search(first)
    role = first[: end.start()] if end else first
    return _cap(re.sub(r"^(?:you\s+are|you['’]re|your\s+(?:name|role)\s+is|act\s+as)\s+(?:(?:a|an|the)\s+)?", "", role, flags=re.I).rstrip(".!?;: "))


def goal_title(goal: Any) -> str:
    """A helper's name as every screen shows it (packages/client swarm-tree.ts ``helperTitle``, its twin): the first line
    or sentence of its task (a role prompt's quoted name, else the task after "You are …"), markup stripped, cut at a word
    with an ellipsis; one line, no control characters."""
    t = _task_line(str(goal or "")) if goal else ""
    cut = _SENTENCE.match(t)
    if cut:
        t = re.sub(r"[.:;]$", "", cut.group(1))
    if len(t) > _TITLE_MAX:
        at = t.rfind(" ", 0, _TITLE_MAX)
        t = re.sub(r"[\s,;:.-]+$", "", t[: at if at > 24 else _TITLE_MAX - 1]) + "…"
    return t


