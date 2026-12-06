"""The model passes of the scoped memory eval (``run.py --llm``): upstream memory alone vs upstream +
``vixi_scoped``, with a real model through ``model.Model``.

* ``synthetic``: the 24 probes of ``probes.json`` answered from each condition's memory (regex-graded),
  and tool routing (does a scope-specific "remember" go to ``scoped_memory``).
* ``continuity``: ``continuity.json``'s five sessions ingested (upstream's review; plus the session-end
  extraction for scoped), then fresh sessions return to each scope.
* ``longmemeval``: a LongMemEval-S subset (stratified by question type; each question's evidence sessions
  plus distractors up to ``sessions`` in date order) ingested the same way, answered and LLM-judged.
* ``locomo``: one LoCoMo conversation ingested session by session, a stratified sample of its questions
  (categories 1-4) answered and LLM-judged.
"""

from __future__ import annotations

import json
import random
import re
import tempfile
from pathlib import Path
from typing import Any, Callable

from vixi.evals.scoped_memory import agent_sim as sim
from vixi.evals.scoped_memory.model import BudgetExceeded, Model

HERE = Path(__file__).resolve().parent


def _rate(rows: list[dict[str, Any]], key: str = "ok") -> float:
    return round(sum(bool(r[key]) for r in rows) / max(1, len(rows)), 3)


def _mean(rows: list[dict[str, Any]], key: str) -> float:
    return round(sum(r[key] for r in rows) / max(1, len(rows)), 1)


def _fake_repo(base: Path, name: str, remote: str) -> Path:
    root = base / "repos" / name
    (root / ".git").mkdir(parents=True, exist_ok=True)
    (root / ".git" / "config").write_text(f'[remote "origin"]\n\turl = https://{remote}.git\n', encoding="utf-8")
    return root


# ---------------------------------------------------------------------------------------------- synthetic

def synthetic(model: Model, base: Path, condition_factory: Callable[[str, Path], Any], probes: dict[str, Any]
              ) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for name in ("upstream_default", "upstream_unlimited", "scoped"):
        cond = condition_factory(name, base / "synthetic")
        rows = []
        for p in probes["probes"]:
            if not (p.get("answer") or p.get("answer_absent")):
                continue
            ctx = cond.context(p, f"llm-{name}-{p['id']}")
            reply = model.text(f"{sim.BASE_SYSTEM}\n\n{ctx['system']}",
                               (ctx["recall"] + "\n\n" if ctx["recall"] else "") + p["query"], purpose="answer")
            ok = all(re.search(rx, reply, re.IGNORECASE | re.MULTILINE) for rx in p.get("answer", []))
            ok = ok and not any(re.search(rx, reply, re.IGNORECASE) for rx in p.get("answer_absent", []))
            rows.append({"id": p["id"], "ok": bool(ok), "tokens": (len(ctx["system"]) + len(ctx["recall"])) // 4,
                         "answer": reply[:300]})
        out[name] = {"answer_accuracy": _rate(rows), "memory_tokens_mean": _mean(rows, "tokens"), "rows": rows}
    out["routing"] = routing(model, base, condition_factory, probes)
    return out


def routing(model: Model, base: Path, condition_factory: Callable[[str, Path], Any], probes: dict[str, Any]
            ) -> dict[str, Any]:
    from plugins.memory import import_provider_module
    from tools.memory_tool import MEMORY_SCHEMA

    scoped = import_provider_module("vixi_scoped")
    cond = condition_factory("scoped", base / "route")
    provider = cond.provider("route", {})
    system = f"{sim.BASE_SYSTEM}\n\n{provider.system_prompt_block()}"
    rows = []
    for item in probes["routing"]["items"]:
        msg = model.chat([{"role": "system", "content": system}, {"role": "user", "content": item["say"]}],
                         purpose="routing", tools=[MEMORY_SCHEMA, scoped.TOOL_SCHEMA], max_tokens=250)
        names = [c.function.name for c in (getattr(msg, "tool_calls", None) or [])]
        picked = names[0] if names else "none"
        rows.append({"say": item["say"], "picked": picked, "ok": picked in item["want"].split("|")})
    return {"accuracy": _rate(rows), "rows": rows}


