---
sidebar:
  label: Guide
mode: wide
---

# Vixi Memory

<header class="tool-hero">

**Open-source memory, shared across your AI providers and devices.** Tell Claude something once, and Codex and Gemini know
it too, also on your other computer.

<p class="tool-actions"><a href="https://github.com/AradHajari/vixi-memory">Read the code</a><a href="#quick-start">Install it</a><a href="https://tavix.dev/memory">Try the map</a></p>

> You tell Claude: _I'm vegetarian. Remember that._<br>
> You ask Codex, on another computer: _What should I cook tonight?_

It works with the desktop apps of **ChatGPT and Claude**, with **Codex, Claude Code, Gemini CLI, Cursor, T3 Code** and
[others](#quick-start), on computers with **macOS, Windows or Linux**. In T3 Code, all the AI apps that it runs share the
memory, and with Claude and Codex the map shows right in the chat. Free, and without an account.

</header>

<section class="tool-part tool-cards">

![One map: you in the middle, sections, topics, and a memory at each tip](https://raw.githubusercontent.com/AradHajari/vixi-memory/main/docs/pictures/map.png)

This is the map of what your AI knows about you. From you in the middle grow sections such as _Me_, _Taste_ and _Projects_, then
topics, and at the tips the memories: each a few words, and the sentence behind them. What is used shines, and what is not fades.

- **Open source.** One program under the MIT license. No server, no API key.
- **Shared across your AI providers.** The apps of Anthropic, OpenAI, Google and others use the same memory.
- **Shared across your devices.** Over GitHub, Tailscale, a cloud folder, S3, or several at once.
- **You see all of it, and you decide what is true.** Read, edit, move or forget anything. What an AI saved has a hollow dot
  until you say yes, and whatever an AI changes, one Undo takes it back.
- **Private.** It is on your own computers, and end-to-end encrypted between them. When an AI app looks something up, it gets
  16 memories or more, and most of them may not matter for it. They go to its provider, like the rest of your chat.
- **It finds what matters, also if you don't name it.** Ask "What should I cook tonight?", and your AI learns that you are
  vegetarian. In a test with two made-up people, the searches that Claude wrote found 9 of 10 memories that mattered
  ([how](https://github.com/AradHajari/vixi-memory/blob/main/bench/retrieval/RESULTS.md#10-what-matters-without-being-asked-for)).
- **Few tokens.** An answer from your memories takes about 450 tokens and a third of a second.

If nothing is saved about a question, your AI can still search your past chats. Those are not on the map, but in the settings,
where you can erase them.

</section>

<section class="tool-part">

## In less than two minutes

<video data-demo controls muted playsinline preload="none" width="1440" height="900" poster="https://tavix.dev/vixi-memory/posters/one-map-1440.webp?v=1f8d216b" src="https://tavix.dev/vixi-memory/one-map.mp4?v=1f8d216b" aria-label="A memory is saved, found and changed on one map, then Claude tidies up, and a second computer has all of it too"><a href="https://tavix.dev/memory">A memory is saved, found and changed on one map, then Claude tidies up, and a second computer has all of it too</a></video>

<sub>Played by Claude Opus 5.6 and GPT-6.3. Both computers were played on one Mac, sharing through a folder.
[Video](https://github.com/AradHajari/vixi-memory/blob/main/films/out/one-map.mp4), [how it was made](https://github.com/AradHajari/vixi-memory/blob/main/films/README.md)</sub>

</section>

<section class="tool-part">

## Quick start

macOS (Apple silicon, not Intel) and Linux (Ubuntu 24.04, Debian 13, Fedora 40 or newer), in a terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/AradHajari/vixi-memory/main/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/AradHajari/vixi-memory/main/install.ps1 | iex
```

This downloads one program, checks it, and asks which of your AI apps to connect and, on macOS and Windows, whether you want the
small window described below. Then it opens the map. Restart those apps. To update, run the same line again, and restart them too.

To see that it works, tell one app "I'm vegetarian. Remember that.", and ask another one "What should I cook tonight?"

| AI app                                                                                                             |     Shares the memory      | Its past chats can be searched |
| ------------------------------------------------------------------------------------------------------------------ | :------------------------: | :----------------------------: |
| Claude Code, Gemini CLI, Antigravity, OpenCode, Pi                                                                 |             ✓              |               ✓                |
| Codex, and with it the ChatGPT desktop app, which [shares its settings](https://learn.chatgpt.com/docs/extend/mcp) |             ✓              |               ✓                |
| Claude Desktop, Cursor                                                                                             |             ✓              |               –                |
| T3 Code                                                                                                            | ✓ through the apps it runs |   ✓ through the apps it runs   |
| Any other app that can start an MCP server                                                                         |     `vixi-memory mcp`      |               –                |

An app you connect can search the whole memory, and its past chats are read if they can be. If you do not connect one, the setup asks
whether to read its past chats all the same. Your AI can also install it for you: the same line, and then `vixi-memory setup --yes`, which connects every app it finds. If
Antigravity inside T3 Code does not have it then, add it in T3 Code under **Settings → Tools**.

At first, search works by words only. It also understands meaning once two small models (325 MB) are downloaded and your past
chats are read.

</section>

<section class="tool-part">

## Two computers

1. On the first, open **Settings → Computers** and pick a way to share.
2. Install Vixi Memory on the second, choose **I have a code**, and paste the one that the first shows.
3. Both show the same three numbers. Say so on both.

In the terminal it is `vixi-memory share` on the first and `vixi-memory join <code>` on the second. Both need version 0.3 or
newer. Update all of them to 0.4: older ones do not fully know what an AI merged.

| Way                     | Needs                                                    | Good for                                             |
| ----------------------- | -------------------------------------------------------- | ---------------------------------------------------- |
| GitHub, or any git host | `git`, a private repository; for GitHub, `gh` creates it | Computers that are not on at the same time           |
| Tailscale               | Tailscale on both                                        | Straight between computers, nothing stored elsewhere |
| A folder                | iCloud Drive, Dropbox, OneDrive, Syncthing, a disk       | People who already have one                          |
| S3                      | A bucket and its key, entered in the window              | Your own storage                                     |

While you work, a memory is on the other computer within about a minute over GitHub, and within about 20 seconds over Tailscale
([measured](https://github.com/AradHajari/vixi-memory/blob/main/bench/sharing/RESULTS.md#between-two-real-computers)).

Write down the 24 recovery words, which **Settings → Computers** shows: with them a new computer brings everything back after you
lose all the others. Tailscale alone keeps no copy, so there one of your computers has to be left.

</section>

<section class="tool-part">

## What your AI gets

| Tool        | What it does                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| `recall`    | Finds memories that answer, and the nearest others. Only if none fits, or with `chats: true`, what was said in past chats |
| `remember`  | Saves one sentence with a title and its place on the map, or moves one                                                    |
| `forget`    | Hides something. You can bring it back                                                                                    |
| `rearrange` | Merges, splits, moves or renames many at once. You see what it did, and one Undo takes it back                            |
| `read`      | Opens one of them, with your words that it comes from, or a whole topic                                                   |
| `show`      | Shows you the map: in the chat where that works, or in your browser                                                       |

Each chat begins with an outline of your map and the memories that matter most there, in at most 400 tokens. With the
descriptions of the tools that is about 1,300. Nothing else is added to your prompts.

What no AI may ever miss, such as an allergy, belongs in _Me › Must know_. What you approved there, or said in your own words, comes
with every answer, up to 12 memories.

</section>

<section class="tool-part">

## What you see

- **The map**, with `vixi-memory open`. Zoom in and the memories say what they are called. There is a list, too.
- **In the chat.** Where a chat can show windows, you see a small branch of the map when your AI used, saved, changed or removed a
  memory. A change has two buttons: **Undo**, and **View map**, which opens the map right there, before and after. They also work
  in an old chat. In T3 Code and [Vixi](https://tavix.dev), a desktop app like it, that works with Claude and Codex. Ask "Show me my
  memory" for the whole map. An app that cannot show it opens it in your browser.

  ![A card in a chat: Claude changed four memories. One is now in Must know, two became one, one was removed. Below are Undo and View map](https://raw.githubusercontent.com/AradHajari/vixi-memory/main/docs/pictures/card.png)

- **On your screen** (macOS and Windows). For a few seconds, a small window in the bottom corner of the app your AI works in
  shows the same, with the same buttons. It never takes the focus, and its menu can keep it out of
  screenshots and shared screens.
- **Automatic approval.** Say nothing while that window shows a new memory, and it is approved.
- **Checkpoints.** What you undid is not lost: a single memory is under **Settings → Forgotten**, and before each larger
  change, also by an undo, the map is kept as it was. Go back with **Settings → Checkpoints** or
  `vixi-memory checkpoints`.

The small window and automatic approval are off until you turn them on under **Settings**.

</section>

<section class="tool-part tool-benchmark">

## Benchmark

How good is the search in past chats, for when nothing was saved? 235 questions about long coding sessions, the same sessions for
every tool, one call to its search (for Vixi Memory with `chats: true`). Does the answer hold the evidence?

|                                             | In its first 1,000 tokens |              In the whole answer | Tokens of the whole answer |
| ------------------------------------------- | ------------------------: | -------------------------------: | -------------------------: |
| **Vixi Memory**                             |                   **61%** | 61%, or 77% when asked for 4,000 |              966, or 3,255 |
| Funes, as is and asked for text only        |                  54%, 56% |                     80%, **81%** |               5,336, 5,654 |
| MemPalace                                   |                       22% |                              34% |                      2,705 |
| Longhand                                    |                       22% |                              31% |                      3,285 |
| agentmemory                                 |                       19% |                              26% |                      3,777 |
| ripgrep, without a memory                   |                       10% |                              17% |                      4,000 |
| ai-memory, which answers with pages to open |                        0% |                               0% |                      1,952 |

Funes finds more when an AI reads a long answer, Vixi Memory when it reads a short one, though against Funes with text
only that difference is not clear. On short chats most tools are close together. We tuned the search of Vixi Memory on
these public questions and did not tune the others, so read this with care. [The comparison](./vixi-memory-comparison.md) has two more
sets, where Vixi Memory loses, and how everything was measured.

</section>

<section class="tool-part">

## Good to know

- **Not on websites and phones.** It works with apps that can start a program on your computer (MCP). The ChatGPT, Claude and
  Gemini websites and phone apps cannot.
- **Forget** hides and can be undone. **Erase** deletes the text on all your computers, and only you can do it. Before that,
  you see which memories go along. A shared place that none of your computers uses any more keeps what lies there, encrypted:
  delete that by hand.
- **What only a tool printed is not in it.** In [our study](./vixi-memory-paper.md#5-is-what-was-said-enough) on 1,143 questions about the
  coding sessions of 59 public projects, an index of the conversation answered 37%, and one of the whole log, 16 times as large,
  38%, or 39% when tool output got at most half of the room. The study was too small to say that nothing is lost. Where only a tool
  had printed the answer, it was 15% against 29%. An AI that may read files can still look into its own logs.
- **It cannot know what was never said.** A question about a known subject with an answer that was never given can still
  bring back passages. They are quotes, so your AI can see that.
- **What is new is found by its words at once, and by its meaning within a minute or so.**
- **It needs 20 to 40 MB of memory at rest** on a Mac, as Activity Monitor counts it, and 50 to 120 on Linux. While the search
  models work and for five minutes after, that is about 500 MB on a Mac and 850 on Linux, and 1.1 GB for a moment while they load. A
  question then typically takes under half a second on a MacBook Air, and the first one a little over a second.
  [What it costs to run](./vixi-memory-paper.md#8-what-it-costs-to-run)
- **A damaged memory file** is repaired with `vixi-memory repair`, which saves everything that can still be read.
- **Uninstall** with `vixi-memory uninstall`. Your memory stays in `~/.vixi/memory` until you delete that folder.
- **Until 0.2 it was called Nightbook.** Updating takes everything over. On Windows such a memory stays in its folder,
  `.nightbook` in your user folder.
- The whole command line: `vixi-memory --help`.

</section>

<section class="tool-part">

## How it works

[Design](./vixi-memory-design.md) · [Sharing protocol](./vixi-memory-sharing.md) · [Security](./vixi-memory-security.md) ·
[Comparison](./vixi-memory-comparison.md) · [Paper](./vixi-memory-paper.md) · [Contributing](https://github.com/AradHajari/vixi-memory/blob/main/CONTRIBUTING.md)

</section>

<section class="tool-part">

## License

[MIT](https://github.com/AradHajari/vixi-memory/blob/main/LICENSE). The search models are [bekko-embedding-v1-a8m](https://huggingface.co/hotchpotch/bekko-embedding-v1-a8m)
and [hs-rerank-1](https://huggingface.co/hindsight-ai/hs-rerank-1), both MIT, downloaded from Hugging Face. Each release
lists the licences of what is built in, in `THIRD-PARTY.txt`.

</section>
