# Used Is Not True: Bounded Personal Memory for Coding Agents Over Multi-Year Horizons

_GrowthRing 0.2.0. System, benchmark and data are in this repository._

## Abstract

Coding agents forget their user between sessions, so developers give them a persistent memory. Such a
memory is easy to build for a month and hard to keep for three years: it fills with expired notes, keeps
serving facts that stopped being true, and slows down as its log grows. A common remedy, borrowed from
spaced repetition, strengthens whatever is recalled. That conflates two properties. A memory that is
recalled often is easy to reach. It is not thereby true.

We describe GrowthRing, a local memory shared by all of a developer's coding agents. It keeps
_accessibility_ (R, renewed by use) apart from _epistemic validity_ (V, renewed only by evidence), and
combines this with repository scopes, an admission gate, generational compression and an event log that
records at most one operation per recall. We evaluate it on a synthetic workload of 1,095 days, about
3,600 agent turns and eight repositories, with ten seeds, eight policies and paired confidence
intervals.

On day 1,095, GrowthRing searches 276 active memories where an append-only store searches 2,328. The
stale share of its top five results is 0.097 ± 0.018 against 0.218 ± 0.018, and it still finds every
identity fact. It does **not** rank better than the append-only store: precision@5 is lower by 0.121,
and MRR is 0.663 against 0.701. Against a single-clock policy it is better on all five quality measures.
The ablations credit most of the reduction in stale results to scopes and admission. The truth clock,
the idea in our title, lowers the weight of outdated facts sharply but changes the answers only
slightly. We also report four engine defects found in the course of this evaluation.

## 1. Introduction

A coding agent that remembers its user is more useful than one that does not. It knows the package
manager, the review habits, and why the queue was replaced last spring. The usual implementation is a
table of statements, a full-text or vector index, and a tool the agent calls to search it.

This works at first. The failures arrive later, and they are failures of accumulation:

- **Context rot.** Agents save what they are doing as readily as what they have learned. Notes about a
  ticket or a branch are useful for a week and then compete with real facts for every result slot.
- **Zombie facts.** Some facts stop being true without anyone saying so. If each recall strengthens a
  memory, an outdated fact that agents keep looking up becomes one of the strongest in the store.
- **Search starvation.** Archived and out-of-scope rows stay in the full-text index. If a query takes
  its best _k_ rows first and filters them afterwards, dead rows can use up all _k_.
- **Write amplification.** Reading becomes writing when each recall reinforces every result and every
  pair of results. The log then grows with use, not with knowledge.
- **Cross-repository leakage.** "The API listens on port 4000" is right in one repository and wrong in
  the next. Without scopes the agent cannot tell which one it was told about.

None of these shows up in a demonstration, or in a benchmark over a single conversation. We therefore
built the benchmark together with the system.

Our contributions are:

1. A memory model with two clocks, one renewed by use and one renewed only by evidence, and explicit
   rules for which events may move which clock (§3.2).
2. A local, event-sourced design that bounds growth through admission, novelty merging, hibernation,
   compression and a cap on the working set (§3.1, §3.3, §3.4).
3. A reproducible three-year benchmark with paired seeds, one-factor ablations and a stale-intrusion
   metric broken down by cause (§4).
4. An account of where the design loses, which includes ranking quality against a store that never
   forgets (§5), and of four engine defects found during the evaluation (§5.5).

## 2. Threat Model and Failure Modes

### 2.1 What we defend against

The primary threat is time. We assume an honest user, agents that are well-meaning but save too much,
and a world that changes without notifying the store. The store must stay useful after years without
maintenance.

There is also a security boundary. Memory is injected into prompts, so recalled text is framed as data
and never as instructions. Statements that look like credentials are refused before they are written.
Sync storage is untrusted and only receives ciphertext. A hostile process running as the same user is
out of scope: it can read the database file directly.

### 2.2 Five ways the first version failed

GrowthRing's first engine, which we call V1, had one clock and reinforced on every recall. Its failure
modes motivated the current design.

**Dead rows starve search.** V1 took the best 40 full-text matches and then dropped those that were
inactive or out of scope. We built a store with 45 dead or out-of-scope memories that match a query
better than its 5 live ones. V1's query found 0 of the 5 live memories. Filtering inside the query,
before the limit, finds all 5.

**Recall inflates the log.** V1 wrote one reinforcement per result and one link operation per pair of
results. Under V1's rules (`decay-only`, §4.3) the log reaches 78,904 operations and 26,088 KB on day
1,095. Under the current rules it reaches 6,095 operations and 6,027 KB. V1's original source shows the
same pattern on one seed: 16.4 operations per recall, against 0.97 now.

**Index maintenance scales badly.** An FTS5 table cannot look up a row by an unindexed column, so V1
scanned the table to replace one entry. Replaying a log of _N_ operations is therefore O(_N_²) in the
worst case. We removed the scan, but note that our measurements do not show the quadratic term
dominating at this size: V1's rebuild time went from 893 ms at 18,515 operations to 3,000 ms at 57,911,
close to linear.

