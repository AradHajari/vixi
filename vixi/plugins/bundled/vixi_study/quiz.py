"""Quizzes: validate the questions the agent writes, and grade answers without guessing.

Kinds: ``mcq`` (one choice), ``multi`` (several), ``truefalse``, ``numeric`` (with tolerance), ``fill``
(any accepted text, compared case-, space- and punctuation-insensitively) and ``short`` (free text: the
tool returns the expected answer and rubric so the agent judges it, and records that judgement).
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any, Optional

KINDS = ("mcq", "multi", "truefalse", "numeric", "fill", "short")


class QuizError(ValueError):
    pass


def _norm(text: Any) -> str:
    text = unicodedata.normalize("NFKC", str(text)).casefold()
    text = re.sub(r"[^\w\s.-]", "", text)
    return re.sub(r"\s+", " ", text).strip().rstrip(".")


def validate(questions: Any) -> list[dict[str, Any]]:
    if not isinstance(questions, list) or not 1 <= len(questions) <= 100:
        raise QuizError("questions must be a list of 1 to 100 questions")
    out = []
    for n, q in enumerate(questions, 1):
        if not isinstance(q, dict):
            raise QuizError(f"question {n} must be an object")
        kind, prompt = str(q.get("kind") or "mcq"), str(q.get("prompt") or "").strip()
        if kind not in KINDS:
            raise QuizError(f"question {n}: kind must be one of {', '.join(KINDS)}")
        if not prompt:
            raise QuizError(f"question {n}: prompt is required")
        item: dict[str, Any] = {"n": n, "kind": kind, "prompt": prompt[:2000],
                                "explanation": str(q.get("explanation") or "")[:2000],
                                "topic": str(q.get("topic") or "").strip()[:80] or None}
        _ANSWER_CHECKS.get(kind, _short_answer)(n, kind, q, item)
        out.append(item)
    return out


def _choice_answer(n: int, kind: str, q: dict[str, Any], item: dict[str, Any]) -> None:
    answer, choices = q.get("answer"), q.get("choices")
    if not isinstance(choices, list) or not 2 <= len(choices) <= 10:
        raise QuizError(f"question {n}: give 2 to 10 choices")
    item["choices"] = [str(c)[:500] for c in choices]
    picks = answer if isinstance(answer, list) else [answer]
    if kind == "mcq" and len(picks) != 1:
        raise QuizError(f"question {n}: an mcq has exactly one correct choice index")
    if not picks or not all(isinstance(p, int) and not isinstance(p, bool) and 0 <= p < len(choices)
                            for p in picks):
        raise QuizError(f"question {n}: answer must be choice index(es) from 0 to {len(choices) - 1}")
    item["answer"] = sorted(set(picks))


def _truefalse_answer(n: int, kind: str, q: dict[str, Any], item: dict[str, Any]) -> None:
    if not isinstance(q.get("answer"), bool):
        raise QuizError(f"question {n}: answer must be true or false")
    item["answer"] = q["answer"]


def _numeric_answer(n: int, kind: str, q: dict[str, Any], item: dict[str, Any]) -> None:
    try:
        item["answer"] = float(q.get("answer"))
        item["tolerance"] = abs(float(q.get("tolerance") or 0))
    except (TypeError, ValueError):
        raise QuizError(f"question {n}: answer must be a number") from None
    item["unit"] = str(q.get("unit") or "")[:20]


def _fill_answer(n: int, kind: str, q: dict[str, Any], item: dict[str, Any]) -> None:
    answer = q.get("answer")
    accepted = answer if isinstance(answer, list) else [answer]
    accepted = [str(a) for a in accepted if str(a or "").strip()]
    if not accepted:
        raise QuizError(f"question {n}: give the accepted answer text(s)")
    item["answer"] = accepted[:10]


def _short_answer(n: int, kind: str, q: dict[str, Any], item: dict[str, Any]) -> None:
    answer = q.get("answer")
    if not str(answer or "").strip():
        raise QuizError(f"question {n}: give the expected answer for a short question")
    item["answer"] = str(answer)[:2000]
    item["rubric"] = str(q.get("rubric") or "")[:2000]


_ANSWER_CHECKS = {"mcq": _choice_answer, "multi": _choice_answer, "truefalse": _truefalse_answer,
                  "numeric": _numeric_answer, "fill": _fill_answer}


def _choice_index(value: Any, choices: list[str]) -> Optional[int]:
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    text = str(value).strip()
    if len(text) == 1 and text.isalpha():                     # "B"
        return ord(text.upper()) - ord("A")
    if text.isdigit():
        return int(text)
    for i, choice in enumerate(choices):                       # the choice text itself
        if _norm(choice) == _norm(text):
            return i
    return None


def grade_one(q: dict[str, Any], given: Any, judged: Optional[bool] = None) -> dict[str, Any]:
    kind = q["kind"]
    result: dict[str, Any] = {"n": q["n"], "topic": q.get("topic"), "given": given}
    if given is None or (isinstance(given, str) and not given.strip()):
        correct: Optional[bool] = False
    elif kind == "mcq":
        correct = _choice_index(given, q["choices"]) == q["answer"][0]
    elif kind == "multi":
        values = given if isinstance(given, list) else re.split(r"[,\s]+", str(given))
        picks = {_choice_index(v, q["choices"]) for v in values if str(v).strip()}
        correct = picks == set(q["answer"])
    elif kind == "truefalse":
        text = _norm(given)
        value = given if isinstance(given, bool) else (True if text in ("true", "t", "yes") else
                                                       False if text in ("false", "f", "no") else None)
        correct = value is q["answer"]
    elif kind == "numeric":
        try:
            number = float(re.sub(r"[^\d.eE+-]", "", str(given)) or "x")
            correct = abs(number - q["answer"]) <= q.get("tolerance", 0) + 1e-9
        except ValueError:
            correct = False
    elif kind == "fill":
        correct = _norm(given) in {_norm(a) for a in q["answer"]}
    else:  # short: the agent's judgement, or pending
        correct = judged
        if judged is None:
            result.update(needs_judgement=True, expected=q["answer"], rubric=q.get("rubric"))
    result["correct"] = correct
    if correct is False:
        result["expected"] = _expected_text(q)
        if q.get("explanation"):
            result["explanation"] = q["explanation"]
    return result


def _expected_text(q: dict[str, Any]) -> str:
    if q["kind"] in ("mcq", "multi"):
        return "; ".join(f"{chr(65 + i)}. {q['choices'][i]}" for i in q["answer"])
    if q["kind"] == "numeric":
        tol = f" (±{q['tolerance']:g})" if q.get("tolerance") else ""
        return f"{q['answer']:g}{(' ' + q['unit']) if q.get('unit') else ''}{tol}"
    if q["kind"] == "fill":
        return " / ".join(q["answer"])
    return str(q["answer"])


def grade(questions: list[dict[str, Any]], answers: dict[str, Any], judgements: dict[str, bool]) -> dict[str, Any]:
    results = [grade_one(q, answers.get(str(q["n"])), judgements.get(str(q["n"]))) for q in questions]
    scored = [r for r in results if r["correct"] is not None]
    score = sum(1 for r in scored if r["correct"])
    by_topic: dict[str, list[int]] = {}
    for r in scored:
        if r.get("topic"):
            t = by_topic.setdefault(r["topic"], [0, 0])
            t[0] += 1 if r["correct"] else 0
            t[1] += 1
    return {"score": score, "max": len(scored), "pending_judgement": len(results) - len(scored),
            "percent": round(100 * score / len(scored)) if scored else None,
            "by_topic": {t: f"{c}/{n}" for t, (c, n) in by_topic.items()}, "questions": results}
