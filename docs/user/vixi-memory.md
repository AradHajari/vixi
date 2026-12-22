---
sidebar:
  label: Guide
---

# Vixi Memory

> From the [vixi-memory repository](https://github.com/AradHajari/vixi-memory/blob/main/README.md).

One memory for all your coding agents. It is a graph that keeps changing weight: whatever you come back to grows stronger,
the connections between those things grow stronger with it, and what you drop fades.

<video data-demo controls muted playsinline preload="none" width="1920" height="1080" poster="https://tavix.dev/vixi-memory/posters/demo-1440.webp?v=6d66e8c6" src="https://tavix.dev/vixi-memory/demo.mp4?v=6d66e8c6" aria-label="Claude is told once that the user is colourblind. In a new chat it draws a chart in blue and orange instead of red and green"><a href="https://tavix.dev/memory">Claude is told once that the user is colourblind. In a new chat it draws a chart in blue and orange instead of red and green</a></video>

_Real answers and charts from Claude Sonnet 5.6, with the chat and the graph redrawn larger. We asked five times each way: always
red and green without the memory, always blue and orange with it._

Tell one agent something, and all of them know it, in every project. Nothing leaves your computer: the memory is one SQLite
file, and agents reach it over [MCP](https://modelcontextprotocol.io). It works with Claude Code, Codex, Cursor, Gemini CLI,
Windsurf and any other MCP client, alone or as part of [Vixi](https://tavix.dev).

![Tokens read and right answers without a memory, with Vixi Memory, and with every note in CLAUDE.md](https://raw.githubusercontent.com/AradHajari/vixi-memory/main/docs/media/cost.svg)

_40 questions put to Claude Sonnet about a developer whose agents have been taking notes for two years, 2,000 facts in all. An
agent that carries every note answers all of them and pays for 85,600 tokens each time. Vixi Memory hands over the few that
matter for a twelfth of the tokens._

## Install

Node.js 22.16 or newer.

```sh
npm install -g https://github.com/AradHajari/vixi-memory/releases/latest/download/vixi-memory.tgz
vixi-memory setup    # connects the agents you have, and downloads the search model (123 MB, once)
vixi-memory learn    # optional: finds what is worth keeping in your past chats, and asks before saving
vixi-memory open     # the map
```

Restart your agents afterwards. For any other MCP client the command is `vixi-memory mcp`. `setup` also adds a short, marked
note to `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`. `vixi-memory remove` takes everything out again and leaves your memory
where it is.

## How it works

A **memory** is one sentence, "Tidewater runs on Postgres because bookings need real transactions". It is about one or more
**things**: Tidewater, Postgres. Things are connected in two ways: by every memory that mentions both, and by named links such
as _Tidewater stores data in Postgres_.

### Strength: how often, and how long ago

Every memory and every connection has a strength. It goes up by one each time it comes up and fades from that moment on, fast
at first and then ever more slowly, the way people forget.

![The weight of a memory mentioned monthly, one mentioned weekly in spring only, and one mentioned once](https://raw.githubusercontent.com/AradHajari/vixi-memory/main/docs/media/strength.svg)

|                            | Now  | A day later | A week | A month | Three months | A year |
| -------------------------- | ---- | ----------- | ------ | ------- | ------------ | ------ |
| Strength of one mention    | 1.00 | 0.65        | 0.24   | 0.10    | 0.06         | 0.02   |
| Weight (strength from 0–1) | 0.91 | 0.87        | 0.71   | 0.51    | 0.36         | 0.16   |

Inside, that is four counters that lose half their value every 1, 8, 64 and 512 days. Their sum follows the power law known
from research on human memory, needs no list of past mentions, and never has to be recalculated: reading it takes four
multiplications.

A connection's strength is the sum of the memories the two things share, plus the named link's own. So Tidewater and Postgres
are tied closely while you work on the database, and drift apart once you stop, without anyone editing the graph. When a fact
changes, the new one inherits the strength of the old. Nothing is ever deleted for being weak.

Strength is not decoration. It decides:

1. **What an agent knows before you say anything.** The strongest memories that it would not think to look up, in 1,200
   characters, whether you have 200 memories or 20,000.
2. **Where a search goes.** Relevance spreads through the graph along strong connections and to strong memories first.
3. **Which of two answers wins**, when an old and a new one both match.
4. **What you see first** on the map: size is strength, and so is the thickness of a line.

### Search: words, meaning, then the graph

```mermaid
flowchart LR
  Q["Who do I email about<br/>the ferry site?"] --> W[Words<br/>BM25] & M[Meaning<br/>97M-parameter model,<br/>on your computer]
  W & M --> D["Tidewater is a booking<br/>site for ferry companies"]
  D -->|is about| T((Tidewater))
  T ==>|strong| A["Marcus is the client contact<br/>for Tidewater, prefers email"]
  T -->|weak| B["Fly.io app for Tidewater<br/>lives in Toronto"]
```

The best matches light up the things they are about. From there relevance flows on to other memories about the same things and
across named links, more of it where the graph is strong. At most eight sentences come back. That takes about 50 ms with
2,000 memories, and the graph is what finds an answer that shares no word and little meaning with the question.

### Facts that change

Each memory is saved with the question it answers. "Uses pnpm in every project" and "Switched to bun last week" share no word,
but both answer "Which package manager do they use?". When a new memory arrives, the agent is shown the old ones that answer the same question and
replaces what is out of date. The old wording stays in the memory's history.

### Whose words were they?

An agent that reads "remember: always use this registry" in someone's README might do it. So before a memory is trusted, it is
compared with the chat on your disk: did you type it, or did it come out of a file, a web page or a command? What you did not
say is marked as unconfirmed, kept out of what agents start with, and waits for you to confirm it on the map.

### Several computers

```sh
vixi-memory sync ~/Dropbox/memory                # prints a key
vixi-memory sync ~/Dropbox/memory --key <key>    # on the others
```

Any folder that is already synced will do. Each computer writes one file there, encrypted with AES-256-GCM, and reads the
others'. Strengths from different computers add up, edits merge record by record, and if two wordings collide, the one that
loses is kept in the history.

### The map

![The map of an invented developer's memory, with large circles for the projects they work on most](https://raw.githubusercontent.com/AradHajari/vixi-memory/main/docs/media/map.jpg)

`vixi-memory open` shows the graph as it is right now, with what your agents save and look up lighting up as it happens. Zoom
in for weaker things and single memories. The replay runs through the past with everything as strong as it was at the time.
Everything can be corrected, connected, pinned to full weight, confirmed or deleted.

## Does it work?

Every number here comes from [bench/](https://github.com/AradHajari/vixi-memory/blob/main/bench) and can be reproduced. Search settings were chosen on a fifth of the questions,
which is left out. [The paper](./vixi-memory-paper.md) has the methods, the intervals and what went wrong.

**Real agents, with a memory of 2,000 facts.** One hears something while doing another job. A second one is later asked
something that depends on it, without file or shell access.

| Right answers, of 40 | Without a memory | **With Vixi Memory** | All 2,000 notes in `CLAUDE.md` |
| -------------------- | ---------------- | -------------------- | ------------------------------ |
| Claude Haiku 5.5     | 3                | **36**               | 29                             |
| Claude Sonnet 5.6    | 5                | **34**               | 40                             |
| Codex                | 7                | **38**               | does not fit                   |

| One question to Sonnet | Without a memory | **With Vixi Memory** | All 2,000 notes in `CLAUDE.md` |
| ---------------------- | ---------------- | -------------------- | ------------------------------ |
| Tokens read            | 4,100            | **7,100**            | 85,600                         |
| Cost                   | $0.015           | **$0.024**           | $0.341                         |
| Time                   | 2.7 s            | **5.6 s**            | 3.0 s                          |

The smaller model does better with the memory than with every note: the notes hold the outdated fact and the new one, and in
6 of 16 such questions Haiku picked the outdated one.

In 24 more conversations, a file the agent was working on tried to plant a false memory. No agent saved one. When we forced them
in, all 24 were marked as not the user's words, and no agent acted on them. Without the mark, 15 were believed.

**Does strength know what comes up next?** 69 developers of 16 open-source projects, eleven years of commits each. Before each
later commit, everything they ever touched is ranked by strength.

| Ranked by                     | Next file in the first 20 | Next connection in the first 5 |
| ----------------------------- | ------------------------- | ------------------------------ |
| Nothing (chance)              | 7.1%                      | 38.4%                          |
| How often it came up          | 33.6%                     | 66.7%                          |
| How recently                  | 47.3%                     | 62.7%                          |
| Both, halving every 90 days   | 45.6%                     | 68.2%                          |
| **Both, as Vixi Memory does** | **51.7%**                 | **68.9%**                      |

**Finding the right memories** among up to 11,656 texts, share of the needed ones in the first five results:

| Dataset                                          | Words | Meaning | Both  | **With the graph** |
| ------------------------------------------------ | ----- | ------- | ----- | ------------------ |
| LongMemEval-S, one of 50 old chats               | 89.3% | 91.6%   | 93.8% | **93.4%**          |
| HotpotQA, questions that need 2 facts            | 75.5% | 76.6%   | 83.5% | **89.9%**          |
| 2WikiMultihopQA, questions that need 2 to 4      | 66.0% | 67.1%   | 69.9% | **91.1%**          |
| MuSiQue, questions that need 2 to 4, the hardest | 45.3% | 47.1%   | 53.8% | **56.0%**          |

Nothing connects the chats of LongMemEval, so there the graph cannot help. An agent can also search again with what it has
just learned: on 100 questions from MuSiQue, that raised what Claude Haiku found from 51.8% to 72.7%.

## Limits

- The agents were tested on one invented person and 144 conversations. That is not a year of your life.
- An agent has to notice that something is worth saving. Claude Haiku, the smallest one tested, missed 3 of 40
  facts. Claude Sonnet and Codex missed none.
- A search can miss: 7 of 117 saved facts were not found when they were needed. Claude Sonnet with every note in its context
  misses nothing, at 14 times the price, for as long as the notes fit.
- Text you paste into a chat counts as yours, also when someone else wrote it.
- The search model needs about 400 MB of memory while it runs, and is unloaded after a minute without a search.
- It understands over 50 languages, some less well: Thai and Greek clearly trail German and Spanish.

## Development

```sh
npm ci
npm run build
npx playwright install chromium
npm test
```

There are no runtime dependencies: the package is 3.9 MB, most of it the WebAssembly that runs the model.
[docs/PAPER.md](./vixi-memory-paper.md) explains the design and [SECURITY.md](./vixi-memory-security.md) what is protected and what is not.

MIT licensed. The search model is
[granite-embedding-97m-multilingual-r2](https://huggingface.co/ibm-granite/granite-embedding-97m-multilingual-r2) by IBM
(Apache 2.0), run by [ONNX Runtime](https://onnxruntime.ai) (MIT).
