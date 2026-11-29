#!/usr/bin/env python3
"""Skill-finder quality and speed on the eval sets (skill-find-eval*.tsv): top-1 / top-3 accuracy, per kind and
language, latency, and the size of what skill_find returns.

  python3 images/hermes-user/tests/skill_find_eval.py [--split dev|test|all] [--misses] [files...]

Rows are split deterministically: even rows (0, 2, ...) = dev (allowed for tuning), odd rows = test (held out).
Exit code 1 when top-1 < 90% or top-3 < 98% (on the chosen split)."""
from __future__ import annotations

import argparse
import csv
import json
import statistics
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / "python/hermes_cloud/hermes_cloud/hermes_plugin"))
import skills  # noqa: E402


def rows(files: list[Path]) -> list[dict[str, str]]:
    out = []
    for f in files:
        with f.open(encoding="utf-8") as fh:
            out += list(csv.DictReader(fh, delimiter="\t"))
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="*", type=Path)
    ap.add_argument("--split", default="all", choices=["dev", "test", "all"])
    ap.add_argument("--misses", action="store_true")
    ap.add_argument("--json", type=Path)
    a = ap.parse_args()
    files = a.files or sorted(HERE.glob("skill-find-eval*.tsv"))
    data = rows(files)
    if a.split != "all":
        data = [r for i, r in enumerate(data) if (i % 2 == 0) == (a.split == "dev")]
    t0 = time.perf_counter()
    tree = skills.Tree(skills.shipped_root())
    build_ms = (time.perf_counter() - t0) * 1000
    tree.search("warm up")
    top1 = top3 = 0
    lat, sizes = [], []
    by: dict[str, list[int]] = {}
    misses = []
    for r in data:
        ok = {r["expected"]} | {x.strip() for x in (r.get("also_ok") or "").split(",") if x.strip()}
        res, ms = skills.timed_search(tree, r["query"], 3)
        lat.append(ms)
        names = [n["name"] for _, n in res]
        h1 = bool(names) and names[0] in ok
        h3 = any(n in ok for n in names[:3])
        top1 += h1
        top3 += h3
        for key in (f"kind={r['kind']}", f"lang={r['lang']}"):
            by.setdefault(key, [0, 0, 0])
            by[key][0] += 1
            by[key][1] += h1
            by[key][2] += h3
        sizes.append(len(json.dumps(skills.find(r["query"], tree=tree), ensure_ascii=False)))
        if not h1:
            misses.append((r["query"], r["expected"], names))
    n = len(data)
    lat.sort()
    report = {
        "split": a.split, "queries": n, "leaves": len(tree.leaves), "build_ms": round(build_ms, 1),
        "top1": round(100 * top1 / n, 1), "top3": round(100 * top3 / n, 1),
        "latency_ms": {"p50": round(statistics.median(lat), 3), "p95": round(lat[int(0.95 * (n - 1))], 3), "max": round(lat[-1], 3)},
        "result_chars": {"median": int(statistics.median(sizes)), "max": max(sizes)},
        "by": {k: f"{v[1]}/{v[0]} top1, {v[2]}/{v[0]} top3" for k, v in sorted(by.items())},
    }
    print(json.dumps(report, indent=1, ensure_ascii=False))
    if a.misses:
        for q, e, got in misses:
            print(f"MISS {q!r}: expected {e}, got {got}")
    if a.json:
        a.json.write_text(json.dumps({**report, "misses": misses}, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    return 0 if report["top1"] >= 90 and report["top3"] >= 98 else 1


if __name__ == "__main__":
    raise SystemExit(main())
