# Architecture

How GrowthRing is built, and why. For the measured results see [PAPER.md](PAPER.md). For installation
and commands see the [README](../README.md). Paths are relative to the package root.

```
 Claude Code   Codex   Cursor   Windsurf   any MCP client        browser            past agent chats
      │          │        │         │            │                  │                     │
      └──────────┴────────┴────┬────┴────────────┘                  │                     │ read-only
                          stdio, JSON-RPC                    127.0.0.1, token             │
                               ▼                                    ▼                     ▼
                     ┌───────────────────┐                ┌──────────────────┐   ┌──────────────────┐
                     │ mcp/   (per agent)│                │ server/ + ui/    │   │ daemon/ history/ │
                     │ 7 tools, primer   │                │ map, Checkup     │   │ watch, bootstrap │
                     └─────────┬─────────┘                └────────┬─────────┘   └────────┬─────────┘
                               │                                   │                      │ inbox only
                               └─────────────────┬─────────────────┴──────────────────────┘
                                                 ▼
                         ┌───────────────────────────────────────────────┐
                         │ core/store.ts   MemoryStore                   │
                         │   admission → novelty → emit(op)              │
                         │   recall · checkup · consolidate              │
                         └───────────────┬───────────────────────────────┘
                                         ▼
                 op (append-only, HLC order) ──deterministic fold──▶ memory, entity, link,
                                         │                           fts, fts_trigram, …
                                         │      ~/.memory/memory.db (SQLite, WAL)
                                         ▼
                         ┌───────────────────────────────────────────────┐
                         │ sync/   sealed segments (XChaCha20-Poly1305)  │
                         └───────────────┬───────────────────────────────┘
                                         ▼
                         folder · iCloud Drive · HTTP store · S3 · linked device
```

There is no central server process. Every agent starts its own MCP server and all of them open the same
SQLite file. Anything that must happen only once, such as consolidation or watching chats, takes a lease
in the database.

## 1. Storage and schema v3

`src/core/schema.ts`. The database uses only standard SQLite features (WAL, FTS5), so programs in other
languages can read it.

| Table                     | Holds                                                                        | Derived from ops |
| ------------------------- | ---------------------------------------------------------------------------- | ---------------- |
| `op`                      | The log: `hlc` (key), `device_id`, `seq`, `type`, `payload`                  | It is the source |
| `memory`                  | One statement of up to 300 characters, its kind, scope, state and clocks     | Yes              |
| `entity`, `memory_entity` | People, tools, repositories and topics, and which memories mention them      | Yes              |
| `link`                    | Typed, weighted edges: relations, associations, provenance                   | Yes              |
| `episode`, `evidence`     | Where a memory came from, with a quote of up to 200 characters               | Yes              |
| `slot_registry`           | Slots in which a newer value replaces the older, such as the package manager | Yes              |
| `scope_state`             | Last activity and hibernation per scope                                      | Yes              |
| `fts`, `fts_trigram`      | Full-text indexes: stemmed words, and trigrams                               | Yes              |
| `fts_map`                 | The rowid of each item in both indexes                                       | Yes, local       |
| `emb`                     | Optional int8 vectors. A cache that survives a refold                        | No, local        |
| `inbox`                   | Candidates waiting for the user's review                                     | No, local        |
| `layout`, `watch_cursor`  | Device-local layout and file positions                                       | No, local        |
| `kv_meta`                 | Device id, leases, sync progress                                             | No, local        |
| `domain`                  | Unused since v3. Kept so that v2 can still open the file                     | Seed data        |

Version 3 added the columns behind the two clocks and forgetting: `evidence_at`, `confirmed_at`,
`disputed`, `dismissals`, `used_day`, `expires_at`, `review_at`, `gen` and `compressed_into`. Opening a
v2 file first writes one backup next to it (`.v2.bak`, with `VACUUM INTO`), then adds the columns and
refolds the log.

