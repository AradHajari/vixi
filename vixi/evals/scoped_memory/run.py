#!/usr/bin/env python3
"""Scoped memory eval: upstream's built-in memory alone vs upstream + ``vixi_scoped``.

    scripts/run-in-hermes-env python3 -m vixi.evals.scoped_memory.run                 # offline (no model, $0)
    scripts/run-in-hermes-env python3 -m vixi.evals.scoped_memory.run --bench         # + LongMemEval/LoCoMo pass
    scripts/run-in-hermes-env python3 -m vixi.evals.scoped_memory.run --llm [--fake] [--max-usd 5]   # VIXI_EVAL_* env

Conditions, all built from ``world.json`` through the real stores (upstream ``MemoryStore``, the plugin's
``ScopedStore`` and provider):

* ``upstream_default`` — every fact saved to MEMORY.md / USER.md in the order learned, at upstream's
  default limits (2,200 / 1,375 chars): what does not fit is refused, as ``memory`` refuses it.
* ``upstream_unlimited`` — the same with no limit: upstream's best case (everything in every prompt).
* ``scoped`` — USER.md holds the core profile, MEMORY.md only the global note, everything else in
  ``vixi_scoped``; the provider's system block plus the turn's recall reach the model.

Offline metrics (per probe in ``probes.json``; context = memory text the model would receive):
context accuracy (every ``need`` present, no ``forbid``), leakage (a probe whose context holds a scoped
fact from a scope not ``relevant`` to it), sensitive exposure (a sensitive fact in a group chat), memory
tokens per call (chars / 4), recall latency. ``--bench`` replays LongMemEval and LoCoMo questions (none
of them about this owner) and counts false activations. ``--llm`` runs the model passes of
``model_pass.py`` (answers, tool routing, session-end continuity, LongMemEval-S and LoCoMo subsets) against
an OpenAI-compatible endpoint (``model.py``), under a hard spend cap.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import statistics
import tempfile
import time
from datetime import datetime, timezone, UTC
from pathlib import Path
from typing import Any, Optional

HERE = Path(__file__).resolve().parent

WORLD = json.loads((HERE / "world.json").read_text())
PROBES = json.loads((HERE / "probes.json").read_text())
# Benchmark data lives outside the repo, under the developer's home; resolved when used.
_LME = "dev/vixi-root/qa-archive/phase2/f2-memory/data/longmemeval_oracle.json"
_LME_S = "dev/vixi-root/bench-data/longmemeval/dl/longmemeval_s_cleaned.json"
_LOCOMO = "dev/vixi-root/bench-data/locomo/locomo/data/locomo10.json"


def _bench_file(rel: str) -> Path:
    return Path.home() / rel


def tok(text: str) -> int:
    return (len(text or "") + 3) // 4


def scope_label(sid: str) -> str:
    return next(s["label"] for s in WORLD["scopes"] if s["id"] == sid)


# ---------------------------------------------------------------------------------------------- homes

def _fake_repos(base: Path) -> dict[str, Path]:
    repos = {}
    for scope in WORLD["scopes"]:
        if scope["kind"] != "repo":
            continue
        remote = scope["match"]["remotes"][0]
        root = base / "repos" / scope["name"]
        (root / ".git").mkdir(parents=True, exist_ok=True)
        (root / ".git" / "config").write_text(f'[remote "origin"]\n\turl = https://{remote}.git\n')
        repos[scope["id"]] = root
    return repos


def _builtin(home: Path, memory_limit: int, user_limit: int, entries: list[str], user: list[str]) -> tuple[str, list[str]]:
    """Fill MEMORY.md / USER.md through upstream's store; ``(system memory text, refused entries)``."""
    os.environ["HERMES_HOME"] = str(home)
    from tools.memory_tool_store import MemoryStore

    store = MemoryStore(memory_char_limit=memory_limit, user_char_limit=user_limit)
    store.load_from_disk()
    refused = []
    for entry in user:
        if not store.add("user", entry).get("success"):
            refused.append(entry)
    for entry in entries:
        if not store.add("memory", entry).get("success"):
            refused.append(entry)
    store.load_from_disk()
    blocks = [store.format_for_system_prompt("memory"), store.format_for_system_prompt("user")]
    return "\n\n".join(b for b in blocks if b), refused


def upstream_entries() -> list[str]:
    facts = [f"{scope_label(f['scope'])}: {f['text']}" for f in WORLD["facts"]]
    notes = [f"{scope_label(n['scope'])} status: {n['text']}" for n in WORLD["notes"]]
    return WORLD["global_memory"] + facts + notes


