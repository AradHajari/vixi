# Three-year memory benchmark

Three simulated years of one developer's coding sessions, run through the real `MemoryStore`: SQLite,
FTS5, graph ranking and nightly consolidation. The ten seeds are fixed, so the numbers can be
reproduced. Results are in [`results/`](results). The [paper](../docs/PAPER.md) discusses them in full.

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
| `full`        | 0.663 ± 0.020 | 0.347 ± 0.014 | 0.822 ± 0.014 | 0.097 ± 0.018   | 1.00 ± 0.00   | 276 ± 8    | 1,158 ± 13 | 6,095 ± 56     | 6,027 ± 68   |
| `add-only`    | 0.701 ± 0.031 | 0.468 ± 0.015 | 0.813 ± 0.031 | 0.218 ± 0.018   | 0.91 ± 0.06   | 2,328 ± 33 | 2,328 ± 33 | 2,328 ± 33     | 3,192 ± 36   |
| `decay-only`  | 0.603 ± 0.025 | 0.300 ± 0.017 | 0.748 ± 0.021 | 0.242 ± 0.027   | 0.90 ± 0.05   | 399 ± 11   | 1,666 ± 16 | 78,904 ± 1,613 | 26,088 ± 436 |
| `-ppr`        | 0.655 ± 0.017 | 0.344 ± 0.014 | 0.820 ± 0.019 | 0.100 ± 0.018   | 1.00 ± 0.00   | 275 ± 9    | 1,159 ± 14 | 6,095 ± 55     | 6,073 ± 69   |
| `-negative`   | 0.658 ± 0.020 | 0.344 ± 0.014 | 0.812 ± 0.014 | 0.114 ± 0.019   | 1.00 ± 0.00   | 276 ± 8    | 1,159 ± 14 | 5,930 ± 58     | 5,995 ± 66   |
| `-truthDecay` | 0.663 ± 0.022 | 0.348 ± 0.012 | 0.826 ± 0.013 | 0.110 ± 0.021   | 1.00 ± 0.00   | 277 ± 8    | 1,156 ± 14 | 6,091 ± 56     | 5,978 ± 83   |
| `-scope`      | 0.632 ± 0.022 | 0.292 ± 0.009 | 0.774 ± 0.016 | 0.312 ± 0.020   | 1.00 ± 0.00   | 463 ± 17   | 1,231 ± 24 | 6,429 ± 68     | 6,838 ± 96   |
| `-admission`  | 0.658 ± 0.015 | 0.323 ± 0.013 | 0.796 ± 0.010 | 0.165 ± 0.018   | 1.00 ± 0.00   | 361 ± 9    | 1,674 ± 16 | 7,145 ± 65     | 7,694 ± 97   |

Measured at commit `fe8ceeb8849f30d8dd7a4ff587a3ec9f1279e8ce`, with `deterministicHash`
`a95d4c5739134494cfeb0bf0430978f7f31fd8517840df55ecba3d60ca69f6c2`.

![Active memories](results/active-memory-3yr.svg)
![Ablations](results/quality-ablation-yr3.svg)
![Truth decay](results/truth-clock-trajectory.svg)
![Latency](results/latency-and-oplog.svg)

## What it shows

All variants of a seed see the same workload, so the differences below are paired by seed: `full` minus
the variant. Bold intervals exclude zero, without correction for multiple comparisons.

| `full` minus  | MRR                | P@5                | R@5                | Stale intrusion    | Identity kept      |
| ------------- | ------------------ | ------------------ | ------------------ | ------------------ | ------------------ |
| `add-only`    | −0.038 ± 0.039     | **−0.121 ± 0.014** | +0.009 ± 0.028     | **−0.121 ± 0.017** | **+0.090 ± 0.063** |
| `decay-only`  | **+0.060 ± 0.030** | **+0.047 ± 0.012** | **+0.074 ± 0.024** | **−0.144 ± 0.026** | **+0.100 ± 0.048** |
| `-ppr`        | +0.008 ± 0.010     | +0.003 ± 0.005     | +0.002 ± 0.015     | −0.002 ± 0.007     | 0.000 ± 0.000      |
| `-negative`   | **+0.006 ± 0.002** | **+0.004 ± 0.003** | **+0.010 ± 0.005** | **−0.017 ± 0.006** | 0.000 ± 0.000      |
| `-truthDecay` | 0.000 ± 0.010      | 0.000 ± 0.007      | −0.004 ± 0.011     | **−0.013 ± 0.012** | 0.000 ± 0.000      |
| `-scope`      | **+0.031 ± 0.018** | **+0.055 ± 0.011** | **+0.048 ± 0.017** | **−0.214 ± 0.025** | 0.000 ± 0.000      |
| `-admission`  | +0.006 ± 0.011     | **+0.024 ± 0.004** | **+0.026 ± 0.012** | **−0.067 ± 0.016** | 0.000 ± 0.000      |

