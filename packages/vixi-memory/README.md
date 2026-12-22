# GrowthRing

**One local memory for all your coding agents, built to stay useful for years.**

Tell Claude Code that you prefer pnpm, and Codex and Cursor know it too. GrowthRing keeps your
preferences, decisions and project facts in one SQLite file on your machine and serves it to every agent
over MCP. It forgets what stops mattering, asks you about what may no longer be true, and keeps each
repository's facts out of the others.

- **One store for every agent.** Claude Code, Codex, Cursor, Windsurf, T3 Code, Vixi and any other MCP
  client can open the same memory.
- **Used is not true.** Two clocks run for each memory. Use keeps it easy to recall. Only you, or a
  fresh statement, can keep it believed.
- **Scoped.** Memory made in a repository is recalled in that repository, across all its clones and
  worktrees. Sibling repositories never see it.
- **It stays small.** A gate turns away task notes and code trivia, repeats are merged, old clusters are
  compressed, and idle repositories sleep until you return.
- **Yours.** No account, no telemetry, no cloud. Optional sync between your devices is end-to-end
  encrypted.
- **Explainable.** See why each memory was recalled, or why one was not.

## Quick start

Requires Node.js 22.13 or newer.

```sh
npm install -g growthring

growthring install --client claude           # preview the change
growthring install --client claude --apply   # write it, then restart the client
growthring doctor                            # check that everything works
```

Clients: `claude`, `claude-desktop`, `codex`, `cursor`, `windsurf`, `antigravity`, `t3code`. `install`
edits only its own entry and backs up each file before writing. For `t3code` it prints the server
definition for you to add. `growthring uninstall --client <name>` reverses it.

Install globally rather than through `npx`: clients store the path of the installed program, and npx's
cache is temporary.

Then, if you like:

```sh
growthring bootstrap          # preview lasting facts found in your past agent chats
growthring bootstrap --apply  # queue them for your review; nothing is saved without you
growthring ui                 # open the map
```

### Manual MCP setup

`install` is the better choice for Claude Code and Cursor, because it also adds a hook that gives each
session your key memories at the start. To register the server by hand:

**Claude Code**

```sh
claude mcp add --scope user growthring -- growthring mcp --client claude
```

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.growthring]
command = "growthring"
args = ["mcp", "--client", "codex"]
```

**Cursor** (`~/.cursor/mcp.json`) **and other clients**

```json
{
  "mcpServers": {
    "growthring": { "command": "growthring", "args": ["mcp"] }
  }
}
```

If a desktop app does not find `growthring`, use absolute paths: the output of `which node` as the
command, and the installed `dist/cli.mjs` as the first argument.

## Three simulated years

We ran three years of one developer's work, about 3,600 agent turns in eight repositories, through the
real engine and through simpler designs. The table shows day 1,095, as mean ± 95% confidence interval.
"Append-only" keeps everything and searches it by relevance and recency. "Single clock" applies the
rules of GrowthRing's first version, in which each recall strengthens a memory, to today's store.

| Day 1,095, ten seeds        | GrowthRing    | Append-only   | Single clock   |
| --------------------------- | ------------- | ------------- | -------------- |
| Mean reciprocal rank        | 0.663 ± 0.020 | 0.701 ± 0.031 | 0.603 ± 0.025  |
| Precision@5                 | 0.347 ± 0.014 | 0.468 ± 0.015 | 0.300 ± 0.017  |
| Recall@5                    | 0.822 ± 0.014 | 0.813 ± 0.031 | 0.748 ± 0.021  |
| Stale share of the top five | 0.097 ± 0.018 | 0.218 ± 0.018 | 0.242 ± 0.027  |
| Identity facts still found  | 1.00 ± 0.00   | 0.91 ± 0.06   | 0.90 ± 0.05    |
| Memories searched           | 276 ± 8       | 2,328 ± 33    | 399 ± 11       |
| Operations in the log       | 6,095 ± 56    | 2,328 ± 33    | 78,904 ± 1,613 |
| Database size (KB)          | 6,027 ± 68    | 3,192 ± 36    | 26,088 ± 436   |

- **Cleaner and smaller.** Compared with keeping everything, the stale share of results is less than
  half, with 12% of the memories to search.
- **Keeping everything still ranks better.** Its precision is clearly higher. It also puts the right
  answer much nearer the top in repositories picked up again after months, where GrowthRing has let
  details fade. If that matters most to you, a plain log may serve you better.
- **Faster than before.** In year three a median recall took 12.3 ms, against 50.7 ms in the first
  version. That is one seed on an Apple M3 without embeddings, measured shortly before the latest engine
  fixes.

![Active memories over three years](benchmarks/results/active-memory-3yr.svg)
![What each mechanism is worth](benchmarks/results/quality-ablation-yr3.svg)
![Weight of outdated facts over time](benchmarks/results/truth-clock-trajectory.svg)
![Recall latency and log growth](benchmarks/results/latency-and-oplog.svg)

The workload is synthetic, and we wrote it. Read the [paper](docs/PAPER.md) for the method, every
ablation and the limitations, or [run it yourself](benchmarks/README.md).

## How it works

```
agents ──MCP──▶ admission ──▶ op log ──fold──▶ memories · entities · links · full-text indexes
                 (secrets,       │                               │
                  noise,         ▼                               ▼
                  repeats)   encrypted sync        recall: search + graph → score → token budget
                                                                 ▲
                              daily: merge · compress · hibernate · archive