**One clock locks in zombies.** Under V1's rules, facts that have silently become untrue keep a mean
weight of 0.731 on day 1,095. Facts that correctly answer a query have 0.814. The store can hardly tell
them apart, because agents look up both.

**Similar is not the same.** Two shortcuts fail together on realistic text. Limiting results per entity,
to keep them diverse, fails when the "entity" is the repository that nearly every memory mentions: the
cap then limits the whole repository to two results. Merging statements with similar trigrams fails when
they differ only in the part that matters: "the export worker times out after 30 seconds" and the same
sentence with 90 are nearly the same string. These two errors survived into the current engine and were
fixed during this evaluation (§5.5).

## 3. System Design

GrowthRing is a library, a command-line tool and an MCP server around one SQLite file. Every agent on
the machine opens the same file. [ARCHITECTURE.md](ARCHITECTURE.md) documents the implementation. This
section covers the decisions that matter for the results.

### 3.1 Event-sourced storage

Every change is an immutable operation stamped with a hybrid logical clock (HLC) [11] and a device id.
The queryable tables are a deterministic fold of the log in HLC order, so two devices that hold the same
operations hold the same memory. An operation that arrives late, with a timestamp older than one already
applied, triggers a refold.

Three choices keep the log and its replay small:

- **One `use` operation per recall.** It lists the memories used, and the fold derives reinforcement and
  associations from it. It takes effect at most once per memory per UTC day, and a repeated recall that
  would change nothing appends nothing.
- **An explicit row map.** `fts_map` records the rowid of each item in both full-text indexes, so
  replacing an entry is a key lookup and not a scan.
- **Local-only state stays out of the log.** Map layout, review candidates and file cursors are never
  synced or replayed.

An append-only log makes deletion harder. Erasing a memory redacts its text in the operations that
carried it, removes quotes, and appends a `forget` tombstone. Each device then rewrites its own stored
sync segments that held redacted operations. This is redaction with propagation. It is not cryptographic
erasure: backups made by the storage provider, and devices that never sync again, are out of its reach.

Sync is optional. Segments are sealed with XChaCha20-Poly1305 under a 256-bit key that stays on the
user's devices, with the object name as associated data, and stored in a folder, an HTTP blob store or
an S3 bucket.

### 3.2 Two clocks

Each memory has a stability _S_ in days, a time of last use and a time of last evidence.

**Strength** answers "how easily should this come to mind?" It follows a power-law forgetting curve of
the kind used by FSRS [8], where Δt is the time since last use:

```math
R(\Delta t, S) = \left(1 + \tfrac{19}{81}\cdot\tfrac{\Delta t}{S}\right)^{-0.5}, \qquad R(S, S) = 0.9
```

A new memory of importance _I_ starts at _S₀_ = 2.0 · (0.5 + _I_), with _I_ = 0.9 for the user's
statements and 0.7 for an agent's. A reinforcement of quality _q_ grows it by

```math
S' = S \cdot \left(1 + g\,q\,S^{-\beta}\left(e^{\gamma(1-R)} - 1\right)\right), \qquad g = 3.0,\ \beta = 0.2,\ \gamma = 1.0
```

The last factor is a spacing effect: repeating something still fresh (_R_ near 1) adds almost nothing.
_q_ is 1.0 when the user states something, 0.8 when an agent saves it and 0.6 for a passing mention.
Until the user has stated or confirmed a memory, repetition cannot raise its stability above 30 days.

**Truth** answers "how likely is this to still hold?" It halves over a period that depends on the kind
of memory, counted from the last evidence:

```math
V(\Delta t_{\text{evidence}}) = 2^{-\Delta t_{\text{evidence}} / H}
```

| Kind                        | Half-life _H_ |
| --------------------------- | ------------- |
| Preference, rule            | 730 days      |
| Fact, decision, relation    | 365 days      |
| Procedure                   | 270 days      |
| Insight, `identity.*` slots | no decay      |

The two clocks combine into one weight, with a floor _f_ of 1 for pinned memories, 0.15 for the user's
own statements and 0 otherwise:

```math
w = f + (1 - f)\cdot I \cdot R \cdot V
```

The rule that gives this paper its title is about which events may move which clock:

| Event                  | Strength                        | Truth               |
| ---------------------- | ------------------------------- | ------------------- |
| Recalled and used      | last-use time moves, once a day | **unchanged**       |
| Stated again           | stability grows                 | renewed             |
| Confirmed by the user  | stability grows, cap lifted     | renewed             |
| Dismissed as unhelpful | stability halves                | unchanged           |
| Marked wrong           | stability at most 2 days        | flagged as disputed |

Being recalled does not even grow stability, only freshness. An agent that looks up an outdated port
every week keeps it within reach, but its truth decays on schedule.

