---
sidebar:
  label: Guide
mode: wide
---

# Nightbook

<header class="tool-hero">

**One memory for all your coding agents, on all your computers.** What you told Claude Code yesterday, Codex knows
today, also on your other machine.

<p class="tool-actions"><a href="https://github.com/AradHajari/nightbook">Read the code</a><a href="#quick-start">Install it</a><a href="https://tavix.dev/memory">Watch the demos</a></p>

</header>

<section class="tool-part tool-benchmark">

## Benchmark

235 questions about long coding sessions, the same sessions for every tool, one call to its search as an agent would make it. Does the
answer hold the evidence?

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

<section class="tool-part tool-cards">

<video data-demo controls muted playsinline preload="none" width="1440" height="900" poster="https://tavix.dev/nightbook/posters/tell-one-ask-another-1440.webp?v=3c726ac8" src="https://tavix.dev/nightbook/tell-one-ask-another.mp4?v=3c726ac8" aria-label="Tell Claude Code once, and Codex knows it"><a href="https://tavix.dev/memory">Tell Claude Code once, and Codex knows it</a></video>

<sub>Played by Claude Opus 5.6 and GPT-6.3. [Video](https://github.com/AradHajari/nightbook/blob/main/films/out/tell-one-ask-another.mp4)</sub>

Nightbook reads the sessions your agents already keep, and gives every agent a few small tools to search them and to save
notes. One program, no account, no server, no API key. It runs on your computer, and your computers share it
end-to-end encrypted.

- **Short answers that quote.** About 1,000 tokens of what was really said, with who said it and when. Asked about
  something that never came up, it says "Nothing relevant" or warns that the matches are weak, in 96 of 100 cases.
  [How it compares](#benchmark).
- **It keeps what was said, not summaries.** No language model runs when something is stored, so storing is free and
  nothing is made up.
- **Small.** 10,000 messages take about 30 MB on your disk. Reasoning and tool output stay in your agents' own logs.
- **You decide what is true.** A note that an agent saves says "unconfirmed" until you approve it, and an agent cannot
  hide or replace one you approved.
- **Share it the way you like.** A private GitHub repository, Tailscale, a cloud folder, S3, or several at once. They see
  only encrypted files.
- **You see it work.** A map of your projects and notes, a card in the chat when an agent uses the memory, and a small
  window where you approve or forget what it saved.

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

To see that it works, run `nightbook status`: it says how many conversations were read. Then ask an agent about something you remember from an
old chat, in a word or two that only that chat had. No old chats yet? Tell one agent "We never release on a Friday. Remember that.", and
ask another one, in the same folder, whether you can release this Friday.

An agent can install it for you too: the same line, and then `nightbook setup --yes`, which connects every agent it finds
without asking. An agent you connect can search the whole memory, and its past conversations are read into it. For one that you do not
connect, the setup asks.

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

<video data-demo controls muted playsinline preload="none" width="1440" height="900" poster="https://tavix.dev/nightbook/posters/two-computers-1440.webp?v=fbe8c80e" src="https://tavix.dev/nightbook/two-computers.mp4?v=fbe8c80e" aria-label="A second computer joins with a code and knows the same"><a href="https://tavix.dev/memory">A second computer joins with a code and knows the same</a></video>

<sub>Played by Claude Opus 5.6. Both computers were played on one Mac, sharing through a folder.
[Video](https://github.com/AradHajari/nightbook/blob/main/films/out/two-computers.mp4)</sub>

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

| Tool       | What it does                                                            |
| ---------- | ----------------------------------------------------------------------- |
| `recall`   | Finds notes and passages, within a number of tokens                     |
| `read`     | Opens the conversation around one of them                               |
| `remember` | Saves one sentence, with the words of yours that it comes from          |
| `forget`   | Hides something. You can bring it back                                  |
| `show`     | Shows you the window, inside the chat in apps that can, such as T3 Code |

Their descriptions cost a session about 640 tokens. Nothing else is added to your prompts, except notes you approved that
hold everywhere, up to about 300 tokens.

</section>

<section class="tool-part">

## What you see

- **In the chat.** Apps that can show windows in a conversation, such as T3 Code and Vixi, show a card where an agent
  found or saved something: the words, and its stars on the map, each with its name. A new card goes through them once
  by itself, and its arrows lead to up to 500 others in the project. In Vixi you approve there too. Other apps cannot tell
  your click from an agent's, so there you approve in the window, which `nightbook open` opens.
- **On your screen** (macOS and Windows, off until you turn it on). For a few seconds, a small window in the bottom
  corner of the app your agent works in shows what it saved or found, one note after the other, and what is near it.
  Approve or forget it there, or go back and forth with the arrows. It never takes the focus, and its menu can keep it
  out of screenshots and shared screens.
- **Automatic approval** (off until you turn it on). Say nothing while that window shows a new note, and it is approved. An
  agent that hears something newer can still correct such a note, unlike one you approved yourself.

All three are under **Settings**.

</section>

<section class="tool-part">

## See it work

**All of it in one film**, in six short chapters, from the installing to the second computer

<video data-demo controls muted playsinline preload="none" width="1440" height="900" poster="https://tavix.dev/nightbook/posters/whole-story-1440.webp?v=49612ec6" src="https://tavix.dev/nightbook/whole-story.mp4?v=49612ec6" aria-label="Nightbook from the first line to two computers"><a href="https://tavix.dev/memory">Nightbook from the first line to two computers</a></video>

**A fact changes, and the old one stays readable**

<video data-demo controls muted playsinline preload="none" width="1440" height="900" poster="https://tavix.dev/nightbook/posters/a-fact-changes-1440.webp?v=f228e88f" src="https://tavix.dev/nightbook/a-fact-changes.mp4?v=f228e88f" aria-label="Delivery moves from Tuesday to Thursday"><a href="https://tavix.dev/memory">Delivery moves from Tuesday to Thursday</a></video>

**A new note shows itself for a few seconds, and is approved if you say nothing**

<video data-demo controls muted playsinline preload="none" width="1440" height="900" poster="https://tavix.dev/nightbook/posters/approves-itself-1440.webp?v=eebea66d" src="https://tavix.dev/nightbook/approves-itself.mp4?v=eebea66d" aria-label="The small window in the corner of the editor"><a href="https://tavix.dev/memory">The small window in the corner of the editor</a></video>

**The window: every note, and the conversation it comes from**

<video data-demo controls muted playsinline preload="none" width="1440" height="900" poster="https://tavix.dev/nightbook/posters/the-window-1440.webp?v=3a9c1022" src="https://tavix.dev/nightbook/the-window.mp4?v=3a9c1022" aria-label="A new note is approved, a search, and where a note comes from"><a href="https://tavix.dev/memory">A new note is approved, a search, and where a note comes from</a></video>

More: [setup](https://github.com/AradHajari/nightbook/blob/main/films/out/setup.mp4) · [undo what was approved by itself](https://github.com/AradHajari/nightbook/blob/main/films/out/undo.mp4) ·
[what an agent found](https://github.com/AradHajari/nightbook/blob/main/films/out/finds.mp4)

<sub>Click a film for the video. Played by Claude Opus 5.6, and in the long one GPT-6.3 too, in a made-up shop.
[How they are made](https://github.com/AradHajari/nightbook/blob/main/films/README.md)</sub>

</section>

<section class="tool-part">

## Good to know

- **Forget** hides and can be undone. **Erase** deletes the text on all your computers, and only you can do it. Before it does,
  you see which notes go along, and which still have some of the same words. A shared place that none of your computers uses any
  more keeps what lies there, encrypted: delete that by hand.
- **What only a tool printed is not in it.** In [our study](./nightbook-paper.md#5-is-what-was-said-enough) on 1,143 questions about 59
  public projects, an index of the conversation answered 37%, and one of the whole log, 16 times as large, 38%, or 39% when
  tool output got at most half of the room. The study was too small to say that nothing is lost. Where only a tool had printed
  the answer, it was 15% against 29%. An agent that may read files can still look into its own logs.
- **It cannot know what was never said.** A question about a known subject with an answer that was never given can still
  bring back passages. They are quotes, so the agent can see that they do not answer it.
- **A new session is found by its words at once, and by its meaning within a minute or so.**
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