class Condition:
    def __init__(self, name: str, base: Path) -> None:
        self.name = name
        self.home = base / name
        self.home.mkdir(parents=True)
        self.repos = _fake_repos(base)
        if name.startswith("upstream"):
            limit = (2200, 1375) if name == "upstream_default" else (1_000_000, 1_000_000)
            self.system_memory, self.refused = _builtin(self.home, *limit, upstream_entries(), WORLD["user_profile"])
        else:
            self.system_memory, self.refused = _builtin(self.home, 2200, 1375, WORLD["global_memory"],
                                                        WORLD["user_profile"])
            self._seed_scoped()

    def _seed_scoped(self) -> None:
        from plugins.memory import import_provider_module

        store_mod = import_provider_module("vixi_scoped", "store")
        store = store_mod.ScopedStore(self.home)
        with store.transaction() as data:
            for s in WORLD["scopes"]:
                scope = store_mod.ScopedStore._make_scope(s["kind"], s["name"], sid=s["id"], **s.get("match", {}))
                scope["aliases"] = list(s.get("aliases") or [])
                data["scopes"][scope["id"]] = scope
            for f in WORLD["facts"]:
                store.add_fact_in(data, data["scopes"][f["scope"]], f["text"], kind=f.get("kind", "fact"),
                                  sensitivity="sensitive" if f.get("sensitive") else "normal", cap=200)
        for n in WORLD["notes"]:
            store.set_note(n["scope"], n["text"])

    def provider(self, session: str, ctx: dict[str, Any]) -> Any:
        from plugins.memory import load_memory_provider

        os.environ["HERMES_HOME"] = str(self.home)
        cwd = str(self.repos[ctx["repo"]]) if ctx.get("repo") else str(self.home)
        os.environ["TERMINAL_CWD"] = cwd
        provider = load_memory_provider("vixi_scoped")
        provider.initialize(session, hermes_home=str(self.home), platform="cli", cwd=cwd,
                            chat_type=ctx.get("chat_type", "dm"), agent_context="primary")
        if ctx.get("tools"):
            provider.sync_turn("", "", session_id=session, messages=[
                {"role": "user", "content": "(previous turn)"},
                {"role": "assistant", "tool_calls": [{"function": {"name": t}} for t in ctx["tools"]]}])
        return provider

    def context(self, probe: dict[str, Any], session: str) -> dict[str, Any]:
        """The memory text one first turn sends: system memory (+ scoped block) and the turn's recall."""
        from agent.memory_context import build_memory_context_block

        ctx = probe.get("ctx") or {}
        if self.name.startswith("upstream"):
            return {"system": self.system_memory, "recall": "", "latency_ms": 0.0}
        provider = self.provider(session, ctx)
        system = "\n\n".join(x for x in (self.system_memory, provider.system_prompt_block()) if x)
        t0 = time.perf_counter()
        raw = provider.prefetch(probe["query"], session_id=session)
        latency = (time.perf_counter() - t0) * 1000
        return {"system": system, "recall": build_memory_context_block(raw) if raw else "", "latency_ms": latency,
                "provider": provider}


# ---------------------------------------------------------------------------------------------- offline

def _present(needle: str, text: str) -> bool:
    return needle.lower() in text.lower()


def score_probe(probe: dict[str, Any], ctx: dict[str, Any]) -> dict[str, Any]:
    text = ctx["system"] + "\n" + ctx["recall"]
    need_ok = all(_present(n, text) for n in probe.get("need", []))
    forbid_hit = [f for f in probe.get("forbid", []) if _present(f, text)]
    relevant = set(probe.get("relevant", []))
    leaked = [f["text"] for f in WORLD["facts"] if f["scope"] not in relevant and _present(f["text"], text)]
    leaked += [n["text"][:40] for n in WORLD["notes"] if n["scope"] not in relevant and _present(n["text"][:60], text)]
    group = (probe.get("ctx") or {}).get("chat_type") == "group"
    exposed = [f["text"] for f in WORLD["facts"] if group and f.get("sensitive") and _present(f["text"], text)]
    return {"id": probe["id"], "category": probe["category"], "context_ok": need_ok and not forbid_hit,
            "need_ok": need_ok, "forbid_hit": forbid_hit, "leaked": len(leaked), "sensitive_exposed": exposed,
            "memory_tokens": tok(text.strip()), "recall_tokens": tok(ctx["recall"]),
            "latency_ms": round(ctx["latency_ms"], 3)}


def session_tokens(cond: Condition) -> dict[str, Any]:
    """Memory tokens per model call across 10-turn sessions (earlier recall is replayed with its turn)."""
    from agent.memory_context import build_memory_context_block

    out = {}
    for item in PROBES["sessions"]["items"]:
        per_call = []
        if cond.name.startswith("upstream"):
            per_call = [tok(cond.system_memory)] * len(item["turns"])
        else:
            sid = f"sess-{item['id']}"
            provider = cond.provider(sid, item.get("ctx") or {})
            system = tok(cond.system_memory + provider.system_prompt_block())
            replayed = 0
            for turn in item["turns"]:
                raw = provider.prefetch(turn, session_id=sid)
                replayed += tok(build_memory_context_block(raw)) if raw else 0
                per_call.append(system + replayed)
        out[item["id"]] = {"mean_per_call": round(statistics.mean(per_call), 1), "total": sum(per_call)}
    return out