### 3.3 Admission and novelty

The cheapest memory to manage is one never stored. Writes from agents pass a gate that rejects code
trivia (stack frames, line references), task state (tickets, branches, commit hashes), statements with
fewer than three content words, and text already in the repository's own documentation. Statements tied
to a moment ("for now", "this week") go to a review inbox. The user's own statements and explicit
requests to remember bypass the gate, except for the credential check.

A write that nearly repeats an existing memory in the same scope becomes a reinforcement. Being near
requires a trigram Jaccard similarity of at least 0.8, **and** the same numbers, slot values and
negations, **and** the same named entities. §5.5 explains why all three are necessary.

Privileges expire. At most 12 memories can be pinned, a pin set by an agent lapses after 30 days, and a
pin set by the user comes up for review after 180.

### 3.4 Forgetting on a schedule

A consolidation pass runs about once a day, under a lease so that only one process does it. Its steps,
in order, merge duplicate entities, close contradicted slots, distill repeated episodes, compress,
hibernate, expire pins, archive, enforce the working-set cap and prune weak associations.

- **Hibernation.** A repository unused for 90 days goes to sleep. Its memories leave search but keep
  their strength, because waking shifts their last use by the time slept. Truth keeps aging: the world
  moved on while the repository slept.
- **Compression.** Groups of three or more similar memories, at least 60 days old, fold from generation
  0 into one generation-1 insight. The insight reuses the exact words of one member. No language model
  is required, and nothing is paraphrased into a claim nobody made.
- **Archiving.** Memories unused for 90 days with _R_ · _V_ below 0.5 are archived, not deleted.
  Identity facts are exempt.
- **Pressure valve.** If more than 500 memories are active outside sleeping repositories, the weakest
  are archived until 400 remain.

What automation cannot settle goes to the **Checkup**, a queue of at most 12 cards that asks the user to
keep, correct, forget or snooze. It is meant to take about a minute; we have not timed users doing it.
Disputed memories come first, followed by repeatedly dismissed ones and those whose truth has fallen
below 0.5 while they are still in use.

### 3.5 Retrieval

Recall fuses rankings from BM25, trigram and optional vector search, along with entities named in the
query, using reciprocal rank fusion [12]. State and scope are filtered inside each query. Personalized
PageRank over a neighborhood of at most two hops then spreads activation to related memories. The final
score is

```math
\text{score} = \left(0.6\,\hat{r} + 0.4\,\hat{p}\right)\cdot\left(0.5 + 0.5\,w\right)\cdot \text{scope}
```

where _r̂_ is normalized relevance, _p̂_ normalized activation and _w_ the weight from §3.2. Weight can
at most halve a score, and a relevance floor drops memories that neither match the query nor mention an
entity in it. Strength alone therefore cannot carry an unrelated memory into the results. Maximal
marginal relevance [13] packs the results into a token budget and skips near-duplicates.

Scopes nest: thread ⊂ repository ⊂ project ⊂ personal ⊂ global. A repository's identity comes from its
normalized git remote, so all its clones and worktrees share one scope. A sibling repository's memories
are never candidates.

At session start, agents receive a **primer** of pinned and strongest memories. Clients known to show
server instructions to the model get it there, in at most 2,000 characters. Others get it with their
first tool result. For a store that starts empty, a bootstrapper scans existing chat histories read-only
and a background watcher follows new ones. Both only propose candidates for review.

### 3.6 An emergent map

The interface has no predefined categories. An empty store shows an empty map. Entities appear as
memories mention them, ties form between entities that share memories, and clusters come from seeded
Louvain community detection [14], so every device computes the same ones. A replay animates the store's
growth. It is built from current rows and not from the log, so an erased memory cannot reappear.

## 4. Methodology

### 4.1 Workload

Each seed generates one developer's three years before any policy runs. All policies therefore see the
same turns, statements and questions, and differ only in what they do with them.

A run covers 1,095 days and 3,584–3,665 agent turns in eight repositories. Repositories have realistic
activity windows. Two of them are put down for months and picked up again. Each seed contains 392 facts
and 2,255–2,398 candidate writes, of which 902–959 are noise: transient task notes, code trivia,
sentences copied from documentation, and restatements. Agents make 3,246–3,365 recalls. Facts change in
two ways. **Reversals** (77–99 per seed) are stated, sometimes through the correction tool and sometimes
as a plain new statement. **Zombies** (40–51 per seed) stop being true silently, while agents keep
asking about them. Up to 40% of them are eventually restated with a new value, without saying what it
replaces.

User feedback is deliberately rare. A stale result is dismissed with probability 0.05 or marked wrong
with 0.03, and a correct one is confirmed with 0.012. Nobody answers the Checkup.

### 4.2 Metrics

At days 90, 180, 365, 730 and 1,095, each store answers up to 112 labeled queries within a 400-token
budget. They fall into four slices: preferences, repository facts, identity, and repositories recently
resumed after a long break ("re-awakened").

