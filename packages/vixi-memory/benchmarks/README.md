# Three-year memory benchmark

Three simulated years of one developer's coding sessions, run through the real `MemoryStore`:
SQLite, FTS5, graph ranking and nightly consolidation. The ten seeds are fixed, so the numbers can
be reproduced. Results are in [`results/`](results).

```sh
node benchmarks/longitudinal-3yr.ts --quick   # 120 days, one seed; prints only
node benchmarks/longitudinal-3yr.ts           # everything; about half an hour on an M3
node benchmarks/charts.ts                     # redraw the charts from the JSON
node benchmarks/generate-demo-db.ts --out <dir>
```

## Day 1,095, ten seeds

Mean ± 95% confidence interval.

| Policy        | MRR           | P@5           | R@5           | Stale intrusion | Identity kept | Active     | Stored     | Ops            | DB KB        |
| ------------- | ------------- | ------------- | ------------- | --------------- | ------------- | ---------- | ---------- | -------------- | ------------ |
| `full`        | 0.644 ± 0.020 | 0.343 ± 0.014 | 0.789 ± 0.010 | 0.104 ± 0.025   | 1.00 ± 0.00   | 243 ± 8    | 1,164 ± 14 | 6,122 ± 58     | 5,706 ± 57   |
| `add-only`    | 0.701 ± 0.031 | 0.468 ± 0.015 | 0.813 ± 0.031 | 0.218 ± 0.018   | 0.91 ± 0.06   | 2,328 ± 33 | 2,328 ± 33 | 2,328 ± 33     | 3,192 ± 36   |
| `decay-only`  | 0.592 ± 0.026 | 0.303 ± 0.016 | 0.743 ± 0.025 | 0.220 ± 0.022   | 0.90 ± 0.05   | 331 ± 10   | 1,641 ± 19 | 68,918 ± 1,481 | 23,188 ± 412 |
| `-ppr`        | 0.636 ± 0.018 | 0.339 ± 0.014 | 0.786 ± 0.010 | 0.109 ± 0.025   | 1.00 ± 0.00   | 243 ± 9    | 1,164 ± 15 | 6,120 ± 55     | 5,764 ± 72   |
| `-negative`   | 0.637 ± 0.021 | 0.340 ± 0.014 | 0.781 ± 0.013 | 0.119 ± 0.025   | 1.00 ± 0.00   | 243 ± 8    | 1,164 ± 14 | 5,961 ± 61     | 5,671 ± 60   |
| `-truthDecay` | 0.649 ± 0.025 | 0.345 ± 0.013 | 0.803 ± 0.016 | 0.112 ± 0.023   | 1.00 ± 0.00   | 245 ± 8    | 1,161 ± 15 | 6,116 ± 56     | 5,661 ± 78   |
| `-scope`      | 0.630 ± 0.025 | 0.290 ± 0.008 | 0.773 ± 0.019 | 0.311 ± 0.019   | 1.00 ± 0.00   | 461 ± 14   | 1,212 ± 23 | 6,407 ± 63     | 6,788 ± 100  |
| `-admission`  | 0.634 ± 0.019 | 0.317 ± 0.013 | 0.761 ± 0.016 | 0.163 ± 0.018   | 1.00 ± 0.00   | 296 ± 8    | 1,645 ± 17 | 7,168 ± 60     | 7,120 ± 68   |

![Active memories](results/active-memory-3yr.svg)
![Ablations](results/quality-ablation-yr3.svg)
![Truth decay](results/truth-clock-trajectory.svg)
![Latency](results/latency-and-oplog.svg)

## What it shows

All variants of a seed see the same workload, so the differences below are paired by seed.

- **Against add-only, V2 is cleaner but ranks worse.** It halves stale answers with a tenth of the
  active memories, and never loses an identity fact. Keeping everything still wins on MRR (by 0.057)
  and precision@5 (by 0.125). The widest gap is in repos picked up again after a long break, where V2
  has let details fade: MRR 0.48 against 0.80.
- **Against V1's rules, V2 is better on every measure here.**
- **Repo scopes and the admission gate do most of the work.** Without them stale intrusion rises by
  0.207 and 0.059. For scopes, that is almost entirely facts from other repos.
- **Negative feedback helps a little:** 0.015 less stale intrusion.
- **Graph ranking is worth almost nothing here:** 0.008 MRR, and no measurable change in stale
  intrusion or recall. Probably because most queries share words with their answers, which leaves the
  graph little to find.
- **Truth decay barely changes answers.** Stale intrusion drops by 0.008 ± 0.008 and recall@5 drops by
  0.015 ± 0.009. What it does is mark outdated facts: they end at weight 0.09 instead of 0.35.
  Archiving and Checkup did not benefit in this workload: with or without it, 23% of those facts were
  still active, and all 12 Checkup cards pointed at something untrue.
- **The 500-memory bound never had to act.** V2 stayed under it by forgetting alone.

## How it works

`world.ts` generates each seed's three years before any policy runs: eight repos, about 3,600 turns,
facts that change, facts that quietly go out of date, and 40% noise in what agents try to save. Every
checkpoint asks at least 80 queries in four groups: preferences, repo facts, identity, and repos
just picked up again.

A result is stale when it states something no longer true, a note past its use, or a fact of
another repo. Stale intrusion is the stale share of the top five.

| Variant       | How it differs, without changing the engine                                                    |
| ------------- | ---------------------------------------------------------------------------------------------- |
| `add-only`    | Every statement is kept; recall is keyword relevance and recency                               |
| `decay-only`  | V1's rules on today's store: each use strengthens, one clock, no gate, compression or feedback |
| `-ppr`        | Neighbour queries return nothing, so ranking falls back to relevance                           |
| `-negative`   | Dismissals and overrides are withheld                                                          |
| `-truthDecay` | A temporary trigger keeps every memory's evidence fresh                                        |
| `-scope`      | Everything is saved as personal                                                                |
| `-admission`  | Every write is marked explicit, which skips the gate                                           |

## Limits

- The workload is synthetic, and we wrote it. Compare variants with each other, not with other
  benchmarks.
- No embeddings: recall is keywords and graph only.
- Nobody answers Checkup in the simulation. A user who did would remove more stale facts.
- Some identity facts are saved with an explicit slot, which the MCP `remember` tool does not offer.
- Latency is one seed on one machine. V1 is its original source, taken from git.
- `deterministicHash` leaves out file sizes, which depend on the SQLite build.
