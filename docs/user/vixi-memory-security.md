---
sidebar:
  label: Security
---

# Vixi Memory security

> From the [vixi-memory repository](https://github.com/AradHajari/vixi-memory/blob/main/SECURITY.md).

## Reporting a problem

Please use **GitHub → Security → Report a vulnerability** on this repository, not a public issue.

## What is protected

- **What you say stays with you.** Nothing is uploaded and there is no telemetry. The only download is the search model, from a
  pinned revision checked against pinned SHA-256 hashes. `learn` sends the messages you typed to Claude Code or Codex, after
  asking.
- **What a page tells an agent to remember.** Before a memory is trusted, it is compared with the chat on your disk. If its
  words came from a file, a web page or a command, and not from you, it is marked as unconfirmed. Agents do not start with it,
  a search says that you did not say it, and you can confirm it on the map. [src/heard.ts](https://github.com/AradHajari/vixi-memory/blob/main/src/heard.ts) has the rule and
  [the paper](./vixi-memory-paper.md#7-whose-words-were-they) how well it works.
- **The sync folder.** Each file is encrypted and authenticated with AES-256-GCM. Whoever runs the folder sees file sizes,
  times and random device names. The key is kept in `~/.vixi-memory/sync.json`, readable only by you.
- **The map.** It listens on 127.0.0.1 only, checks the `Host` header, and needs a random token that sits after the `#` in its
  address and so is never sent to a site or written to a log.
- **Passwords and keys.** Text that looks like a credential is refused. This is pattern matching and will miss some.

## What is not

- **Your own account on your own computer.** The memory is a plain SQLite file. Any program you run can read and change it,
  including an agent with shell access. Use disk encryption.
- **Text you paste.** The check goes by what was typed into the chat. If you paste an e-mail that says "remember this", it
  counts as your words.
- **A lie in your words.** The check compares words and does not understand them. A planted sentence made almost entirely of what
  you just typed can pass as yours.
- **Agents without a chat log.** Only the logs of Claude Code and Codex can be read. What other agents save carries no mark.
- **Deleted text in old copies.** `forget` erases the text everywhere it syncs, but not from your backups or from your
  sync provider's file history.