- **MRR**: mean reciprocal rank of the first correct result.
- **P@5**: correct results among the top five returned, divided by the number returned.
- **R@5**: distinct expected facts in the top five, divided by the smaller of five and the number
  expected.
- **Stale intrusion**: the share of returned top-five results that are _outdated_ (reversed), _drifted_
  (a zombie), an _expired note_, or from the _wrong repository_. Lower is better.
- **Identity kept**: the share of identity facts, such as name or timezone, still found in the top five.
- **Cost**: active and stored memories, log operations and database size.

Intervals are 95% confidence intervals from Student's _t_ over ten seeds. Because seeds are shared, we
compare policies by the mean and interval of the _per-seed difference_. An interval that excludes zero
is shown in bold. We did not correct for multiple comparisons, so an interval that barely excludes zero
is weak evidence. Numbers are rounded for display from the published JSON files.

### 4.3 Policies

| Policy        | Difference from the full system                                                       |
| ------------- | ------------------------------------------------------------------------------------- |
| `full`        | None                                                                                  |
| `add-only`    | Keeps every statement; ranks scoped full-text relevance fused with recency            |
| `decay-only`  | V1's rules on today's store: one clock, reinforcement on recall, no gate, no feedback |
| `-ppr`        | Graph neighbor queries return nothing, so ranking falls back to relevance             |
| `-negative`   | Dismissals and "wrong" verdicts are withheld                                          |
| `-truthDecay` | _V_ is held at 1                                                                      |
| `-scope`      | Everything is stored as personal                                                      |
| `-admission`  | Every write is marked explicit, which bypasses the gate                               |

The ablations run the real engine and withhold an input or hold a column constant. `add-only` does
respect repository scopes. It is a stronger baseline than an unscoped log would be.

### 4.4 Latency

Latency is measured separately, on one seed and one machine (Apple M3, Node 26.13.1, SQLite 3.54.1),
with on-disk databases, a write-ahead log and no embeddings. V1 here is its actual source, taken from
git at `e8ceea59f42`, not the `decay-only` policy. Each recall distribution has 560 samples. Write
distributions cover the 180 days before each checkpoint. The refold time is the time to rebuild all
tables from the log.

## 5. Results and Ablations

### 5.1 Three years later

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

_Table 1. Day 1,095, mean ± 95% confidence interval over ten seeds._

![Active memories over three years](../benchmarks/results/active-memory-3yr.svg)

The full system's active set grows quickly for half a year and slowly after that:

| Day   | Active   | Stored     | Ops        | MRR           | R@5           | Stale intrusion |
| ----- | -------- | ---------- | ---------- | ------------- | ------------- | --------------- |
| 90    | 129 ± 3  | 131 ± 4    | 424 ± 13   | 0.726 ± 0.018 | 0.880 ± 0.019 | 0.057 ± 0.016   |
| 180   | 226 ± 8  | 247 ± 8    | 879 ± 17   | 0.674 ± 0.020 | 0.847 ± 0.014 | 0.084 ± 0.014   |
| 365   | 245 ± 9  | 457 ± 8    | 1,962 ± 23 | 0.641 ± 0.021 | 0.816 ± 0.021 | 0.099 ± 0.023   |
| 730   | 266 ± 13 | 871 ± 11   | 4,152 ± 55 | 0.673 ± 0.024 | 0.852 ± 0.033 | 0.117 ± 0.018   |
| 1,095 | 276 ± 8  | 1,158 ± 13 | 6,095 ± 56 | 0.663 ± 0.020 | 0.822 ± 0.014 | 0.097 ± 0.018   |

_Table 2. The full system over time._

Growth is slow, but it has not stopped: the active count rises at every checkpoint. The largest active
set in any `full` run was 341 memories, so the 500-memory cap never acted. Boundedness here comes from
ordinary forgetting, and the cap is a guarantee we did not exercise in this configuration. It did act
without scopes, where it evicted 132.7 memories per run on average.

### 5.2 Against a store that never forgets

| `full` minus  | MRR                | P@5                | R@5                | Stale intrusion    | Identity kept      |
| ------------- | ------------------ | ------------------ | ------------------ | ------------------ | ------------------ |
| `add-only`    | −0.038 ± 0.039     | **−0.121 ± 0.014** | +0.009 ± 0.028     | **−0.121 ± 0.017** | **+0.090 ± 0.063** |
| `decay-only`  | **+0.060 ± 0.030** | **+0.047 ± 0.012** | **+0.074 ± 0.024** | **−0.144 ± 0.026** | **+0.100 ± 0.048** |
| `-ppr`        | +0.008 ± 0.010     | +0.003 ± 0.005     | +0.002 ± 0.015     | −0.002 ± 0.007     | 0.000 ± 0.000      |
| `-negative`   | **+0.006 ± 0.002** | **+0.004 ± 0.003** | **+0.010 ± 0.005** | **−0.017 ± 0.006** | 0.000 ± 0.000      |
| `-truthDecay` | 0.000 ± 0.010      | 0.000 ± 0.007      | −0.004 ± 0.011     | **−0.013 ± 0.012** | 0.000 ± 0.000      |
| `-scope`      | **+0.031 ± 0.018** | **+0.055 ± 0.011** | **+0.048 ± 0.017** | **−0.214 ± 0.025** | 0.000 ± 0.000      |
| `-admission`  | +0.006 ± 0.011     | **+0.024 ± 0.004** | **+0.026 ± 0.012** | **−0.067 ± 0.016** | 0.000 ± 0.000      |