# ---------------------------------------------------------------------------------------------- continuity

def continuity(model: Model, base: Path) -> dict[str, Any]:
    spec = json.loads((HERE / "continuity.json").read_text(encoding="utf-8"))
    repos = {"vixi": _fake_repo(base, "vixi", "github.com/aradhajari/vixi"),
             "api": _fake_repo(base, "api", "github.com/acme/api")}
    up, sc = base / "cont-upstream", base / "cont-scoped"
    for home in (up, sc):
        home.mkdir(parents=True)
    sim.seed_user(up, spec["user_profile"])
    ingest = []
    for i, s in enumerate(spec["sessions"]):
        cwd = repos.get(s["ctx"].get("repo", ""))
        review = sim.upstream_review(model, up, s["messages"])
        sim.copy_builtin(up, sc)
        scoped = sim.scoped_session(model, sc, f"c{i}-{s['id']}", s["messages"], cwd=cwd)
        ingest.append({"id": s["id"], "upstream_review": review, "scoped_store": scoped})
    out: dict[str, Any] = {"ingest": ingest, "memory_md": sim.builtin_text(up)}
    store = sim.provider(sc, "inspect").store.read()
    out["scoped_store"] = {"notes": {k: v.get("text") for k, v in store.get("notes", {}).items()},
                           "facts": [f"{f['scope']}: {f['text']}" for f in store.get("facts", {}).values()]}
    for label, home, scoped in (("upstream", up, False), ("scoped", sc, True)):
        rows = []
        for r in spec["returns"]:
            cwd = repos.get(r["ctx"].get("repo", ""))
            res = sim.answer(model, home, r["q"], scoped=scoped, session=f"ret-{label}-{r['id']}", cwd=cwd)
            ok = all(re.search(rx, res["answer"]) for rx in r["expect"])
            leak = any(re.search(rx, res["answer"]) for rx in r["absent"])
            rows.append({"id": r["id"], "ok": ok and not leak, "leak": leak, "tokens": res["memory_tokens"],
                         "answer": res["answer"][:300]})
        out[label] = {"accuracy": _rate(rows), "leak_rate": _rate(rows, "leak"),
                      "memory_tokens_mean": _mean(rows, "tokens"), "rows": rows}
    return out


# ---------------------------------------------------------------------------------------------- benchmarks

def _qa(model: Model, base: Path, tag: str, sessions: list[list[dict[str, Any]]], questions: list[dict[str, Any]]
        ) -> dict[str, list[dict[str, Any]]]:
    """Ingest *sessions* into both setups, then ask *questions* (``q``, ``ref``, ``preface``, ``type``)."""
    up, sc = base / f"{tag}-up", base / f"{tag}-sc"
    up.mkdir(parents=True)
    sc.mkdir(parents=True)
    for i, messages in enumerate(sessions):
        sim.upstream_review(model, up, messages)
        sim.copy_builtin(up, sc)
        sim.scoped_session(model, sc, f"{tag}-s{i}", messages)
    rows: dict[str, list[dict[str, Any]]] = {"upstream": [], "scoped": []}
    for j, q in enumerate(questions):
        for label, home, scoped in (("upstream", up, False), ("scoped", sc, True)):
            res = sim.answer(model, home, q["q"], scoped=scoped, session=f"{tag}-q{j}-{label}",
                             preface=q.get("preface", ""))
            ok = sim.judge(model, q["q"], q["ref"], res["answer"])
            rows[label].append({"q": q["q"], "type": q["type"], "ref": q["ref"], "ok": ok, "recall": res["recall"],
                                "tokens": res["memory_tokens"], "answer": res["answer"][:240]})
    return rows


def _summ(rows: dict[str, list[dict[str, Any]]]) -> dict[str, Any]:
    out = {}
    for label, rs in rows.items():
        by: dict[str, list[bool]] = {}
        for r in rs:
            by.setdefault(r["type"], []).append(r["ok"])
        out[label] = {"accuracy": _rate(rs), "n": len(rs), "memory_tokens_mean": _mean(rs, "tokens"),
                      "recall_rate": _rate(rs, "recall"),
                      "by_type": {k: round(sum(v) / len(v), 3) for k, v in sorted(by.items())}}
    return out