**Slots are not unique on purpose.** Two offline devices may each set the same slot. A uniqueness
constraint would make their merge fail, so the fold closes the older value instead.

## 2. The op log and its fold

`src/core/hlc.ts`, `src/core/ops.ts`.

Each operation has a hybrid logical clock timestamp encoded as `<wall ms, 15 digits>-<counter, 6
digits>-<device id>`. Comparing the strings gives a total order that respects causality. A device never
issues a timestamp behind one it has seen, even if its wall clock is slow.

| Group    | Operations                                                               |
| -------- | ------------------------------------------------------------------------ |
| Memories | `memory.assert`, `memory.retract`, `memory.supersede`, `memory.compress` |
| Use      | `use`, `reinforce`, `feedback`, `decay`, `pin`                           |
| Graph    | `entity.upsert`, `entity.place`, `merge`, `link.upsert`, `link.remove`   |
| Scopes   | `scope.hibernate`, `scope.wake`                                          |
| Erasure  | `forget`                                                                 |

### Invariants

1. **The log is the truth.** Every derived table is a function of the operations in HLC order. Deleting
   the derived tables and replaying the log restores them.
2. **The fold is deterministic.** It reads time from the operation's timestamp, never from the wall
   clock, and uses no randomness. Thresholds that depend on "now" are evaluated when an operation is
   planned, not when it is applied.
3. **Late operations refold.** If sync delivers an operation older than the newest one applied, the
   tables are rebuilt. Applying it out of order could give a different result.
4. **Reads do not write.** `recall` and `explain` change nothing. The MCP tool reports use separately,
   so a dry run in the UI does not alter what it is inspecting.
5. **A no-op is not logged.** The writer checks what a `use` would change before appending it. Repeating
   a recall on the same day adds nothing.

`fts_map` exists because FTS5 cannot find a row by an unindexed column. Without it, replacing an entry
scans the index and a refold is quadratic in the worst case.

### Erasure

An append-only log needs an explicit answer to "delete this". `erase`:

- replaces the text with `[erased]` in every local operation that carried it, and drops its quotes;
- erases exact copies made by consolidation, and blanks matching inbox rows but keeps their hash, so the
  same candidate is not proposed again;
- appends a `forget` tombstone, on which other devices redact their copies too.

The sync engine then re-seals its own stored segments that contained redacted operations. The text can
survive in places GrowthRing does not control: the storage provider's backups and version history, and
devices that never sync again. This is redaction, not cryptographic erasure.

## 3. Plasticity

