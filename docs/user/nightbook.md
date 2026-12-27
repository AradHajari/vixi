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

PENDING hero video

Nightbook reads the sessions your agents already keep, and gives every agent a few small tools to search them and to save
notes. One program, no account, no server, no API key. It runs on your computer, and your computers share it
end-to-end encrypted.

</header>

<section class="tool-part tool-benchmark">

## Benchmark

PENDING

</section>

<section class="tool-part tool-cards">

- **It answers, or says "Nothing relevant."** An answer is at most 1,000 tokens, quotes what was really said, and says
  who said it and when. PENDING one number.
- **It keeps what was said, not summaries.** No language model runs when something is stored, so storing is free and
  nothing is made up.
- **Small.** PENDING sessions = MB. Reasoning and tool output stay in your agents' own logs.
- **You decide what is true.** A note that an agent saves says "unconfirmed" until you approve it, and an agent cannot
  hide or replace one you approved.
- **Share it the way you like**: a private GitHub repository, Tailscale, a cloud folder, S3, or several at once. They see
  only encrypted files.
- **You see it work.** A map of your projects and notes, a card in the chat when an agent uses the memory, and a small
  window where you approve or forget what it saved.

</section>

<section class="tool-part">

## Quick start

macOS (Apple silicon) and Linux (Ubuntu 24.04, Debian 13, Fedora 40 or newer):

```sh
curl -fsSL https://raw.githubusercontent.com/AradHajari/nightbook/main/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/AradHajari/nightbook/main/install.ps1 | iex
```

This downloads one program, checks it, and runs `nightbook setup`: it asks which of your agents to connect and opens the
window. Restart those agents, and ask one "what did we work on last week?"

The first minutes, search works by words only. In the background Nightbook downloads two small models (360 MB) and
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
2. Install Nightbook on the second and paste the code the first one shows.
3. Both show the same three numbers. Say so on both.

That is all, and it works in the terminal too: `nightbook share` on the first and `nightbook join <code>` on the second.

| Way                     | Needs                                                    | Good for                                             |
| ----------------------- | -------------------------------------------------------- | ---------------------------------------------------- |
| GitHub, or any git host | `git`, a private repository; for GitHub, `gh` creates it | Computers that are not on at the same time           |
| Tailscale               | Tailscale on both                                        | Straight between computers, nothing stored elsewhere |
| A folder                | iCloud Drive, Dropbox, OneDrive, Syncthing, a disk       | People who already have one                          |
| S3                      | A bucket and a key                                       | Your own storage                                     |

Turn on several and each covers for the others. Write down the recovery key, 24 words, once: with it a new computer can
bring everything back after you lose all the others.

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

Their descriptions cost a session about 770 tokens. Nothing else is added to your prompts, except notes you approved that
hold everywhere, at most 300 tokens.

</section>

<section class="tool-part">

## What you see

- **In the chat.** Apps that can show windows in a conversation, such as T3 Code and Vixi, show a card where an agent
  found or saved something: the words, and its stars on the map.
- **On your screen** (macOS and Windows, off until you turn it on). A small window shows for a few seconds what an agent
  saved or found, in every app. Approve or forget it there. It never takes the focus.
- **Automatic approval** (off until you turn it on). Say nothing while that window shows a new note, and it is approved. An
  agent that hears something newer can still correct such a note, unlike one you approved yourself.

All three are under **Settings**.

</section>

<section class="tool-part">

## See it work

PENDING demos

</section>

<section class="tool-part">

## Good to know

- **Forget** hides and can be undone. **Erase** deletes the text on all your computers, and only you can do it.
- **It cannot know what was never said.** A question about a known subject with an answer that was never given can still
  bring back passages. They are quotes, so the agent can see that they do not answer it.
- **A new session is found by its words at once, and by its meaning within a minute or so.**
- **Uninstall** with `nightbook uninstall`. Your memory stays in `~/.nightbook` until you delete that folder.
- The whole command line: `nightbook --help`.

</section>

<section class="tool-part">

## How it works

[Design](./nightbook-design.md) · [Sharing protocol](./nightbook-sharing.md) · [Security](./nightbook-security.md) ·
[Comparison](https://github.com/AradHajari/nightbook/blob/main/docs/COMPARISON.md) · [Paper](./nightbook-paper.md) · [Contributing](https://github.com/AradHajari/nightbook/blob/main/CONTRIBUTING.md)

</section>

<section class="tool-part">

## License

[MIT](https://github.com/AradHajari/nightbook/blob/main/LICENSE). The search models are [bekko-embedding-v1-a8m](https://huggingface.co/hotchpotch/bekko-embedding-v1-a8m)
and [hs-rerank-1](https://huggingface.co/hindsight-ai/hs-rerank-1), both MIT, downloaded from Hugging Face.

</section>