def longmemeval(model: Model, base: Path, path: Path, *, per_type: int, sessions: int, seed: int = 7
                ) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    rng = random.Random(seed)
    picked = []
    for qtype in sorted({q["question_type"] for q in data}):
        pool = [q for q in data if q["question_type"] == qtype and not q["question_id"].endswith("_abs")]
        picked += rng.sample(pool, min(per_type, len(pool)))
    rows: dict[str, list[dict[str, Any]]] = {"upstream": [], "scoped": []}
    for k, q in enumerate(picked):
        ids = q["haystack_session_ids"]
        keep = {i for i, sid in enumerate(ids) if sid in set(q["answer_session_ids"])}
        others = [i for i in range(len(ids)) if i not in keep]
        rng.shuffle(others)
        keep |= set(others[: max(0, sessions - len(keep))])
        # Haystack order is date order; each session opens with its date, as the benchmark's own prompts do.
        dated = [[{"role": "user", "content": f"(Date: {q['haystack_dates'][i]})"},
                  {"role": "assistant", "content": "OK."}, *q["haystack_sessions"][i]] for i in sorted(keep)]
        got = _qa(model, base, f"lme{k}", dated, [{"q": q["question"], "ref": str(q["answer"]),
                                                    "type": q["question_type"],
                                                    "preface": f"(Today is {q['question_date']}.) "}])
        for label in rows:
            rows[label] += got[label]
    return {"questions": len(picked), "sessions_per_question": sessions, **_summ(rows), "rows": rows}


def locomo(model: Model, base: Path, path: Path, *, conv: int, questions: int, seed: int = 7) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))[conv]
    c = data["conversation"]
    a, b = c["speaker_a"], c["speaker_b"]
    sessions = []
    n = 1
    while f"session_{n}" in c:
        turns = c[f"session_{n}"]
        msgs = [{"role": "user", "content": f"(Date: {c.get(f'session_{n}_date_time', '')}. A conversation between "
                                            f"{a} and {b}.)"}, {"role": "assistant", "content": "OK."}]
        msgs += [{"role": "user" if t["speaker"] == a else "assistant", "content": f"{t['speaker']}: {t['text']}"}
                 for t in turns]
        sessions.append(msgs)
        n += 1
    rng = random.Random(seed)
    qa = [x for x in data["qa"] if x.get("category") in (1, 2, 3, 4) and "answer" in x]
    by_cat: dict[int, list[dict[str, Any]]] = {}
    for x in qa:
        by_cat.setdefault(x["category"], []).append(x)
    names = {1: "multi-hop", 2: "temporal", 3: "open-domain", 4: "single-hop"}
    share = max(1, questions // len(by_cat))
    picked = [x for cat in sorted(by_cat) for x in rng.sample(by_cat[cat], min(share, len(by_cat[cat])))]
    rows = _qa(model, base, f"locomo{conv}", sessions,
               [{"q": x["question"], "ref": str(x["answer"]), "type": names[x["category"]]} for x in picked])
    return {"conversation": data.get("sample_id", conv), "sessions": len(sessions), "questions": len(picked),
            **_summ(rows), "rows": rows}


def run(model: Model, condition_factory: Callable[[str, Path], Any], probes: dict[str, Any], *, parts: list[str],
        lme: Path, locomo_path: Path, lme_per_type: int, lme_sessions: int, locomo_questions: int) -> dict[str, Any]:
    report: dict[str, Any] = {}
    with tempfile.TemporaryDirectory(prefix="vixi-scoped-llm-") as tmp:
        base = Path(tmp)
        steps: list[tuple[str, Callable[[], Any]]] = [
            ("synthetic", lambda: synthetic(model, base, condition_factory, probes)),
            ("continuity", lambda: continuity(model, base)),
            ("longmemeval", lambda: longmemeval(model, base, lme, per_type=lme_per_type, sessions=lme_sessions)),
            ("locomo", lambda: locomo(model, base, locomo_path, conv=0, questions=locomo_questions)),
        ]
        for name, step in steps:
            if name not in parts:
                continue
            try:
                report[name] = step()
            except BudgetExceeded as exc:
                report[name] = {"stopped": str(exc)}
                break
            finally:
                report["spend"] = model.report()
    return report