`src/core/plasticity.ts` contains only pure functions. [PAPER.md §3.2](PAPER.md#32-two-clocks) gives the
equations and the reasoning.

| Quantity      | Meaning                          | Moves when                                             |
| ------------- | -------------------------------- | ------------------------------------------------------ |
| `stab` (_S_)  | Days until strength falls to 0.9 | Restated, confirmed (up); dismissed, overridden (down) |
| `last_at`     | Last use                         | Used, at most once per UTC day; waking a scope         |
| `evidence_at` | Last evidence that it is true    | Stated, restated, confirmed. **Never by recall**       |
| `disputed`    | Someone said it is wrong         | Overridden                                             |

- Truth half-lives are 730 days for preferences and rules, 365 for facts, decisions and relations, and
  270 for procedures. Insights and `identity.*` slots do not decay.
- Weight is `w = f + (1 − f) · I · R · V`. The floor `f` is 1 for pinned memories, 0.15 for the user's
  own statements and 0 otherwise.
- The interface groups weights into tiers: hot from 0.6, warm from 0.3, cool from 0.1, dormant below.
  Pinned memories are core.
- Only the user can confirm. An agent that agrees with a memory has merely recalled it.
- Memories recalled together strengthen their association by `w += 0.1 · (1 − w)`, for the first 8
  results of a recall, with at most 24 associations per item.

## 4. Admission and novelty

`src/core/admission.ts`, `src/core/store.ts`. Every write is checked in this order:

1. **Secrets** (`scrub.ts`). Statements that look like keys, tokens or passwords are refused, whoever
   writes them.
2. **Bypass.** The user's own statements and writes marked `explicit` skip the rest of the gate. An
   explicit write by an agent is scheduled for review after 30 days.
3. **Code trivia**: stack frames, `file.ts:42`, "function X is in Y".
4. **Task state**: tickets, branches, commit hashes, "in progress".
5. **Uninformative**: fewer than 3 content words and no slot.
6. **Repository documentation**: at least 80% of the statement's trigrams occur in one passage of the
   repository's own docs, which agents read anyway.
7. **Time-bound wording** ("for now", "this week") goes to the inbox for the user to decide.

A statement that passes is compared with active memories in its scope. It counts as a repetition only if
trigram Jaccard similarity is at least 0.8, _and_ its numbers, slot values and negations match, _and_ it
names the same entities. A repetition reinforces the existing memory. Anything else is stored as new.

## 5. Consolidation

`src/core/consolidate.ts`, run by `src/cli/upkeep.ts`. The pass runs when the last one, in any process,
is more than a day old. A 5-minute lease keeps two processes from doing it together. Each step plans
operations and appends them like any other write, so the results sync.

| Order | Step                 | Rule                                                                                |
| ----- | -------------------- | ----------------------------------------------------------------------------------- |
| 1     | Merge entities       | Duplicate names of the same thing                                                   |
| 2     | Close contradictions | An older value in the same slot is superseded                                       |
| 3     | Distill              | At least 3 repeated episodes become one memory                                      |
| 4     | Compress             | At least 5 eligible memories, 60 days old; clusters of 3 or more become one insight |
| 5     | Hibernate            | A repository unused for 90 days leaves search                                       |
| 6     | Expire pins          | An agent's pin lapses after 30 days                                                 |
| 7     | Archive              | Unused for 90 days and `R · V < 0.5`. Identity is exempt                            |
| 8     | Bound                | Above 500 active memories, archive the weakest down to 400                          |
| 9     | Prune                | Drop weak associations                                                              |

- **Compression** clusters at trigram Jaccard 0.5 or cosine 0.85. The insight is generation 1, uses the
  exact words of one member, and links back to all of them. Insights are not compressed again.
- **Hibernation** freezes strength: waking adds the time slept to `last_at`. Truth keeps aging. The
  repository wakes when an agent starts work in it.
- **The bound** exempts pinned and identity memories, and does not count sleeping repositories.
- Confirmed rules and preferences that would be archived go to the Checkup instead.
- A host application may supply a language model for wording and merging, limited to 6 calls per run.
  The command-line tool runs on heuristics alone.

**Checkup** (`src/core/checkup.ts`) builds up to 12 cards from what remains: disputed, dismissed at
least 3 times, probably stale, pins due for review, too many pins, fading, and then inbox candidates.
Each can be kept, edited, forgotten or snoozed for 30 days, and every action can be undone.

## 6. Retrieval

`src/core/retrieval.ts`. Recall is one synchronous, read-only function.

```
query ─▶ tokenize, drop weak words
          │
          ├─ BM25       (fts)          ┐
          ├─ trigram    (terms ≥ 4)    │  state and scope filtered
          ├─ vector     (optional)     ├─ in SQL, before LIMIT 40 ─▶ RRF (k = 60) ─▶ seeds
          ├─ entities and slots named  │
          └─ the active repository     ┘
                                                                          │
       final score ◀─ weight, scope ◀─ PageRank over ≤ 2 hops, ≤ 2,000 nodes ◀─┘
          │
          └─▶ relevance floor ─▶ MMR (λ = 0.7) by value per token ─▶ packed to the budget
```

1. **Seeds.** Five rankings are fused with reciprocal rank fusion. Filtering inside the queries matters:
   with a filter after the limit, dead rows can use up every place.
2. **Activation.** Personalized PageRank (α = 0.5, 10 iterations) spreads from the seeds. Edge types
   conduct differently: relations 1.0, mentions 0.9, associations up to 0.6, containment 0.3.
3. **Score.** `(0.6 · relevance + 0.4 · activation) · (0.5 + 0.5 · w) · scope`. The scope factor is 1.0
   on the current thread, repository and project, 0.7 for personal and global, and 0 for siblings.
4. **Floor.** A memory must match the query or mention an entity in it.
5. **Packing.** Maximal marginal relevance fills the token budget (400 by default over MCP). It skips
   memories at least 0.85 similar to one already chosen, and allows 2 per primary entity. The user,
   repositories and projects do not count as primary: they are mentioned by nearly everything in their
   scope.

`memory_explain` and the UI's Recall panel run this same function and show every score, or why a given
memory was left out.

**Scopes** (`src/core/scope.ts`) nest as thread ⊂ repo ⊂ project ⊂ personal ⊂ global. A repository is
identified by its normalized git remote, read from `.git` without starting a subprocess, so clones and
worktrees share memory.

**Embeddings** (`src/embed-onnx/`) are optional. `growthring doctor --download-model` fetches a pinned
int8 build of bge-small-en-v1.5 (384 dimensions) and checks every file's SHA-256. Vectors are scanned by
brute force, which a bounded store makes affordable and which avoids a native SQLite extension. If
embedding a query takes longer than 150 ms, recall continues without it.

## 7. MCP server and the auto-primer

`src/mcp/`. A stdio server that speaks protocol versions 2025-06-18, 2025-03-26 and 2024-11-05. The
[README](../README.md#mcp-tools) lists the tools.

An agent that must decide to look something up often does not. The **primer** gives it the essentials
first: pinned memories, then those of weight 0.6 or more, without disputed or sensitive ones, in at most
450 tokens. How it is delivered depends on what the client is known to do:

| Client                           | Delivery                                    |
| -------------------------------- | ------------------------------------------- |
| Claude Code                      | `SessionStart` hook written by `install`    |
| Cursor                           | `sessionStart` hook written by `install`    |
| Codex                            | `instructions` in the `initialize` response |
| T3 Code                          | The app primes its agents itself            |
| Windsurf, Claude Desktop, others | Attached to the first tool result           |

- **Instructions are at most 2,000 characters**: up to 500 of guidance and 1,500 of primer. The guidance
  stands on its own within the first 512 characters, because Codex keeps no more.
- **They are built once,** at the first `initialize`, and then frozen. Text that changed during a
  session would invalidate the client's prompt cache.
- **There is one primer per session.** `install` adds `--no-auto-primer` where a hook or the app already
  provides it.
- **It is framed as data.** The block says that memories may be outdated and that the user's current
  words win.

## 8. Reading past chats

`src/history/`. `bootstrap` scans existing conversations and the daemon follows new ones. Both propose
candidates for the inbox. Nothing they find becomes memory until the user accepts it.

| Source      | Location                                        |
| ----------- | ----------------------------------------------- |
| Claude Code | `~/.claude/projects/*/*.jsonl`                  |
| Codex       | `~/.codex/sessions`                             |
| T3 Code     | Its SQLite database                             |
| ChatGPT     | An exported `conversations.json`, with `--path` |

Only messages typed by the user are considered. Tool output, agent replies and automated messages are
skipped. At most 60 candidates are kept per scan.

**Opening another application's database safely takes care.** That application may be running, and even
a read-only SQLite connection to a WAL database creates and updates `-wal` and `-shm` files. The scanner
opens the file with SQLite's read-only flag (`SQLITE_OPEN_READONLY`) and `query_only`, then:

- without a WAL, uses `immutable=1`;
- with a WAL and an existing `-shm`, uses `mode=ro&readonly_shm=1`;
- otherwise copies the database and its WAL to a temporary directory, as a copy-on-write clone where the
  file system supports it, and reads the copy.

## 9. The daemon

`src/daemon/`. Optional. It follows Claude Code and Codex transcripts and the T3 Code database, runs the
daily consolidation, and embeds new memories if the model is present.

- **One at a time.** A lease in `kv_meta` records process id, start time and heartbeat. It is stale
  after 90 seconds without a heartbeat, or at once if the process is gone. Every poll checks the lease
  again, because a laptop may have slept through its expiry.
- **It polls** every 30 seconds. A transcript is read once it has been quiet for 2 minutes, and only
  from the last known offset. The T3 Code database is read at most every 10 minutes.
- **It does not mine the past.** The first pass only records where files end. Older chats are for
  `bootstrap`, which the user runs deliberately.
- **Installation** writes a LaunchAgent on macOS (`dev.growthring.daemon`) or a systemd user unit on
  Linux (`growthring-daemon.service`). `growthring daemon install` shows the file, and `--apply` writes
  it.

## 10. Sync

`src/sync/`. Each device writes only its own segments of operations and reads everyone else's. Storage
needs three functions: list, get and put.

- **Encryption.** Segments are compressed, then sealed with XChaCha20-Poly1305 under a 256-bit key with
  a fresh 24-byte nonce. The object's name is authenticated too, so a segment cannot be passed off as
  another. The storage provider still sees object names, sizes, times and device ids.
- **The key** is in `~/.memory/vault.key` with mode 0600. The user moves it to other devices with `sync
  key` and `sync join`.
- **Convergence** follows from the fold. Devices that hold the same operations have the same memory, in
  whatever order the operations arrived.

## 11. The interface

`src/server/uiServer.ts` serves static files and a JSON API on `127.0.0.1`. Any web page can send
requests to localhost, so each request must pass `Host` and `Origin` checks, and the API needs a random
per-run token or a session cookie. Agents only ever receive a single-use link that is valid for 60
seconds.

The map (`src/ui/map/`) is drawn with Sigma.js v3 on WebGL.

- **Structure emerges.** There are no predefined categories. Ties between entities come from shared
  memories, weighted so that a memory mentioning many things does not tie them all strongly. A maximum
  spanning forest plus each node's 3 strongest ties keeps the picture readable. Seeded Louvain
  clustering gives every device the same communities, and matching them to the previous ones keeps
  colors stable.
- **It draws only when something changes.** Refreshes are coalesced and scheduled. Animation frames are
  requested only during layout, camera moves and replay, and there is no continuous render loop. This is
  a property of the code. We have not published a measurement of it.
- **Three zoom levels** show clusters, then entities, then individual memories. Memory nodes exist only
  near the viewport, up to 2,000 of them.
- **Layout runs in slices** of 10 ms per frame, so a large store does not freeze the page. New entities
  are placed around existing ones, which stay where they are.
- **Time-lapse** replays growth in 24 seconds at normal speed. It uses current rows, not the log, so
  erased memories do not reappear. With reduced motion enabled it does not play by itself.

## 12. Source map

| Directory         | Responsibility                                                 |
| ----------------- | -------------------------------------------------------------- |
| `src/core/`       | Log, fold, clocks, admission, consolidation, retrieval, primer |
| `src/mcp/`        | MCP protocol, tools, auto-primer                               |
| `src/cli/`        | Commands, client installation, daily upkeep                    |
| `src/history/`    | Read-only chat scanners                                        |
| `src/daemon/`     | Watcher, lease, system service                                 |
| `src/sync/`       | Encryption, transports, engine                                 |
| `src/importers/`  | Rules files, other memory tools, Obsidian export               |
| `src/embed-onnx/` | Optional local embeddings                                      |
| `src/server/`     | Local UI server                                                |
| `src/ui/`         | React interface and map                                        |
| `benchmarks/`     | Three-year simulation, latency, charts                         |