_Table 3. Paired differences in quality on day 1,095. Bold intervals exclude zero. Lower stale intrusion
is better, so negative values in that column favor `full`._

`add-only` is the important baseline because it is what most people would build. GrowthRing is cleaner
and smaller: stale intrusion falls from 0.218 to 0.097 with 12% of the active memories. Identity facts
are never lost, while `add-only` retains 0.91 of them.

**`add-only` ranks better.** Its precision@5 is 0.468 against 0.347, a clear difference. Its MRR is
0.701 against 0.663, where the paired interval just includes zero. Recall@5 is not distinguishable. Part
of the precision gap may come from the metric: `add-only` keeps every restatement, so one fact can fill
several of the five slots and count each time, while GrowthRing merges restatements. We did not isolate
this effect.

The slices show where the ranking is lost:

| Policy        | Preferences   | Repo facts    | Identity      | Re-awakened repos |
| ------------- | ------------- | ------------- | ------------- | ----------------- |
| `full`        | 0.707 ± 0.042 | 0.541 ± 0.030 | 0.965 ± 0.010 | 0.537 ± 0.058     |
| `add-only`    | 0.802 ± 0.037 | 0.558 ± 0.065 | 0.724 ± 0.027 | 0.803 ± 0.055     |
| `decay-only`  | 0.611 ± 0.034 | 0.485 ± 0.050 | 0.863 ± 0.052 | 0.567 ± 0.050     |
| `-ppr`        | 0.709 ± 0.039 | 0.529 ± 0.030 | 0.968 ± 0.003 | 0.510 ± 0.058     |
| `-negative`   | 0.688 ± 0.045 | 0.537 ± 0.031 | 0.966 ± 0.010 | 0.542 ± 0.057     |
| `-truthDecay` | 0.706 ± 0.038 | 0.530 ± 0.035 | 0.963 ± 0.009 | 0.562 ± 0.042     |
| `-scope`      | 0.741 ± 0.046 | 0.469 ± 0.035 | 0.972 ± 0.003 | 0.444 ± 0.045     |
| `-admission`  | 0.708 ± 0.036 | 0.527 ± 0.024 | 0.966 ± 0.010 | 0.528 ± 0.042     |

_Table 4. MRR by query slice on day 1,095._

The largest gap is in re-awakened repositories: 0.537 against 0.803. When a developer returns after
months, a store that kept everything has the details, and ours has let some fade. Hibernation was meant
to prevent this, and it does not do so well enough. `add-only` also leads on preferences (0.802 against
0.707). GrowthRing leads clearly only on identity.

### 5.3 What makes results stale

| Policy        | Outdated      | Drifted       | Expired note  | Wrong repo    |
| ------------- | ------------- | ------------- | ------------- | ------------- |
| `full`        | 0.056 ± 0.015 | 0.019 ± 0.003 | 0.022 ± 0.008 | 0.000 ± 0.000 |
| `add-only`    | 0.043 ± 0.017 | 0.009 ± 0.003 | 0.167 ± 0.015 | 0.000 ± 0.000 |
| `decay-only`  | 0.093 ± 0.022 | 0.028 ± 0.003 | 0.121 ± 0.011 | 0.000 ± 0.000 |
| `-ppr`        | 0.053 ± 0.014 | 0.019 ± 0.003 | 0.027 ± 0.009 | 0.000 ± 0.000 |
| `-negative`   | 0.068 ± 0.016 | 0.022 ± 0.004 | 0.024 ± 0.009 | 0.000 ± 0.000 |
| `-truthDecay` | 0.070 ± 0.019 | 0.022 ± 0.005 | 0.018 ± 0.007 | 0.000 ± 0.000 |
| `-scope`      | 0.046 ± 0.012 | 0.004 ± 0.003 | 0.014 ± 0.006 | 0.247 ± 0.019 |
| `-admission`  | 0.051 ± 0.014 | 0.018 ± 0.003 | 0.096 ± 0.015 | 0.000 ± 0.000 |

_Table 5. Stale intrusion by cause on day 1,095. The four causes sum to the stale intrusion of Table 1._