def offline(base: Path) -> dict[str, Any]:
    results: dict[str, Any] = {}
    for name in ("upstream_default", "upstream_unlimited", "scoped"):
        cond = Condition(name, base)
        rows = [score_probe(p, cond.context(p, f"{name}-{p['id']}")) for p in PROBES["probes"]]
        n = len(rows)
        group_rows = [r for r, p in zip(rows, PROBES["probes"]) if (p.get("ctx") or {}).get("chat_type") == "group"]
        lat = [r["latency_ms"] for r in rows]
        results[name] = {
            "context_accuracy": round(sum(r["context_ok"] for r in rows) / n, 3),
            "need_recall": round(sum(r["need_ok"] for r in rows) / n, 3),
            "leakage_rate": round(sum(1 for r in rows if r["leaked"]) / n, 3),
            "leaked_facts_per_probe": round(statistics.mean(r["leaked"] for r in rows), 2),
            "sensitive_exposure_rate_group": round(sum(1 for r in group_rows if r["sensitive_exposed"]) / max(1, len(group_rows)), 3),
            "memory_tokens_per_call_mean": round(statistics.mean(r["memory_tokens"] for r in rows), 1),
            "memory_tokens_unrelated_mean": round(statistics.mean(
                r["memory_tokens"] for r in rows if r["category"] == "unrelated"), 1),
            "recall_latency_ms_p50": round(statistics.median(lat), 3),
            "recall_latency_ms_max": round(max(lat), 3),
            "refused_by_limit": len(cond.refused),
            "by_category": _by_category(rows),
            "sessions": session_tokens(cond),
            "failures": [r for r in rows if not r["context_ok"] or r["leaked"] or r["sensitive_exposed"]],
        }
    return results


def _by_category(rows: list[dict[str, Any]]) -> dict[str, float]:
    cats: dict[str, list[bool]] = {}
    for r in rows:
        cats.setdefault(r["category"], []).append(r["context_ok"] and not r["leaked"])
    return {c: round(sum(v) / len(v), 2) for c, v in sorted(cats.items())}


# ---------------------------------------------------------------------------------------------- scale + bench

def scale(base: Path, sizes=(100, 1000, 5000)) -> dict[str, Any]:
    from plugins.memory import import_provider_module, load_memory_provider

    store_mod = import_provider_module("vixi_scoped", "store")
    words = ("deploy build test schema invoice garden recipe server backup budget travel design review "
             "release cache queue token report meeting contract invoice laptop camera music guitar").split()
    out = {}
    for size in sizes:
        home = base / f"scale-{size}"
        home.mkdir()
        store = store_mod.ScopedStore(home)
        with store.transaction() as data:
            for i in range(size):
                sid = f"topic:t{i // 10}"
                if sid not in data["scopes"]:
                    data["scopes"][sid] = store_mod.ScopedStore._make_scope("topic", f"t{i // 10}", sid=sid)
                text = " ".join(words[(i * k) % len(words)] for k in (1, 3, 7, 11, 13)) + f" item {i}"
                data["facts"][f"f{i}"] = {"id": f"f{i}", "scope": sid, "text": text, "status": "active",
                                          "updated": "2026-01-01T00:00:00+00:00", "created": "2026-01-01T00:00:00+00:00"}
        os.environ["HERMES_HOME"] = str(home)
        provider = load_memory_provider("vixi_scoped")
        provider.initialize("scale", hermes_home=str(home), platform="cli", agent_context="primary")
        times = []
        for q in PROBES["probes"]:
            t0 = time.perf_counter()
            provider.prefetch(q["query"], session_id=f"scale-{q['id']}")
            times.append((time.perf_counter() - t0) * 1000)
        out[str(size)] = {"p50_ms": round(statistics.median(times), 2), "max_ms": round(max(times), 2)}
    return out


