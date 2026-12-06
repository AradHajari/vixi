#!/usr/bin/env python3
"""Builds data.ts and sources.json (next to this file) from the benchmark sources. Every value is copied as text, never
recomputed. The sources are private: data.ts goes to the browser and has no source paths. sources.json says where each
row is, and only data.test.ts may read it. WORDING is the only change made to the copied text.

Run from anywhere: python3 apps/website/components/docs/bench/generate.py
data.test.ts then checks each value against its source line.
"""
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[4]
PAPER = "docs/research/paper/paper.md"
STATUS = "docs/benchmarks/STATUS.md"
REGISTRY = "docs/research/final_runs.json"
FAMILIES = ["coding", "general", "safety", "longctx", "web", "research", "cu", "memory", "product"]
# References to private files inside the copied text -> what the page says instead. Results and caveats stay as they are.
WORDING = [
    ["UPSTREAM-VS-VIXI.md, paper 6.11", "internal stock comparison report and research draft"],
    ["(paper 6.11)", "(research draft)"],
    ["in one summary.json (see paper 6.1)", "in one run's summary (see the research draft)"],
    ["run.json mislabels", "the run file mislabels"],
    ["not in results/", "not in the saved run files"],
    ["(evals/context, task 2)", "(task 2)"],
]
STATUS_FAMILY = {"Coding": "coding", "General": "general", "Safety": "safety", "Memory": "memory", "Long context": "longctx",
                 "Web": "web", "Research": "research", "Computer use": "cu"}

paper = (REPO / PAPER).read_text().split("\n")
status = (REPO / STATUS).read_text().split("\n")
registry = json.loads((REPO / REGISTRY).read_text())


def cells(line: str) -> list[str]:
    return [c.strip() for c in re.split(r"(?<!\\)\|", line.strip()[1:-1])]


def table(lines: list[str], start: int) -> list[tuple[int, list[str]]]:
    """Rows of the first Markdown table at or after index `start`, as (1-based line number, cells), header left out."""
    i = next(n for n in range(start, len(lines)) if lines[n].startswith("|"))
    rows = []
    while i < len(lines) and lines[i].startswith("|"):
        rows.append((i + 1, cells(lines[i])))
        i += 1
    return rows[2:]


def marked(name: str) -> list[tuple[int, list[str]]]:
    return table(paper, paper.index(f"<!-- BEGIN:table:{name} -->"))


def src(line: int, key: str, file: str = PAPER) -> dict:
    return {"file": file, "line": line, "key": key}


def who(arm: str) -> str:
    return "vixi" if re.match(r"Vixi\b|Fast only", arm) else "stock" if arm.startswith("stock upstream") else "baseline"


runs, pairs, safety = [], [], []
for fam in FAMILIES:
    if fam == "safety":
        continue
    reg = [r for r in registry["runs"] if r["group"] == fam]
    rows = marked(f"results-{fam}")
    assert len(rows) == len(reg), (fam, len(rows), len(reg))
    for (line, c), r in zip(rows, reg):
        bench, arm, split, n, score, cost, wall, flags, run, note = c
        assert r["run"].endswith(run) and r["arm"] == arm and r["benchmark"] == bench, (c, r)
        runs.append({"family": fam, "benchmark": bench, "arm": arm, "who": who(arm), "split": split, "n": n, "score": score,
                     "cost": cost, "wall": wall, "flags": flags, "note": "" if note == "-" else note, "src": src(line, r["run"])})
    if fam != "product":
        rows = marked(f"pairs-{fam}")
        assert len(rows) == len([p for p in registry["pairs"] if p["group"] == fam]), fam
        for line, (bench, ab, delta, reading, source) in rows:
            pairs.append({"family": fam, "benchmark": bench, "compared": ab, "delta": delta, "reading": reading, "src": src(line, source)})

for line, (bench, arm, split, n, metric, value, note, source) in marked("manual-safety"):
    safety.append({"benchmark": bench, "arm": arm, "split": split, "n": n, "metric": metric, "value": value, "note": note,
                   "src": src(line, source)})

headlines = []
for line, c in table(status, next(i for i, l in enumerate(status) if l.startswith("| Family | Headline"))):
    if c[0] in STATUS_FAMILY:
        headlines.append({"family": STATUS_FAMILY[c[0]], "headline": c[1], "comparison": c[2], "level": c[3], "src": src(line, c[0], STATUS)})

start = next(i for i, l in enumerate(paper) if l.startswith("| Benchmark (dev) | n per arm | Stock upstream"))
stock = [{"benchmark": c[0], "n": c[1], "stock": c[2], "vixi": c[3], "delta": c[4], "cost": c[5], "src": src(line, "6.11")}
         for line, c in table(paper, start)]

start = next(i for i, l in enumerate(paper) if l.startswith("| Benchmark | Variant | What is changed"))
ablations = [{"benchmark": c[0], "variant": c[1], "changed": c[2], "base": c[3], "result": c[4], "delta": c[5], "kept": c[6],
              "src": src(line, "section 8")} for line, c in table(paper, start)]

# Numbers the page's own text uses: the exact words, and the source line that has them.
def fact(file: str, lines: list[str], text: str, near: str = "") -> dict:
    line = next(i for i, l in enumerate(lines) if text in l and near in l) + 1
    return {"text": text, "src": src(line, near or text, file)}