This table corrects a tempting misreading. GrowthRing's advantage over `add-only` comes from expired
notes, 0.022 against 0.167. On facts that became untrue, whether by reversal or silently, `add-only` has
the lower means, clearly so for drifted facts. Two things may explain this. Fusing relevance with
recency favors the newer of two contradicting statements, and because the metric is a share of the
results, slots filled with expired notes cannot hold outdated facts.

![Ablations in year three](../benchmarks/results/quality-ablation-yr3.svg)

### 5.4 What each component contributes

**Repository scopes** matter most. Without them stale intrusion rises by 0.214, and nearly all of the
rise is facts from other repositories (0.247). MRR, precision and recall fall as well.

**The admission gate** is second. Without it stale intrusion rises by 0.067, precision and recall fall,
and the store ends with 516 more memories. The gate rejects 563.4 notes per run and wrongly turns away
1.5 facts. It also lets 230.6 notes through, so it is a filter and not a guarantee.

**Negative feedback** gives a small, consistent gain on all four retrieval measures, with stale
intrusion lower by 0.017, from only 116.7 dismissals and 48.4 "wrong" verdicts in three years.

**Graph ranking** has no measurable effect on any quality metric here. Most of our queries share words
with their answers, which leaves spreading activation little to find. We keep it because it can reach
memories that share no words with the query, but this benchmark is not evidence for it.

**Truth decay** changes stale intrusion by −0.013 ± 0.012, an interval that only just excludes zero, and
leaves the ranking metrics unchanged. Its effect is visible one level down. By day 1,095 the mean weight
of drifted facts that are still active is 0.084 ± 0.013, against 0.347 ± 0.073 without the truth clock
and 0.731 ± 0.026 under V1's rules. Facts that answer queries have 0.634 in the full system.

![Weight of outdated facts](../benchmarks/results/truth-clock-trajectory.svg)

So the clock does what it was designed to do. The store knows which memories to doubt. That knowledge
barely reaches the answers, for reasons visible in the design and the data. Weight can at most halve a
score. When an outdated fact is the only one on its topic, nothing competes with it. And 0.235 of
drifted facts are still active with the clock or without it (0.235). V1's cruder archiving leaves fewer
active (0.170). Even the Checkup did not benefit: with and without truth decay, all 12 of its cards
pointed to something untrue. We regard V as a correct signal that the system does not yet use well
enough.

**Against `decay-only`** the full system is better on all five quality measures, with every interval
excluding zero. It is not better on every slice: V1's rules have the higher mean MRR in re-awakened
repositories (0.567 against 0.537), with overlapping intervals.

The costs differ far more than the quality:

| `full` minus  | Active          | Stored          | Ops                 | DB KB             |
| ------------- | --------------- | --------------- | ------------------- | ----------------- |
| `add-only`    | **−2,052 ± 31** | **−1,170 ± 28** | **+3,767 ± 41**     | **+2,835 ± 45**   |
| `decay-only`  | **−123 ± 12**   | **−508 ± 11**   | **−72,810 ± 1,606** | **−20,061 ± 411** |
| `-ppr`        | +1 ± 2          | −1 ± 2          | 0 ± 4               | **−46 ± 21**      |
| `-negative`   | 0 ± 1           | −1 ± 1          | **+165 ± 13**       | **+32 ± 8**       |
| `-truthDecay` | −1 ± 1          | **+2 ± 1**      | +4 ± 8              | **+50 ± 27**      |
| `-scope`      | **−187 ± 12**   | **−73 ± 17**    | **−334 ± 24**       | **−810 ± 72**     |
| `-admission`  | **−85 ± 8**     | **−516 ± 8**    | **−1,050 ± 31**     | **−1,666 ± 44**   |

_Table 6. Paired differences in cost on day 1,095. `add-only` has a smaller log and file because it
records nothing but the statements._

### 5.5 Case study: how longitudinal benchmarking found four real engine bugs

An earlier complete run of this benchmark, still in the git history at `9464b9a2a4d`, scored lower than
the one reported above. Four defects were found in the course of that work and fixed in `7b65cb5473c`:

1. **A diversity cap applied to containers.** Recall allows two results per primary entity. It exempted
   the user, who appears in most personal memories, but not repositories and projects. Where a
   repository was the primary entity, two results was all an agent could get.
2. **A novelty gate blind to values.** Near-duplicate detection compared trigrams and slot values. When
   a changed value belonged to no known slot, the new statement was taken for a repetition and
   _reinforced the old, wrong one_. The gate now also compares numbers, negations and named entities.
3. **A task filter that matched prose.** The pattern for ticket references accepted a plural followed by
   a bare number, so an ordinary fact containing a phrase like "issues 15" was rejected as task state.
4. **Corrections that kept the old subject.** A corrected memory inherited the entity links of the one
   it replaced. Correcting "we deploy with Docker" to name another tool left the new fact attached to
   Docker.

