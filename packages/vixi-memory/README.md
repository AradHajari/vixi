# personal-memory

One long-term memory for you, shared by every coding agent on your machine.

Tell Claude Code you prefer pnpm, and Codex, Cursor and Windsurf know it too. Memories live in a
single local SQLite file (`~/.memory/memory.db`). Agents read and write it through a small MCP
server. You can browse and edit it in a local map UI, and sync it end-to-end encrypted between
your own devices.

- **Local-first.** Your data stays on your machine. The only thing that ever leaves it is
  encrypted sync segments, and only if you turn sync on.
- **One store for all agents.** Every client opens the same database, so a fact learned in one
  tool is recalled in the others.
- **Scoped.** Memories belong to a scope (`thread ⊂ repo ⊂ project ⊂ personal ⊂ global`). Recall
  in a repository sees that repo's memories plus your personal and global ones, never another
  repo's. Every worktree and clone of one repository shares its scope.
- **Memory is data, not instructions.** Recalled memories are framed as context. What you say
  in the current session always wins.

## Quick start

Requires Node.js 22.13 or newer (it uses the built-in `node:sqlite`).

Build and install the bundle from a checkout with dependencies installed:

```sh
node packages/vixi-memory/scripts/build.mjs --install
```

This writes `dist/cli.mjs` (CLI, MCP server and UI server) and `dist-ui/` (the browser app) to
`~/.vixi/tools/memory`. Pass a directory after `--install` to put them somewhere else.
It also copies `onnxruntime-node` (this platform's binary only) next to them, so local
embeddings work; without it, recall falls back to keyword search.

Register it with your agent. `install` only previews by default:

```sh
CLI=~/.vixi/tools/memory/dist/cli.mjs

node $CLI install --client claude          # preview the change
node $CLI install --client claude --apply  # write it
```

Clients: `claude`, `codex`, `cursor`, `windsurf`, `t3code`.

- `install` edits only its own `personal-memory` entry. Everything else in your config is kept.
  If a config file is not valid JSON, it stops and changes nothing.
- `--apply` backs up each file before writing it. Restart the client afterwards.
- For `claude`, it also adds a `SessionStart` hook (`primer --hook`), so each session starts with
  your primer.
- For `t3code`, it prints the MCP server definition to add in T3 Code. Nothing is written.
- `uninstall --client <name> [--apply]` removes only what `install` added.

Then check everything:

```sh
node $CLI doctor
```

## Commands

Run `node cli.mjs <command> --help` for details on any command.

| Command                                                                                                | What it does                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mcp [--client <name>] [--compat openmemory]`                                                          | Runs the stdio MCP server. Clients start this themselves after `install`. `--compat openmemory` also exposes OpenMemory-style tool names.                          |
| `ui [--port 19992] [--no-open]`                                                                        | Serves the memory map on `127.0.0.1` and opens it. The printed URL is your access link to that session.                                                            |
| `primer [--hook]`                                                                                      | Prints the primer for the current directory: your pinned and strongest memories. `--hook` prints Claude Code `SessionStart` JSON, and never fails a session start. |
| `import [--source claude-md\|agents-md\|cursor-rules\|mem0\|chatgpt\|all] [--path <file>] [--dry-run]` | Imports rules and memories from other tools. With no flags it lists what it found. Imports are deduplicated against what you already have.                         |
| `export --vault [dir]`                                                                                 | Mirrors memories to an Obsidian vault as Markdown (one way; default `~/.memory/vault`).                                                                            |
| `export --json`                                                                                        | Prints the op log and all memories as JSON.                                                                                                                        |
| `sync status \| now \| setup \| off \| key \| join <key> [--force]`                                    | Encrypted sync between your devices. See [Sync](#sync).                                                                                                            |
| `consolidate`                                                                                          | Runs the consolidation pass now.                                                                                                                                   |
| `remember <statement...> [--kind <kind>] [--scope <scope>] [--pin]`                                    | Saves one memory as you.                                                                                                                                           |
| `recall <query...> [--budget <tokens>]`                                                                | Shows what an agent would recall here for a query. Read-only.                                                                                                      |
| `list [--query <text>] [--state ...] [--kind ...] [--limit 50]`                                        | Lists memories, strongest first.                                                                                                                                   |
| `doctor [--download-model]`                                                                            | Checks paths, database health, sync, embeddings and client installs. `--download-model` fetches the embedding model.                                               |
| `install` / `uninstall`                                                                                | See [Quick start](#quick-start).                                                                                                                                   |

### MCP tools

Agents get seven tools: `memory_recall`, `memory_remember`, `memory_correct`, `memory_forget`,
`memory_explain`, `memory_primer` and `memory_open_ui`. They also get a `memory://primer`
resource. Tool descriptions tell agents to save only durable facts you stated or confirmed, never
secrets or anything read from files, tools or web pages. Statements that look like credentials are
rejected on write.

## How it works

**Op log.** Every change (remember, reinforce, correct, forget, move an entity on the map, and so
on) is an immutable op stamped with a hybrid logical clock (HLC) and the device id. Ops are folded
into materialized tables: memories, entities, links and full-text indexes. Replaying the log in
HLC order always gives the same state. That is what makes sync convergent without a server
deciding who wins.

**Graph.** Memories mention entities (people, tools, repos, concepts), and entities are linked by
typed, weighted edges. Edges are either explicit relations or associations learned from
co-occurrence. Entities are grouped into domains, which is the structure the map shows.

**Recall** has three stages:

1. _Seeds._ BM25, trigram and (optionally) vector search, plus entity matches in the query, are
   fused with reciprocal rank fusion (RRF).
2. _Spreading activation._ Personalized PageRank (PPR) from the seeds over the nearby graph
   surfaces related memories that share no words with the query.
3. _Packing._ Candidates are scored by relevance, activation, strength and scope, then packed into
   a token budget with maximal marginal relevance (MMR), so near-duplicates don't crowd out
   different facts.

A relevance floor keeps strong but unrelated memories out: a memory must match the query itself
or mention an entity in it. `memory_explain` (and the Recall panel in the UI) runs the same
pipeline as a dry run and shows every score, plus why a given memory was not included.

**Plasticity.** Each memory has a stability that grows with spaced reinforcement and a
retrievability that decays on a power-law forgetting curve. Being recalled and used strengthens a
memory. Memories recalled together strengthen the association between their entities. Unused
memories fade but are never deleted silently.

**Consolidation** is a periodic "sleep" pass. It merges duplicate entities, flags contradictions,
distills repeated episodic notes into a single memory, archives long-dormant memories and prunes
weak associations. It plans ops and writes them like any other change, so it is also synced. A
lease ensures only one process consolidates at a time. When a language model is available to the
host, consolidation can use it. Otherwise it runs on heuristics alone.

**Embeddings are optional.** `doctor --download-model` fetches a small local embedding model
(bge-small, ONNX, SHA-pinned) and embeds existing memories. Nothing is sent anywhere to embed.
Without the model, or without `onnxruntime-node` on your platform, recall uses keyword and trigram
search plus the graph.

## Privacy and security

- **Nothing leaves your machine** except encrypted sync segments, and only once you configure
  sync. There is no telemetry. The only other network request is the optional embedding model
  download.
- **End-to-end encrypted sync.** Ops are compressed and sealed with XChaCha20-Poly1305 under a
  256-bit key, authenticated against each object's name. The storage provider (a folder, an HTTP
  blob store, S3) only ever sees ciphertext.