- **Against add-only, V2 is cleaner but ranks worse.** It cuts stale answers by more than half (0.097
  against 0.218) with 12% of the active memories, and never loses an identity fact. Keeping everything
  still wins on precision@5, by 0.121, and has the higher MRR, by 0.038, though that interval just
  includes zero. Recall@5 is not distinguishable. The widest gap is in repos picked up again after a
  long break, where V2 has let details fade: MRR 0.537 against 0.803.
- **That advantage comes from expired notes.** They make up 0.022 of V2's results against 0.167. On
  facts that became untrue, add-only has the lower means.
- **Against V1's rules, V2 is better on every measure in the table above.** Not on every slice: V1's
  rules have the higher mean MRR in repos picked up again, 0.567.
- **Repo scopes and the admission gate do most of the work.** Without them stale intrusion rises by
  0.214 and 0.067. For scopes, that is almost entirely facts from other repos.
- **Negative feedback helps a little:** 0.017 less stale intrusion.
- **Graph ranking has no measurable effect here:** +0.008 ± 0.010 MRR. Probably because most queries
  share words with their answers, which leaves the graph little to find.
- **Truth decay barely changes answers.** Stale intrusion changes by −0.013 ± 0.012, and the ranking
  measures do not move. What it does is mark outdated facts: they end at weight 0.08 instead of 0.35.
  Archiving and Checkup did not benefit in this workload: with or without it, 24% of those facts were
  still active, and all 12 Checkup cards pointed at something untrue.
- **The 500-memory bound never had to act on V2.** No run went above 341 active memories. Without scopes
  the bound did act, and evicted 132.7 memories per run.

## What the benchmark fixed

Four engine defects were fixed in `7b65cb5473c` after an earlier full run (`9464b9a2a4d`): a per-entity
cap that applied to whole repos, a novelty gate that took changed values for repeats, a ticket filter
that matched ordinary prose, and corrections that kept the old entity links.

| `full`, day 1,095 | Before the fixes | After the fixes |
| ----------------- | ---------------- | --------------- |
| MRR               | 0.644 ± 0.020    | 0.663 ± 0.020   |
| P@5               | 0.343 ± 0.014    | 0.347 ± 0.014   |
| R@5               | 0.789 ± 0.010    | 0.822 ± 0.014   |
| Stale intrusion   | 0.104 ± 0.025    | 0.097 ± 0.018   |
| Active memories   | 243 ± 8          | 276 ± 8         |
| Stored memories   | 1,164 ± 14       | 1,158 ± 13      |
| Operations        | 6,122 ± 58       | 6,095 ± 56      |

Changed values taken for repeats fell from 9.8 to 1.6 per run. The ticket filter did not matter in this
workload: wrongly rejected facts stayed at 1.5 per run.

## Latency

One seed, wall clock, on disk, no embeddings. Times are in milliseconds.

| Engine | Year | Recall p50 | p95  | p99  | Write p50 | p95  | p99  | Ops    | Ops per recall | DB KB  | Refold |
| ------ | ---- | ---------- | ---- | ---- | --------- | ---- | ---- | ------ | -------------- | ------ | ------ |
| V1     | 1    | 36.3       | 50.2 | 60.3 | 1.53      | 2.39 | 5.67 | 18,515 | 15.45          | 6,928  | 893    |
| V1     | 2    | 47.7       | 75.9 | 96.7 | 1.87      | 4.81 | 8.24 | 38,803 | 16.26          | 13,616 | 1,956  |
| V1     | 3    | 50.7       | 76.4 | 82.8 | 2.22      | 3.67 | 6.68 | 57,911 | 16.40          | 19,716 | 3,000  |
| V2     | 1    | 8.1        | 10.4 | 11.1 | 0.93      | 1.90 | 3.81 | 2,015  | 0.94           | 2,328  | 452    |
| V2     | 2    | 9.5        | 13.0 | 13.6 | 1.08      | 2.07 | 4.60 | 4,131  | 0.96           | 4,068  | 985    |
| V2     | 3    | 12.3       | 16.2 | 18.4 | 1.19      | 2.28 | 4.83 | 6,067  | 0.97           | 5,580  | 1,570  |

V1 is its original source, taken from git, and not the `decay-only` policy. These timings were taken at
`08e0ad6bcc8`, before the four fixes, and have not been repeated since.

In a separate test with 45 dead or out-of-scope memories that match a query better than 5 live ones,
V1's query finds 0 of the live ones and V2 finds 5.

## How it works

`world.ts` generates each seed's three years before any policy runs: eight repos, about 3,600 turns,
facts that change, facts that quietly go out of date, and 40% noise in what agents try to save. Every
checkpoint asks up to 112 queries in four groups: preferences, repo facts, identity, and repos just
picked up again.

A result is stale when it states something no longer true, a note past its use, or a fact of another
repo. Stale intrusion is the stale share of the top five.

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
- The engine fixes above were checked on the same ten seeds, so the seeds are not held out.
- No embeddings: recall is keywords and graph only.
- Nobody answers Checkup in the simulation. A user who did would remove more stale facts.
- Some identity facts are saved with an explicit slot, which the MCP `remember` tool does not offer.
- Latency is one seed on one machine.
- `deterministicHash` leaves out file sizes, which depend on the SQLite build.