| `full`, day 1,095 | Before the fixes | After the fixes |
| ----------------- | ---------------- | --------------- |
| MRR               | 0.644 ± 0.020    | 0.663 ± 0.020   |
| P@5               | 0.343 ± 0.014    | 0.347 ± 0.014   |
| R@5               | 0.789 ± 0.010    | 0.822 ± 0.014   |
| Stale intrusion   | 0.104 ± 0.025    | 0.097 ± 0.018   |
| Active memories   | 243 ± 8          | 276 ± 8         |
| Stored memories   | 1,164 ± 14       | 1,158 ± 13      |
| Operations        | 6,122 ± 58       | 6,095 ± 56      |

_Table 7. The full system before and after the four fixes, on the same ten workloads._

Recall@5 improved clearly. MRR and stale intrusion moved in the right direction, but their intervals
overlap. The fixes landed together, so we cannot divide the gain between them, but the run counters give
partial evidence. Changed values mistaken for repetitions fell from 9.8 to 1.6 per run, which confirms
the second fix. The larger active set is consistent with it. The number of facts the gate wrongly
rejects is 1.5 in both runs, so the third defect was real but did not affect these scores. `decay-only`
shares the store and changed too, while `add-only` does not use the affected code and is identical in
both runs.

Each defect looks reasonable in isolation. A cap of two results per entity is sensible until a store
holds enough memories about one repository for the cap to become a limit on the repository. That
condition takes time to develop, and simulating the time is what makes it visible.

### 5.6 Latency and log growth

| Engine | Year | Recall p50 | p95  | p99  | Write p50 | p95  | p99  | Ops    | Ops per recall | DB KB  | Refold |
| ------ | ---- | ---------- | ---- | ---- | --------- | ---- | ---- | ------ | -------------- | ------ | ------ |
| V1     | 1    | 36.3       | 50.2 | 60.3 | 1.53      | 2.39 | 5.67 | 18,515 | 15.45          | 6,928  | 893    |
| V1     | 2    | 47.7       | 75.9 | 96.7 | 1.87      | 4.81 | 8.24 | 38,803 | 16.26          | 13,616 | 1,956  |
| V1     | 3    | 50.7       | 76.4 | 82.8 | 2.22      | 3.67 | 6.68 | 57,911 | 16.40          | 19,716 | 3,000  |
| V2     | 1    | 8.1        | 10.4 | 11.1 | 0.93      | 1.90 | 3.81 | 2,015  | 0.94           | 2,328  | 452    |
| V2     | 2    | 9.5        | 13.0 | 13.6 | 1.08      | 2.07 | 4.60 | 4,131  | 0.96           | 4,068  | 985    |
| V2     | 3    | 12.3       | 16.2 | 18.4 | 1.19      | 2.28 | 4.83 | 6,067  | 0.97           | 5,580  | 1,570  |

_Table 8. Latency in milliseconds, one seed. V1 is the original source._

![Recall latency and log growth](../benchmarks/results/latency-and-oplog.svg)

In year three, median recall takes 12.3 ms against V1's 50.7 ms, a factor of 4.1. The 99th percentile is
18.4 ms against 82.8 ms. The log is about a tenth as long (6,067 operations against 57,911), and the
rebuild takes about half the time. Latency does still grow: V2's median rises from 8.1 ms in year one.

These timings were taken at `08e0ad6bcc8`, before the fixes in §5.5. The fixes increased the active set
from 243 to 276 and added comparisons on write, so current latency may be slightly higher. We have not
remeasured it.

## 6. Related Work

**Memory for language agents.** MemGPT [1], now developed as Letta, treats the context window as main
memory and lets the model page information in and out. Mem0 [2] extracts facts with a language model
that decides whether to add, update or delete. Zep and its Graphiti engine [3] build a temporal
knowledge graph whose edges carry validity intervals. A-MEM [4] links notes in the manner of a
Zettelkasten and lets new notes revise old ones. Zep is closest to our concern with truth over time. It
invalidates an edge when contradicting information arrives, whereas our truth clock addresses the case
in which nothing arrives. GrowthRing also differs in needing no language model for any step, which makes
it cheap and deterministic, and less capable of understanding what it stores. We did not run these
systems and make no claim about relative quality.

**Graph retrieval.** HippoRAG [5] applies personalized PageRank to a knowledge graph extracted from
documents and reports gains on multi-hop questions. We use the same mechanism on a much smaller graph,
without a measurable gain on our mostly single-hop queries.

**Benchmarks.** LoCoMo [6] and LongMemEval [7] evaluate question answering over long conversations. They
test whether a system can find and reason over what was said. Ours tests what happens to a store as it
ages, with less realistic language and a longer horizon.

**Spaced repetition.** Our strength clock borrows its form from SM-2 [9] and FSRS [8]. Those systems
schedule reviews of material assumed to be correct, so for them a successful recall is good news. In an
agent's memory a recall says only that a query matched. The second clock follows from dropping that
assumption.

