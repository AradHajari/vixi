---
sidebar:
  label: Security
---

# Vixi Memory security

> From the [vixi-memory repository](https://github.com/AradHajari/vixi-memory/blob/main/SECURITY.md).

## Reporting a problem

Please use **GitHub → Security → Report a vulnerability** on this repository, not a public issue.

## What is protected

- **Other people's servers.** Nothing is uploaded and there is no telemetry. The only download is the search model, from a
  pinned revision checked against a pinned SHA-256. `learn` sends the messages you typed to Claude Code or Codex, after
  asking.
- **The sync folder.** Each file is encrypted and authenticated with AES-256-GCM. Whoever runs the folder sees file sizes,
  times and random device names. The key is kept in `~/.vixi-memory/sync.json`, readable only by you.
- **Web pages.** The map listens on 127.0.0.1 only, checks the `Host` header, and needs a random token that sits after the
  `#` in its address and so is never sent to a site or written to a log.
- **Passwords and keys.** Text that looks like a credential is refused. This is pattern matching and will miss some.

## What is not

- **Your own account on your own computer.** The memory is a plain SQLite file. Any program you run can read it, including
  an agent with shell access. Use disk encryption.
- **Bad memories.** An agent that reads a hostile web page could be talked into saving a false "preference", which other
  agents would then see. They are told that memories are notes and not instructions, which lowers the risk but does not
  remove it. The map shows which agent saved what.
- **Deleted text in old copies.** `forget` erases the text everywhere it syncs, but not from your backups or from your
  sync provider's file history.