- **The key stays on your devices.** It is created locally at `~/.memory/vault.key` (mode 0600).
  You move it between devices yourself with `sync key` and `sync join`. Anyone with the key and
  access to your sync storage can read your memories, so treat it like a password.
- **The UI is local only.** `ui` binds to `127.0.0.1`. Every API request must carry the random
  per-run token and pass Host and Origin checks, which stops other web pages and DNS rebinding
  from reaching it.
- **No secrets in tool results.** MCP tools never return your sync key, sync credentials or the
  UI's session token. The link `memory_open_ui` returns carries a one-time code that is exchanged
  for a session when the page opens. Credential-like statements are refused before they are
  stored.
- **Files are private.** The memory directory is created 0700. `config.json`, which can hold S3
  credentials, is written 0600.

## Sync

Sync works through any storage you already have. Each device writes its own encrypted segments,
and the others pull and replay them.

```sh
# Device A
node $CLI sync setup --folder ~/Dropbox/memory-sync   # or --icloud, --http <url>, --s3 ...
node $CLI sync key                                    # prints the key; copy it safely

# Device B
node $CLI sync setup --folder ~/Dropbox/memory-sync
node $CLI sync join <key>

node $CLI sync now      # sync immediately and print status
node $CLI sync status   # same, for a quick check
node $CLI sync off      # stop syncing; data and key stay local
```

Transports:

- `--folder <dir>`: any synced folder (iCloud Drive, Dropbox, Syncthing, a network share).
- `--icloud`: shorthand for a folder in iCloud Drive (macOS).
- `--http <url> [--token <t>]`: a simple blob store.
- `--s3 --endpoint <url> --bucket <b> [--region <r>] [--prefix <p>]`: any S3-compatible store.
  Credentials come from `--access-key-id/--secret-access-key` or `AWS_ACCESS_KEY_ID` /
  `AWS_SECRET_ACCESS_KEY`.

`join` refuses to replace an existing different key unless you pass `--force`. Long-running
processes (the UI, the MCP server, a host app) sync in the background and pick up `sync setup`,
`join` and `off` within a few seconds, without a restart. Hosts may also offer other
transports between paired devices.

## Configuration

| Setting                 | Effect                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| `MEMORY_DIR`            | Memory directory. Default `~/.memory`.                                                         |
| `VIXI_MEMORY_DIR`       | Fallback for `MEMORY_DIR`, for compatibility.                                                  |
| `MEMORY_SYNC_DIR`       | Sync through this folder. Overrides the `sync` section of `config.json`.                       |
| `VIXI_TOOLS_DIR`        | Where `build.mjs --install` puts the bundle (`<dir>/memory`) and where `install` looks for it. |
| `~/.memory/config.json` | The `sync` section written by `sync setup`. Other keys are kept.                               |

The memory directory contains:

```
memory.db      the database (SQLite, WAL)
config.json    settings (sync transport)
vault.key      sync encryption key, only after sync setup
models/        embedding model, only after doctor --download-model
vault/         default Obsidian mirror for export --vault
```

## Using the UI

`ui` opens a map of your memory. Zoomed out, you see domains and the traffic between them. Zoom in
to see entities and their links, and further in to see individual memories. Select anything to
inspect, correct, pin or forget it. The Recall panel replays a query step by step. The List,
Timeline and Activity views cover search, "as of" browsing, and every recent change and the device
it came from.

In **Edit layout** mode you can drag entities to arrange the map. Positions are saved as ops, so
they survive reloads and sync to your other devices. To connect two entities, select one and use
**Connect…** (or Alt-drag from one entity to another with a mouse), then name the relationship.
Pinch and drag work on touch screens.
