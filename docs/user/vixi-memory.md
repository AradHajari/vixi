---
sidebar:
  label: Guide
---

# Vixi Memory

> From the [vixi-memory repository](https://github.com/AradHajari/vixi-memory/blob/main/README.md).

One memory for all your coding agents. Tell Claude Code that you use pnpm, and Codex knows it too, on every computer you
own.

<video data-demo controls muted playsinline preload="none" width="1920" height="1080" poster="https://tavix.dev/vixi-memory/demo.jpg" src="https://tavix.dev/vixi-memory/demo.mp4?v=1b811cde" aria-label="Claude Code hears two facts in passing, and Codex uses them in another project"><a href="https://tavix.dev/memory">Claude Code hears two facts in passing, and Codex uses them in another project</a></video>

_Real sessions, uncut, 98 seconds long._

It is a small graph of plain sentences in one file on your disk. Agents reach it through
[MCP](https://modelcontextprotocol.io), and you see and edit it as a map. It is part of [Vixi](https://tavix.dev) and works
on its own.

- **It fills itself.** Agents save lasting facts you mention while asking for something else, and leave small talk alone.
- **It stays small.** An agent is told the most important 1,200 characters. Everything else waits until it searches, and a
  search returns at most eight sentences.
- **It knows what matters.** What you repeat gets stronger. What you stop mentioning fades, but is never deleted.
- **It is yours.** No account and no server. Read it, change it, or delete it, and agents see the change at once.

## Install

You need Node.js 22.16 or newer (older ones lack SQLite full-text search).

```sh
npm install -g https://github.com/AradHajari/vixi-memory/releases/latest/download/vixi-memory.tgz
vixi-memory setup    # connects Claude Code, Codex, Cursor, Gemini CLI and Windsurf, whichever you have
vixi-memory learn    # optional: finds what is worth keeping in your past chats
vixi-memory open     # the map
```

Restart your agents after `setup`. Any other MCP client can run `vixi-memory mcp`.

`setup` downloads a 34 MB search model once and adds a short, marked note about using the memory to
`~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`. `learn` sends the messages you typed to Claude Code or Codex, on your own plan,
and asks you before sending and before saving. `vixi-memory remove` disconnects everything and leaves your memory in place.

## How it works

<video data-demo controls muted playsinline preload="none" width="1600" height="896" poster="https://tavix.dev/vixi-memory/grows.jpg" src="https://tavix.dev/vixi-memory/grows.mp4?v=6388002d" aria-label="Two years of an invented developer's memory growing, then zooming in on one project"><a href="https://tavix.dev/memory">Two years of an invented developer's memory growing, then zooming in on one project</a></video>

A **memory** is one sentence, such as "Prefers pnpm over npm because installs are faster". It is about one or more
**things**: a person, a project, a tool. Things can have named **links**, such as "Atlas _runs on_ Postgres".

| Tool       | What an agent does with it                                                                |
| ---------- | ----------------------------------------------------------------------------------------- |
| `remember` | Saves a fact, says what it is about, and can replace an older fact that changed.          |
| `recall`   | Searches by words, by meaning, and by following the graph to facts about the same things. |
| `forget`   | Deletes a memory for good.                                                                |

**Weight** runs from 0 to 1. Every mention adds one point, and points halve every 90 days. One fresh mention gives 0.5 and
three give 0.75. Pin a memory to hold it at 1.

**The map** draws strong things large. Zoom in and weaker things, then single memories, appear as there is room for them.
Click anything to edit it, link it, pin it or forget it. While it is open, it follows your agents: whatever one
saves or looks up lights up at that moment. "Replay how it grew" plays its history.

**Facts about one repository** stay in it. Agents elsewhere are only told that there are more.

## Several computers

Point each one at the same folder in iCloud Drive, Dropbox or Syncthing:

```sh
vixi-memory sync ~/Dropbox/memory                # prints a key
vixi-memory sync ~/Dropbox/memory --key <key>    # on the others
```

Files in that folder are encrypted with AES-256-GCM. The key is never written there.

## Does it work?

**Between real agents.** One agent hears a fact inside an unrelated request ("convert 72F to C. I'm colourblind, red and
green look the same to me"). A different one is then asked something that depends on it, with no file or shell access. The
memory already holds 62 other facts.

|                                | With the fact in memory | Without it |
| ------------------------------ | ----------------------- | ---------- |
| The fact was saved             | 49 of 49                |            |
| Small talk was saved           | 0 of 30                 |            |
| The other agent answered right | 48 of 49                | 16 of 49   |

**Finding the right memory** (share of the needed texts among the first five results, on questions not used for tuning):

| Dataset                          | Questions | Words | Meaning | Both | Both + graph |
| -------------------------------- | --------- | ----- | ------- | ---- | ------------ |
| LongMemEval-S (find an old chat) | 390       | 89.3  | 95.4    | 95.5 | **95.5**     |
| HotpotQA (2 facts)               | 793       | 75.5  | 86.2    | 87.6 | **92.1**     |
| 2WikiMultihopQA (2 to 4 facts)   | 782       | 66.0  | 69.4    | 70.1 | **83.7**     |
| MuSiQue (2 to 4 facts)           | 807       | 45.3  | 50.6    | 53.8 | **56.0**     |

The graph helps when an answer needs several facts that lead to each other. It makes no difference in LongMemEval, where
nothing links the chats. [The paper](./vixi-memory-paper.md) has the method, the failures and the limits.

## Development

```sh
npm ci
npm run build
npx playwright install chromium
npm test
```

[docs/PAPER.md](./vixi-memory-paper.md) explains the design, [SECURITY.md](./vixi-memory-security.md) what is protected and what is not, and
[bench/](https://github.com/AradHajari/vixi-memory/blob/main/bench) reproduces every number above.

MIT licensed. The search model is [bge-small-en-v1.5](https://huggingface.co/BAAI/bge-small-en-v1.5) (MIT), run by
[ONNX Runtime](https://onnxruntime.ai) (MIT).
