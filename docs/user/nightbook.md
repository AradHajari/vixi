---
sidebar:
  label: Guide
mode: wide
---

# Nightbook

<header class="tool-hero">

**One map of what your coding agents know about you, shared by all of them, on all your computers.** Tell Claude Code
once that you use pnpm, and Codex knows it too, also on your other machine.

<p class="tool-actions"><a href="https://github.com/AradHajari/nightbook">Read the code</a><a href="#quick-start">Install it</a><a href="https://tavix.dev/memory">Try the map</a></p>

</header>

<section class="tool-part tool-cards">

![One map: you in the middle, sections, topics, and a memory at each tip](https://raw.githubusercontent.com/AradHajari/nightbook/main/docs/pictures/map.png)

You are in the middle. From there grow sections such as _Projects_, _How I work_ and _Taste_, then topics, and at the
tips your memories: each a few words, and the sentence behind them. What is used shines, what is not fades, and nothing
is deleted for that. Press a topic to read what is in it, and edit, move or forget anything.

- **Only what was saved.** An agent saves one sentence at a time, and puts it where it belongs on the map. You never have to
  look through old chats.
- **You decide what is true.** What an agent saved has a hollow dot until you say yes, and an agent cannot hide or replace
  what you approved.
- **Few tokens.** An answer from your memories takes about 300 tokens and a third of a second (the median of 18 questions to
  a real map of 139 memories). Each chat begins with the outline of your map and the memories that matter most there, in at
  most 400 tokens.
- **Old chats are the second choice.** If nothing is saved about a question, the agent can still find what was said in your
  past sessions, word for word. You do not see those, except in the settings, where you can erase them.
- **Private.** One program, no account, no server, no API key. Your computers share the map end-to-end encrypted, over a private
  GitHub repository, Tailscale, a cloud folder, S3, or several at once.

</section>

<section class="tool-part">

## In a minute and a half

<video data-demo controls muted playsinline preload="none" width="1440" height="900" poster="https://tavix.dev/nightbook/posters/one-map-1440.webp?v=133d36d6" src="https://tavix.dev/nightbook/one-map.mp4?v=133d36d6" aria-label="A memory is saved, found, changed and approved on one map, which a second computer then has too"><a href="https://tavix.dev/memory">A memory is saved, found, changed and approved on one map, which a second computer then has too</a></video>

<sub>Played by Claude Opus 5.6 and GPT-6.3. Both computers were played on one Mac, sharing through a folder.
[Video](https://github.com/AradHajari/nightbook/blob/main/films/out/one-map.mp4), [how it was made](https://github.com/AradHajari/nightbook/blob/main/films/README.md)</sub>

</section>

<section class="tool-part">

## Quick start

macOS (Apple silicon, not Intel) and Linux (Ubuntu 24.04, Debian 13, Fedora 40 or newer):

```sh
curl -fsSL https://raw.githubusercontent.com/AradHajari/nightbook/main/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/AradHajari/nightbook/main/install.ps1 | iex
```

This downloads one program, checks it, and runs `nightbook setup`: it asks which of your agents to connect and, on macOS and
Windows, whether you want the small window described below. Then it opens the window. Restart those agents. To update, run
the same line again.

To see that it works, tell one agent "I use pnpm in every project. Remember that.", and ask another one which package manager you
like. `nightbook open` shows it on the map.

An agent can install it for you too: the same line, and then `nightbook setup --yes`, which connects every agent it finds
without asking. An agent you connect can search the whole memory, and its past sessions are read, so that they can be searched
too. For one that you do not connect, the setup asks.

The first minutes, search works by words only. In the background Nightbook downloads two small models (325 MB) and
reads your sessions, after which it also understands meaning.

| Agent                                                     |       Past sessions       |       Memory tools        |
| --------------------------------------------------------- | :-----------------------: | :-----------------------: |
| Claude Code, Codex, Antigravity, Pi, OpenCode, Gemini CLI |             ✓             |             ✓             |
| T3 Code                                                   | ✓ from the agents it runs | ✓ from the agents it runs |
| Cursor                                                    |             –             |             ✓             |
| Any other MCP client                                      |             –             |      `nightbook mcp`      |

</section>

<section class="tool-part">

## Two computers

1. On the first, open **Settings → Computers** and pick a way to share.
2. Install Nightbook on the second, choose **I have a code**, and paste the one that the first shows.
3. Both show the same three numbers. Say so on both.

That is all, and it works in the terminal too: `nightbook share` on the first and `nightbook join <code>` on the second. A bucket is added in the window.

| Way                     | Needs                                                    | Good for                                             |
| ----------------------- | -------------------------------------------------------- | ---------------------------------------------------- |
| GitHub, or any git host | `git`, a private repository; for GitHub, `gh` creates it | Computers that are not on at the same time           |
| Tailscale               | Tailscale on both                                        | Straight between computers, nothing stored elsewhere |
| A folder                | iCloud Drive, Dropbox, OneDrive, Syncthing, a disk       | People who already have one                          |
| S3                      | A bucket and a key                                       | Your own storage                                     |

While you work, a note is on the other computer within about a minute over GitHub, and within about 20 seconds over Tailscale
([measured](https://github.com/AradHajari/nightbook/blob/main/bench/sharing/RESULTS.md#between-two-real-computers)).

Turn on several, and each covers for the others. Write down the 24 recovery words once: with them a new computer brings
everything back after you lose all the others, from GitHub, a folder or a bucket. Tailscale alone keeps no copy, so there one of your computers
has to be left.

</section>

<section class="tool-part">

## What agents get

| Tool       | What it does                                                                          |
| ---------- | ------------------------------------------------------------------------------------- |
| `recall`   | Finds memories. Only if none fits, or with `chats: true`, what was said in past chats |
| `remember` | Saves one sentence with a title and its place on the map, or moves one                |
| `forget`   | Hides something. You can bring it back                                                |
| `read`     | Opens one of them, with your words that it comes from                                 |
| `show`     | Shows you the map, inside the chat in apps that can, such as T3 Code                  |

Their descriptions and the start of each chat cost about 900 tokens together. Nothing else is added to your prompts.

</section>

<section class="tool-part">

## What you see

- **The map**, with `nightbook open`. Zoom in and the memories say what they are called. There is a list of the same, too.
- **In the chat.** Apps that can show windows in a chat, such as T3 Code and Vixi, show a small branch of the map where an
  agent used or saved a memory. If nothing is saved about it, it is one line.

  ![A card in a chat: the memories that were used, at their place on the map](https://raw.githubusercontent.com/AradHajari/nightbook/main/docs/pictures/card.png)

- **On your screen** (macOS and Windows, off until you turn it on). For a few seconds, a small window in the bottom
  corner of the app your agent works in shows what it saved or used. Approve or forget it there, or go back and forth with
  the arrows. It never takes the focus, and its menu can keep it out of screenshots and shared screens.
- **Automatic approval** (off until you turn it on). Say nothing while that window shows a new memory, and it is approved. An
  agent that hears something newer can still correct such a memory, unlike one you approved yourself.

The last three are under **Settings**.

</section>

<section class="tool-part tool-benchmark">

## Benchmark

How good is the second choice, the search in past chats? 235 questions about long coding sessions, the same sessions for
every tool, one call to its search (for Nightbook with `chats: true`). Does the answer hold the evidence?

|                                             | In its first 1,000 tokens |              In the whole answer | Tokens of the whole answer |
| ------------------------------------------- | ------------------------: | -------------------------------: | -------------------------: |
| **Nightbook**                               |                   **61%** | 61%, or 77% when asked for 4,000 |              966, or 3,255 |
| Funes, as is and asked for text only        |                  54%, 56% |                     80%, **81%** |               5,336, 5,654 |
| MemPalace                                   |                       22% |                              34% |                      2,705 |
| Longhand                                    |                       22% |                              31% |                      3,285 |
| agentmemory                                 |                       19% |                              26% |                      3,777 |
| ripgrep, without a memory                   |                       10% |                              17% |                      4,000 |
| ai-memory, which answers with pages to open |                        0% |                               0% |                      1,952 |

Funes finds more when an agent reads a long answer, Nightbook when it reads a short one, though against Funes with text
only that difference is not clear. On short chats most tools are close together. We tuned Nightbook's search on
these public questions and did not tune the others, so read this with care. [The comparison](./nightbook-comparison.md) has two more
sets, where Nightbook loses, and how everything was measured.

</section>

<section class="tool-part">

## Good to know

- **Forget** hides and can be undone. **Erase** deletes the text on all your computers, and only you can do it. Before it does,
  you see which memories go along, and which still have some of the same words. A shared place that none of your computers uses any
  more keeps what lies there, encrypted: delete that by hand.
- **What only a tool printed is not in it.** In [our study](./nightbook-paper.md#5-is-what-was-said-enough) on 1,143 questions about 59
  public projects, an index of the conversation answered 37%, and one of the whole log, 16 times as large, 38%, or 39% when
  tool output got at most half of the room. The study was too small to say that nothing is lost. Where only a tool had printed
  the answer, it was 15% against 29%. An agent that may read files can still look into its own logs.
- **It cannot know what was never said.** A question about a known subject with an answer that was never given can still
  bring back passages. They are quotes, so the agent can see that they do not answer it.
- **What is new is found by its words at once, and by its meaning within a minute or so.**
- **It needs 20 to 40 MB of memory at rest** on a Mac, as Activity Monitor counts it, and 50 to 120 on Linux. While the search models work and for five minutes
  after, that is about 500 MB on a Mac and 850 on Linux, and 1.1 GB for a moment while they load. A question then typically takes
  under half a second on a MacBook Air, and the first one a little over a second. [What it costs to run](./nightbook-paper.md#8-what-it-costs-to-run)
- **A damaged memory file** is repaired with `nightbook repair`, which saves everything that can still be read.
- **Uninstall** with `nightbook uninstall`. Your memory stays in `~/.nightbook` until you delete that folder.
- The whole command line: `nightbook --help`.

</section>

<section class="tool-part">

## How it works

[Design](./nightbook-design.md) · [Sharing protocol](./nightbook-sharing.md) · [Security](./nightbook-security.md) ·
[Comparison](./nightbook-comparison.md) · [Paper](./nightbook-paper.md) · [Contributing](https://github.com/AradHajari/nightbook/blob/main/CONTRIBUTING.md)

</section>

<section class="tool-part">

## License

[MIT](https://github.com/AradHajari/nightbook/blob/main/LICENSE). The search models are [bekko-embedding-v1-a8m](https://huggingface.co/hotchpotch/bekko-embedding-v1-a8m)
and [hs-rerank-1](https://huggingface.co/hindsight-ai/hs-rerank-1), both MIT, downloaded from Hugging Face. Each release
lists the licences of what is built in, in `THIRD-PARTY.txt`.

</section>