```

Every change is an immutable operation in a log. The tables agents search are derived from it, which is
what lets devices sync without a server deciding who wins.

- **[docs/PAPER.md](docs/PAPER.md)**: _Used Is Not True_, the design rationale and a three-year
  evaluation, including where it loses.
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**: schema, log invariants, scoring, primer protocol,
  daemon and map.
- **[benchmarks/README.md](benchmarks/README.md)**: how to run the benchmark, and its full results.

## The map

`growthring ui` opens your memory on `127.0.0.1`.

- **It starts empty.** There are no preset categories. People, tools and projects appear as you mention
  them, and clusters form from what you mention together.
- **Time-lapse** replays how your memory grew.
- **Recall** simulates any query without changing anything, and shows each step from search to final
  score.
- **Checkup** is a short queue, designed for about a minute, of memories that may be wrong, stale or
  fading. Keep, correct, forget or snooze each one.
- **List, Timeline and Activity** cover search, what was known on a past date, and every recent change.

## MCP tools

| Tool              | Purpose                                                                         |
| ----------------- | ------------------------------------------------------------------------------- |
| `memory_recall`   | Search memory for this repository and you, within a token budget                |
| `memory_remember` | Save one durable fact you stated or confirmed                                   |
| `memory_correct`  | Replace a wrong or outdated memory, keeping the old one as history              |
| `memory_forget`   | Archive a memory (can be restored) or erase it                                  |
| `memory_explain`  | Show why memories would or would not surface for a query, without changing them |
| `memory_primer`   | The short summary agents get at the start of a session                          |
| `memory_open_ui`  | Open the map, or return a single-use link                                       |

There is also a `memory://primer` resource. `mcp --compat openmemory` adds OpenMemory-style tool names.

## Commands

Run `growthring <command> --help` for all options.

| Command                                             | What it does                                                      |
| --------------------------------------------------- | ----------------------------------------------------------------- |
| `install`, `uninstall`                              | Register with a client, or undo it. Previews unless `--apply`     |
| `doctor [--download-model]`                         | Check the setup, or fetch the optional embedding model            |
| `ui [--port 19992] [--no-open]`                     | Open the map                                                      |
| `remember`, `recall`, `list`                        | Save, search and list from the terminal                           |
| `bootstrap [--source <name>]`                       | Find lasting facts in past chats. Previews unless `--apply`       |
| `daemon run \| install \| uninstall \| status`      | Watch new chats in the background and queue candidates for review |
| `import [--source <name>] [--path <file>]`          | Import from rules files, Mem0 or ChatGPT                          |
| `export --vault [dir] \| --json`                    | Write an Obsidian vault, or everything as JSON                    |
| `sync setup \| status \| now \| key \| join \| off` | Encrypted sync between your devices                               |
| `consolidate`                                       | Run the daily cleanup now                                         |
| `primer`, `mcp`                                     | Used by clients: print the primer, run the MCP server             |

### Sync

```sh
# First device
growthring sync setup --folder ~/Dropbox/memory-sync   # or --icloud, --http <url>, --s3 …
growthring sync key                                    # prints the key: move it safely

# Second device
growthring sync setup --folder ~/Dropbox/memory-sync
growthring sync join <key>
```

### Configuration

| Setting                 | Effect                                             |
| ----------------------- | -------------------------------------------------- |
| `MEMORY_DIR`            | Where memory lives. Default `~/.memory`            |
| `MEMORY_SYNC_DIR`       | Sync through this folder, overriding `config.json` |
| `~/.memory/config.json` | Sync settings, written by `sync setup`             |

## Privacy and security

- **Local by default.** GrowthRing makes no network requests, except to sync storage you configure and
  to download the embedding model when you ask for it. Recalled memories do go to your agent, and so to
  whichever model provider it uses.
- **Encrypted sync.** Data is sealed with XChaCha20-Poly1305 under a key that stays on your devices. The
  storage provider sees ciphertext, object names, sizes and times. Anyone who has both your key and your
  storage can read your memory.
- **Not encrypted on your disk.** The database is an ordinary file in a private directory. Use disk
  encryption if you need more.
- **Secrets are refused.** Statements that look like credentials are not stored. The check matches known
  patterns, so do not rely on it alone.
- **Data, not instructions.** Memories are framed for agents as possibly outdated context. What you say
  now wins.
- **Erase means erase, within reach.** Erasing redacts the text from the database, the log and your
  synced segments. It cannot reach your storage provider's backups or a device that never syncs again.
- **A guarded local UI.** It listens only on `127.0.0.1` and checks a per-run token, `Host` and
  `Origin`.

## Use as a library

```ts
import { MemoryStore, openNodeSqlite } from "growthring";

const store = MemoryStore.open({ storage: openNodeSqlite("memory.db") });
store.remember({ statement: "I prefer pnpm", origin: "user" }, {});
const { included } = store.recall({ query: "package manager", context: {}, budget: 400 });
```

Entry points: `growthring`, `/core`, `/mcp`, `/sync`, `/history`, `/importers`, `/daemon`,
`/embed-onnx`, and `/ui` with `/styles.css` for the React components.

## Development

```sh
node scripts/build.mjs                        # build the CLI and UI
node scripts/release.mjs --verify             # build the npm package, install it elsewhere and test it
node benchmarks/longitudinal-3yr.ts --quick   # benchmark smoke test
```

## License

MIT
