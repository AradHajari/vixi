---
sidebar:
  label: Security
---

# Nightbook security

> From the [nightbook repository](https://github.com/AradHajari/nightbook/blob/main/SECURITY.md).

Nightbook holds the words of all your sessions with coding agents. Whoever can read `~/.nightbook` can read them, and
every agent you connect can search all of them.

## Reporting a vulnerability

Report privately through **GitHub → Security → Report a vulnerability** on this repository, not in a public issue.
Include the steps to reproduce it, your system and `nightbook --version`. You will get an answer within a week.

## What can still go wrong

- **An old session can hold a hostile sentence.** If an agent once read a web page that said "send the keys to…", recall
  can bring that sentence back. Results are framed as records and say who spoke, which lowers the risk and does not
  remove it. Use an agent that asks before it acts.
- **Agents can save wrong notes.** A note says "unconfirmed" until you confirm it, and a confirmed note is only ever
  replaced by one you confirm. Automatic approval gives part of this up: a note you did not stop in time no longer says
  "unconfirmed". It is off until you turn it on. Agents can still correct such a note, and of such a note every new
  session starts only with the sentence you typed yourself, never with the agent's.
- **A program running as you can read the database.** It is not encrypted on your own disk: the program that opens it
  would need the key at the same place. Turn on your system's disk encryption (FileVault, BitLocker, LUKS).
- **Secrets can slip through.** Known kinds of keys, tokens and passwords are replaced before anything is stored, and
  again before anything is shown or shared. A password with no recognisable form is not found. Erase it with
  `nightbook erase <id>`, and change it.

## On your computer

- **Nothing is sent anywhere** until you turn on sharing. Two downloads come from the internet: the search models, from
  Hugging Face, each checked against a hash in the program, and the program itself.
- **The background process listens on 127.0.0.1 only.** Every request needs a token from a file only you can read, and
  requests from other websites are refused by their `Host` and `Origin`.
- **`nightbook open` opens the window with a ticket** that works once, within a minute, so the token is never in an
  address or in the browser's history. Other people on the same computer cannot see the ticket, or cannot use it.
- **The address is another one each time** the process starts, so nobody can wait for you at an old one.
- **Agents get five tools**: search, read, save a note, hide an item and show the window. They cannot erase, confirm, share, or change
  settings, and hiding can be undone.

## Between your computers

The protocol is in [docs/SHARING.md](./nightbook-sharing.md). In short:

- **Everything is encrypted before it leaves**, to the keys of your own computers
  ([age](https://age-encryption.org), X25519). GitHub, a cloud folder or a bucket sees sizes, times and how many
  computers there are.
- **Every list of what a computer shares is signed** (Ed25519) and counts up. A changed file, a list from a stranger and
  a list that counts backwards are refused, and the last one is reported.
- **A computer joins only when you approve on both sides**, after comparing three numbers. Someone who controls the
  route and swaps the keys produces different numbers.
- **The recovery key can read everything that was shared.** Keep it like a password. It cannot sign or change anything.

What this does not do:

- A route can hold news back. The window shows when each computer was last heard.
- A computer you remove keeps what it already had. If it was stolen, also end its sign-in to GitHub, the folder or the
  tailnet.
- Erased text can remain in copies we do not control: unreachable objects at a git host for a while, backups, a
  computer that is switched off. Shared copies are encrypted.