facts = {
    "usable": fact(STATUS, status, "35 public benchmarks have at least one usable scored run"),
    "none": fact(STATUS, status, "8 have none"),
    "sectionSize": fact(STATUS, status, "1,019", "Correction to the stock-upstream row"),
    "sectionCap": fact(STATUS, status, "1,000", "Correction to the stock-upstream row"),
    "paperDate": fact(PAPER, paper, "2026-11-21", "**Status:** WORKING DRAFT v2"),
    "firstDay": fact(STATUS, status, "2026-11-19", "| $12.92 |"),
    "lastDay": fact(STATUS, status, "2026-11-21", "# Benchmark program status: FINAL SUMMARY"),
}

# The fixed image against the image without the Auto section, from the correction in STATUS.md.
n, text = next((i + 1, l) for i, l in enumerate(status) if "Correction to the stock-upstream row" in l)
fixed = [{"benchmark": b, "before": x, "after": y, "detail": d, "src": src(n, "Correction to the stock-upstream row", STATUS)}
         for b, x, y, d in re.findall(r"(AutomationBench|tau2|BFCL) ([\d.]+) -> ([\d.]+) \(([^)]*)\)", text)]
assert len(fixed) == 3

# Memory against full context, from the STATUS.md family row.
h = next(x for x in headlines if x["family"] == "memory")
names = re.findall(r"(LongMemEval-S|LoCoMo|MemoryAgentBench) ([\d.]+)", h["headline"])
full, delta, cost = (re.search(p, h["comparison"])[1].split(" / ") for p in
                     (r"full-context call ([\d./ ]+):", r"by ([-\d./ ]+);", r"cost ([\dx./ ]+);"))
memory = [{"benchmark": b, "vixi": v, "full": f.strip(), "delta": d.strip(), "cost": c.strip(), "src": h["src"]}
          for (b, v), f, d, c in zip(names, full, delta, cost, strict=True)]
assert len(memory) == 3

assert (len(runs), len(pairs), len(safety)) == (len(registry["runs"]), len(registry["pairs"]), len(registry["manual"]))

TYPES = """// Generated by generate.py from the benchmark sources. Do not edit by hand: run the script again.
// Values are the source's own text (scores are percentages with a 95% confidence interval), except that references to
// private files are reworded (WORDING in generate.py). This file goes to the browser: no source paths here.

export type Family = "coding" | "general" | "safety" | "longctx" | "web" | "research" | "cu" | "memory" | "product";
export type Run = {
  family: Family; benchmark: string; arm: string;
  /** vixi = a Vixi configuration, stock = unpatched upstream Hermes Agent, baseline = any other same-model comparison */
  who: "vixi" | "stock" | "baseline";
  /** dev = used for tuning; test and testsub = held out */
  split: "dev" | "test" | "testsub";
  n: string; score: string; cost: string; wall: string; flags: string; note: string;
};
export type Pair = { family: Family; benchmark: string; compared: string; delta: string; reading: string };
export type SafetyRow = { benchmark: string; arm: string; split: string; n: string; metric: string; value: string; note: string };
export type Headline = { family: Family; headline: string; comparison: string; level: string };
export type StockRow = { benchmark: string; n: string; stock: string; vixi: string; delta: string; cost: string };
export type Ablation = { benchmark: string; variant: string; changed: string; base: string; result: string; delta: string; kept: string };
export type Fixed = { benchmark: string; before: string; after: string; detail: string };
export type MemoryRow = { benchmark: string; vixi: string; full: string; delta: string; cost: string };
export type Fact = { text: string };
"""


sources: dict[str, list[dict]] = {}


def public(name: str, rows: list[dict]) -> list[dict]:
    """The rows without their sources. Those, and the original of any reworded text, go to sources.json, in the same order."""
    out, kept = [], []
    for r in rows:
        row = {k: v for k, v in r.items() if k != "src"}
        raw = {}
        for k, v in row.items():
            new = v
            for a, b in WORDING:
                new = new.replace(a, b)
            if new != v:
                raw[k], row[k] = v, new
        kept.append({**r["src"], **({"raw": raw} if raw else {})})
        out.append(row)
    sources[name] = kept
    return out


def block(name: str, typ: str, rows: list[dict]) -> str:
    rows = public(name, rows)
    return f"\nexport const {name}: {typ}[] = [\n" + "".join(f"  {json.dumps(r, ensure_ascii=False)},\n" for r in rows) + "];\n"


out = TYPES + block("RUNS", "Run", runs) + block("PAIRS", "Pair", pairs) + block("SAFETY", "SafetyRow", safety) \
    + block("HEADLINES", "Headline", headlines) + block("STOCK", "StockRow", stock) + block("ABLATIONS", "Ablation", ablations) \
    + block("FIXED", "Fixed", fixed) + block("MEMORY", "MemoryRow", memory) \
    + "\nexport const FACTS = " + json.dumps(dict(zip(facts, public("FACTS", list(facts.values())))), ensure_ascii=False, indent=2) + " satisfies Record<string, Fact>;\n"
(HERE / "data.ts").write_text(out)
(HERE / "sources.json").write_text(json.dumps({"wording": WORDING, "rows": sources}, ensure_ascii=False, indent=1) + "\n")
print({"runs": len(runs), "pairs": len(pairs), "safety": len(safety), "headlines": len(headlines), "stock": len(stock), "ablations": len(ablations)})
