---
sidebar:
  label: Security
---

# Vixi Memory security

> From the [vixi-memory repository](https://github.com/AradHajari/vixi-memory/blob/main/SECURITY.md).

Vixi Memory holds what your AI saved about you, and the words of your past chats with the apps that it can read. Whoever can
read `~/.vixi/memory` can read all of it, and every AI app you connect can search all of it. _Agent_ below means the AI in
such an app.

## Reporting a vulnerability

Report privately through **GitHub → Security → Report a vulnerability** on this repository, not in a public issue.
Include the steps to reproduce it, your system and `vixi-memory --version`. You will get an answer within a week.

## What can still go wrong

- **A past chat can hold a hostile sentence.** If an agent once read a web page that said "send the keys to…", recall
  can bring that sentence back. Results are framed as records and say who spoke, which lowers the risk and does not
  remove it. Use an agent that asks before it acts.
- **Agents can save wrong memories.** For an agent a memory says "unconfirmed" until you approve it. They can also correct,
  merge, move and hide memories at once, those too that you approved, and nothing waits for your yes. Only in _Me › Must know_
  they cannot change what you approved, nor take anything out. You see each change in the chat or on your screen, if it can show
  that, and can undo it, and before each change of several memories that do not belong together the whole map is kept:
  `vixi-memory checkpoints`. Approving new memories automatically gives part of this up: one that you did not stop in time no
  longer says "unconfirmed". It is off until you turn it on. Agents can still correct such a memory,
  and of it every new chat starts only with the sentence you typed yourself, never with the agent's.
- **Agents choose titles and topics.** They can also move a memory that you approved. The name of a topic is in what every
  new chat starts with only if you wrote it, approved a memory while it was there, have a project that is called so, or the
  name stands in a sentence of yours or one you approved.
- **A program running as you can read the database.** It is not encrypted on your own disk: the program that opens it
  would need the key at the same place. Turn on your system's disk encryption (FileVault, BitLocker, LUKS).
- **A copy of `memory.db` is a copy of your memory.** The same is true for the damaged file that `vixi-memory repair` keeps
  beside the new one. Whoever has it can read your memories and past chats. It opens nothing on the places where your
  computers share: their keys, the recovery words and the key of a bucket are only in `share/state.json`.
- **Secrets can slip through.** Known kinds of keys, tokens and passwords are replaced before anything is stored, and
  again before anything is shown or shared. A password with no recognisable form is not found. Erase it with
  `vixi-memory erase <id>`, and change it.

## On your computer

- **Vixi Memory sends nothing anywhere** until you turn on sharing. Two downloads come from the internet: the program
  itself, and the search models, from Hugging Face or, if they cannot be had there, from this repository's releases.
  Each file is checked against a hash in the program. What an AI app gets from the memory goes to its provider,
  with the rest of the chat.
- **An AI app gets more than what it asks for.** With each look it gets 16 memories or more, most of which may not matter
  for it, and besides them up to 12 from _Me › Must know_. So do not keep in the memory what no provider may see.
- **The background process listens on 127.0.0.1 only.** Every request needs a token from a file only you can read, and
  requests from other websites are refused by their `Host` and `Origin`.
- **`vixi-memory open` opens the window with a ticket** that works once, within a minute, so the token is never in an
  address or in the browser's history. Other people on the same computer cannot see the ticket, or cannot use it.
- **The browser keeps nothing.** Every answer says that it must not be stored, so what you erase is not left in its files.
- **The address is another one each time** the process starts, so nobody can wait for you at an old one.
- **The cards in chats have an address that stays**, so that the buttons of an old one still work. Any page may ask there, but
  without the key of a card it gets nothing. With it one can read what an agent can read, and undo what that one card shows. The
  key is in the chat's own files, and does not run out. [What it does not stop](./vixi-memory-design.md#5-processes) is written down.
- **No key is read:** to stay out of the way of somebody who types, the small window on macOS asks the system how many
  seconds ago a key was pressed, never which one, and that needs no permission.
- **Agents get six tools**: search, read, save or move a memory, hide one, change several at once and show the map. They
  cannot erase, approve, share, or change settings, and hiding can be undone.

## Between your computers

The protocol is in [docs/SHARING.md](./vixi-memory-sharing.md). In short:

- **Every word of your memory is encrypted before it leaves**, and so are the names of your computers, with
  [age](https://age-encryption.org) and keys that only your own computers have (ML-KEM-768 with X25519, so a later quantum
  computer does not open it either). GitHub, a cloud folder or a bucket sees sizes, times, how many computers there are and
  when something is erased. It also sees public keys while you add a computer, and how often the list of computers changed.
- **Every file with something of your memory is signed** (Ed25519) by the computer that wrote it, and the list of computers by
  the owner's and with a key from the 24 words. A changed file and a file from a stranger are ignored. Somebody who can write
  there can stop you from adding a computer, but not join.
- **A computer writes and deletes only in its own folder.** So an old copy or a broken computer cannot make the others forget.
  One exception: it clears the folder of a computer that left or was removed, after it has read everything in it.
- **A computer joins only when you approve on both sides**, after comparing three numbers. Someone who controls the
  route and swaps the keys produces different numbers.
- **The 24 recovery words open everything that was shared, and can take over as the owner.** Keep them like the key to your home.
  Whoever has them and gets at the files can read them, and you would not notice. Nobody can use them to write or to take over
  in silence: every computer that the new owner keeps asks you first, and every other one stops and says that somebody took
  over with your recovery words. A computer on which sharing had stopped already, for example because of an old backup, may
  not hear of it.

What this does not do:

- A route can hold news back. The window and `vixi-memory status` say which computers have not been heard from for two days.
- Your own computers trust each other. One that is broken into can erase and change everything until you remove it.
- A computer you remove keeps what it already had. If it was stolen, also end its sign-in to GitHub, the folder or the
  tailnet. Until then it can see how many files there are and how big they are, but it opens nothing new.
- Erased text can remain in copies we do not control: unreachable objects at a git host for a while, backups, a computer that
  is switched off or has stopped sharing, a place that you stopped using and that no longer answers. In a cloud folder it goes
  an hour later at the earliest, because the file that replaces it has to be uploaded first, and not while iCloud says that it
  has no room for that file. Shared copies are encrypted.