**Local-first software.** Kleppmann et al. at Ink & Switch [10] argue that users should own data that
works offline and syncs without a trusted server. Our log follows that principle. We use an ordered log
with deterministic replay, under hybrid logical clocks [11], and not a general-purpose CRDT library.

## 7. Limitations

- **The workload is synthetic, and we wrote it.** The rates of noise, change and feedback are our
  assumptions. Only comparisons between policies on this workload are meaningful. The absolute values do
  not predict real use.
- **We found and fixed bugs on the same ten seeds we report.** The fixes were general defects and not
  tuning, but the seeds are not held out.
- **Lexical retrieval only.** The optional embedding model was disabled in every run. Queries phrased
  differently from their answers are underrepresented, which probably understates graph and vector
  search.
- **The Checkup is passive.** No simulated user answers it, so its benefit is unmeasured.
- **Latency comes from one seed on one machine,** and predates the last engine fixes.
- **No end-to-end task evaluation.** We measure what is retrieved, not whether an agent then does
  better.
- **English only.** The gate's patterns and entity detection assume English text.

Three directions follow directly from the results. Re-awakened repositories need better recovery, for
example by restoring archived details when a repository wakes. Truth should influence ranking more
strongly, or at least mark doubtful results as such to the agent. And the embedding path needs the same
three-year evaluation.

## 8. Reproducibility

From the package root, with Node 22.13 or newer and development dependencies installed:

```sh
node benchmarks/longitudinal-3yr.ts --quick   # 120 days, one seed; a smoke test that prints only
node benchmarks/longitudinal-3yr.ts           # all seeds and policies, plus latency; about half an hour
node benchmarks/charts.ts                     # redraw the four charts from the JSON
```

| Item                         | Value                                                              |
| ---------------------------- | ------------------------------------------------------------------ |
| Quality data                 | [`results.json`](../benchmarks/results/results.json)               |
| Deterministic hash (SHA-256) | `a95d4c5739134494cfeb0bf0430978f7f31fd8517840df55ecba3d60ca69f6c2` |
| Measured at commit           | `fe8ceeb8849f30d8dd7a4ff587a3ec9f1279e8ce`                         |
| Published in commit          | `e2701840cdb`                                                      |
| Latency data                 | [`latency.json`](../benchmarks/results/latency.json)               |
| Latency measured at commit   | `08e0ad6bcc84f0fa115460c2203d0bf1a93d1665`                         |
| V1 source for latency        | `e8ceea59f42`                                                      |
| Runtime                      | Node 26.13.1, SQLite 3.54.1, darwin-arm64, Apple M3                |

The hash covers the simulation results except file sizes, which depend on the SQLite build. Latency is
not deterministic and will differ between machines. The latency comparison needs the V1 commit in the
local git history.

## References

1. C. Packer et al. _MemGPT: Towards LLMs as Operating Systems._ arXiv:2310.08560, 2023.
2. P. Chhikara et al. _Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory._
   arXiv:2504.19413, 2025.
3. P. Rasmussen et al. _Zep: A Temporal Knowledge Graph Architecture for Agent Memory._
   arXiv:2501.13956, 2025.
4. W. Xu et al. _A-MEM: Agentic Memory for LLM Agents._ arXiv:2502.12110, 2025.
5. B. Jiménez Gutiérrez et al. _HippoRAG: Neurobiologically Inspired Long-Term Memory for Large Language
   Models._ arXiv:2405.14831, 2024.
6. A. Maharana et al. _Evaluating Very Long-Term Conversational Memory of LLM Agents._ arXiv:2402.17753, 2024.
7. D. Wu et al. _LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory._
   arXiv:2410.10813, 2024.
8. J. Ye, J. Su, Y. Cao. _A Stochastic Shortest Path Algorithm for Optimizing Spaced Repetition
   Scheduling._ KDD 2022. doi:10.1145/3534678.3539081.
9. P. A. Woźniak. _Optimization of Learning._ Master's thesis, Poznań University of Technology, 1990.
10. M. Kleppmann, A. Wiggins, P. van Hardenberg, M. McGranaghan. _Local-First Software: You Own Your
    Data, in Spite of the Cloud._ Onward! 2019. doi:10.1145/3359591.3359737.
11. S. S. Kulkarni et al. _Logical Physical Clocks._ OPODIS 2014. doi:10.1007/978-3-319-14472-6_2.
12. G. V. Cormack, C. L. A. Clarke, S. Büttcher. _Reciprocal Rank Fusion Outperforms Condorcet and
    Individual Rank Learning Methods._ SIGIR 2009.
13. J. Carbonell, J. Goldstein. _The Use of MMR, Diversity-Based Reranking for Reordering Documents and
    Producing Summaries._ SIGIR 1998.
14. V. D. Blondel et al. _Fast Unfolding of Communities in Large Networks._ Journal of Statistical
    Mechanics, 2008.