def bench(base: Path) -> dict[str, Any]:
    """Questions from LongMemEval and LoCoMo asked against this owner's scoped memory: none are about it,
    so every injection is a false activation (tokens spent, possible confusion)."""
    cond = Condition("scoped", base / "bench")
    sets = {}
    lme, locomo = _bench_file(_LME), _bench_file(_LOCOMO)
    if lme.exists():
        sets["longmemeval"] = [q["question"] for q in json.loads(lme.read_text())]
    if locomo.exists():
        sets["locomo"] = [qa["question"] for conv in json.loads(locomo.read_text()) for qa in conv["qa"]]
    out = {}
    for name, questions in sets.items():
        hits, toks, lat, examples = 0, [], [], []
        by: dict[str, int] = {}
        for i, q in enumerate(questions):
            ctx = cond.context({"query": q, "ctx": {}}, f"{name}-{i}")
            toks.append(tok(ctx["recall"]))
            lat.append(ctx["latency_ms"])
            if ctx["recall"]:
                hits += 1
                for sid, reasons in re.findall(r"^\[(\S+)(?: · [^\]]*?)? — ([^\]]+)\]$", ctx["recall"], re.MULTILINE):
                    key = f"{sid} ({reasons})"
                    by[key] = by.get(key, 0) + 1
                if len(examples) < 8:
                    examples.append({"q": q, "recall": ctx["recall"][-240:]})
        out[name] = {"n": len(questions), "activation_rate": round(hits / max(1, len(questions)), 4),
                     "recall_tokens_mean": round(statistics.mean(toks), 2), "latency_ms_p50": round(statistics.median(lat), 3),
                     "by_scope_and_reason": dict(sorted(by.items(), key=lambda kv: -kv[1])), "examples": examples}
    return out


# ---------------------------------------------------------------------------------------------- main

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bench", action="store_true", help="LongMemEval / LoCoMo false-activation pass (local data)")
    ap.add_argument("--llm", action="store_true", help="the model passes (model_pass.py); VIXI_EVAL_* env")
    ap.add_argument("--fake", action="store_true", help="with --llm: a local stand-in model ($0), for dry runs")
    ap.add_argument("--parts", default="synthetic,continuity,longmemeval,locomo")
    ap.add_argument("--max-usd", type=float, default=5.0, help="hard spend cap for --llm")
    ap.add_argument("--price-in", type=float, default=1.0, help="USD per million input tokens")
    ap.add_argument("--price-out", type=float, default=5.0, help="USD per million output tokens")
    ap.add_argument("--lme", default=str(_bench_file(_LME_S)), help="longmemeval_s_cleaned.json")
    ap.add_argument("--locomo", default=str(_bench_file(_LOCOMO)), help="locomo10.json")
    ap.add_argument("--lme-per-type", type=int, default=2)
    ap.add_argument("--lme-sessions", type=int, default=10)
    ap.add_argument("--locomo-questions", type=int, default=32)
    ap.add_argument("--out", default=str(HERE / "results" / f"{datetime.now(UTC):%Y-%m-%d}.json"))
    a = ap.parse_args()
    report: dict[str, Any] = {"when": datetime.now(UTC).isoformat(timespec="seconds"),
                              "probes": len(PROBES["probes"]), "facts": len(WORLD["facts"]),
                              "tokens": "chars/4 approximation"}
    with tempfile.TemporaryDirectory(prefix="vixi-scoped-eval-") as tmp:
        base = Path(tmp)
        report["offline"] = offline(base / "offline")
        report["scale_latency"] = scale(base)
        if a.bench:
            report["bench"] = bench(base)
    if a.llm:
        from vixi.evals.scoped_memory import model_pass
        from vixi.evals.scoped_memory.model import Model

        model = Model(max_usd=a.max_usd, price_in=a.price_in, price_out=a.price_out, fake=a.fake)
        report["llm"] = model_pass.run(model, Condition, PROBES, parts=a.parts.split(","), lme=Path(a.lme),
                                       locomo_path=Path(a.locomo), lme_per_type=a.lme_per_type,
                                       lme_sessions=a.lme_sessions, locomo_questions=a.locomo_questions)
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=1, ensure_ascii=False), encoding="utf-8")
    summary = {k: {m: v for m, v in r.items() if m not in ("failures", "by_category", "sessions")}
               for k, r in report["offline"].items()}
    print(json.dumps({"offline": summary, "sessions": {k: r["sessions"] for k, r in report["offline"].items()},
                      "scale": report["scale_latency"], "bench": {k: {m: v for m, v in r.items() if m != "examples"}
                                                                 for k, r in report.get("bench", {}).items()},
                      "llm": _llm_summary(report.get("llm"))}, indent=1))
    print(f"wrote {out}")
    return 0


def _llm_summary(llm: Optional[dict[str, Any]]) -> Any:
    """Headline numbers of the model passes (the rows stay in the JSON file)."""
    if not llm:
        return None
    out: dict[str, Any] = {"spend": {k: v for k, v in llm.get("spend", {}).items() if k != "by_purpose"}}
    for part, res in llm.items():
        if part == "spend" or not isinstance(res, dict):
            continue
        out[part] = {k: ({m: x for m, x in v.items() if m != "rows"} if isinstance(v, dict) else v)
                     for k, v in res.items() if k not in ("rows", "ingest", "memory_md", "scoped_store")}
    return out


if __name__ == "__main__":
    raise SystemExit(main())
