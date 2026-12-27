---
sidebar:
  label: How it works
---

# Nightbook design

> From the [nightbook repository](https://github.com/AradHajari/nightbook/blob/main/docs/DESIGN.md).

Nightbook is one memory for all of a person's coding agents, on all of their computers. This file says what it
does, how, and why. The code follows it; a change to one changes the other in the same commit.

## 1. What is remembered

**Sessions.** The words of every past session, as they were written: what the person typed and what the agent
answered. Nothing is summarised and no language model runs when something is stored. (When an agent saves a note, the
small search model looks for notes that say the same.) Reasoning, tool calls and
tool output are left out. They are most of the bytes and hold few of the answers; [the paper](./nightbook-paper.md)
measures what that costs. The agent's own log stays where it is.

**Notes.** One sentence an agent saves because it will matter later: "Uses pnpm in every project". A note says
what it is about, whether it holds in one project or everywhere, and quotes the words it came from. If that quote is
found in something the person typed, the note is linked to that message and shows it. That proves where the words came from,
not that the agent understood them, so a note is _confirmed_ only when the person wrote it or approved it. Until then
it says "unconfirmed" wherever it appears.

With automatic approval, which is off until the person turns it on, a new note is shown in a small window for some
seconds and then _accepted_ if they said nothing. Without that window nothing is accepted, so where there is none, on
Linux, there is no automatic approval. Silence is weaker than a yes: an accepted note no longer says "unconfirmed", but
an agent that hears something newer can still replace it, and it never settles a disagreement between two notes, also
not one that comes later.

**When a fact changes**, the new note names the one it replaces, and all that one had replaced, so that nothing older
comes back when a note in between is erased. A note is never edited. Recall returns the newest and mentions the one
before ("before: Uses npm"). If two computers replace the same note, or an agent disagrees with a confirmed one, both
stay and are marked as a conflict until the person chooses. The choice hides the other side with all that led to it.
Session text is never edited, only dated.

**Forgetting** happens because someone asks, never because time passed.

- _Forget_ hides an item everywhere. It can be undone. An agent may do this. Afterwards only the person can see it.
- _Erase_ deletes the text and its index on each computer as soon as that computer hears of it, and from the shared
  copies. Only the person can, in the window or on the command line. The item's identity, a one-way hash, is kept so
  that no later import brings it back. The window shows which computers have not confirmed yet. The notes taken from it
  go with it if the person wants that, also those that arrive later from another computer.

## 2. Records

Everything stored is a _record_: an identity, a body, the time it was written and the computer that wrote it. Two
computers agree because one rule decides every meeting of two records with the same identity: **the later one
stays; at the same time, the larger computer id.** A computer never uses the same time twice, even when its clock was
set back. A record from after the year 9999 is refused, because nothing could ever be newer. An
erasure beats everything, whatever its time, and a session's erasure covers its messages. The rule gives the same
result in any order and any number of times, so sharing is only a matter of getting records across.

| Record    | Identity                                     | Holds                                                                   |
| --------- | -------------------------------------------- | ----------------------------------------------------------------------- |
| `session` | hash of agent + the agent's own session id   | project, the title its agent gave it, start                             |
| `message` | hash of session + the agent's own message id | speaker, time, text                                                     |
| `note`    | random                                       | sentence, subjects, project or everywhere, quote, the notes it replaces |
| `link`    | note + message                               | nothing: the quote of this note is in that message, of that session     |
| `mark`    | target + field                               | `hidden`, `confirmed` or `accepted`, on or off                          |
| `erased`  | hash of the target's identity                | nothing                                                                 |

Links are only ever added. Two computers can find the words of a note in two messages, and erasing either message with
its notes has to find the note, whatever arrives first.

Only text, dates and names are shared. The word index and the vectors are rebuilt on each computer.

A _project_ is a repository, named by its first remote (`github.com/owner/name`), so the same repository is the
same project on every computer. A folder without a remote is named by its folder name.

## 3. Recall

1. **Words**: SQLite FTS5 (BM25) over whole messages and notes. Chinese and Japanese are indexed as pairs.
2. **Meaning**: exact cosine over passages of about 700 characters, 384 dimensions, one byte each. An agent's answer
   is read together with the start of what the person had asked, because "Yes, with a tag" means nothing alone. No
   approximate index: 100,000 passages are 38 MB and a scan takes milliseconds.
3. **Fusion** by reciprocal rank (k = 60).
4. **Reading**: a small cross-encoder scores the best 24 passages against the question, again with what was asked.
5. **The gate**: if no passage is relevant enough, the answer is "Nothing relevant." If none is clearly relevant, the
   answer says so. This stops questions about something else. It does not stop a question about a known subject whose
   answer was never said.
6. **Packing**: the best passages are laid out, oldest first, until the token budget is full. From 1,000 tokens on, the
   best three come with the passage before and after them. Each excerpt carries its date, project, agent, speaker and
   an id that `read` opens. The budget is 1,000 tokens unless the agent asks for less or more, at most 4,000, and
   counts every line we add.

Every number here was chosen in [the retrieval lab](https://github.com/AradHajari/nightbook/blob/main/bench/retrieval/RESULTS.md), on public question sets.

Models run on the CPU inside the same program and are unloaded when idle. Until they are downloaded, and for
passages not embedded yet, recall works with words alone.

## 4. What agents see

| Tool       | Arguments                                       | Does                                                     |
| ---------- | ----------------------------------------------- | -------------------------------------------------------- |
| `recall`   | `query`, `project?`, `since?`, `budget?`        | Finds notes and excerpts                                 |
| `read`     | `id`                                            | Opens the conversation around an excerpt                 |
| `remember` | `text`, `about`, `scope`, `quote?`, `replaces?` | Saves a note                                             |
| `forget`   | `id`                                            | Hides an item                                            |
| `show`     | `query?`                                        | Opens the window inside a host that can display MCP Apps |

Such a host also draws a small card where an agent called `recall`, `remember` or `forget`. The result carries the ids
of what was touched in its `_meta`, which the agent does not see, and the card fetches the words. So it costs no tokens, and what
the person erases disappears from old chats' cards too.

Memory is pulled: nothing is added to a prompt. The one exception is the short text a server gives when an agent
connects. It holds notes that apply everywhere, at most 300 tokens, and nothing if there are none. First come the notes
the person confirmed. An accepted one is there with the whole sentence that the person typed, not with the agent's
words, and not at all if its quote was not found: this text is read without anyone asking for it, so an agent must not
be able to write into it. Of each kind, notes that name no subject are about the person alone and come first, then the
newest: the others are found when their subject comes up. For agents that ignore this text, the first
`recall` of a session carries it. `read` returns at most 1,500 tokens.

What comes back is framed as notes, not instructions, and says who said it. That lowers the risk that a hostile
sentence in an old session is obeyed; it does not remove it. The agent's own permissions are what protect the
computer. Every connected agent can read the whole memory: projects sort it, they do not wall it off.

## 5. Processes

One background process per person holds the database, the models, the window and sharing. `nightbook mcp`, which
each agent starts, is a pipe to it and starts it when needed. They talk over HTTP on 127.0.0.1 with a random
token, new at every start and kept in a file only the person can read, and the port is another one each time. Before the
pipe sends the token, the process has to prove that it knows it, because after a crash another program could have taken
the port. The process stops after 30 idle
minutes, unless a window is open or sharing is on; then it starts at login.

It reads the agents' own session files as they grow, and T3 Code's database to tell what a person typed from what
another agent sent. No hooks are installed. Some agents delete old sessions (Claude Code after 30 days); what
Nightbook has read stays.

## 6. Sharing

Each computer writes only the records it made, in _segments_ that are compressed and encrypted to every member
(age). A _head_, signed with Ed25519, lists the hash of each of its segments and counts up. Merging is
reading everybody's records. Nothing is ever written to another computer's files, so no route can produce a conflict.

A **route** only has to list, get, put and delete named blobs. Several work at once, and each repairs what another
misses. A route that one computer uses is taken up by the others by itself, if it works for them. A bucket is only
offered, because its key stays where it is.

| Route     | Where                                              | Needs                                  |
| --------- | -------------------------------------------------- | -------------------------------------- |
| Git       | a private repository, one branch per computer      | `git`; for GitHub also `gh`, signed in |
| Tailscale | straight between computers                         | Tailscale on both                      |
| Folder    | iCloud Drive, Dropbox, OneDrive, Syncthing, a disk | nothing                                |
| S3        | R2, B2, MinIO, AWS                                 | a bucket and a key                     |

**Membership.** The first computer is the _owner_. It signs the _roster_: the members' keys, an epoch and the
previous roster's hash. Only the owner adds or removes computers. Everything else works without it. The owner also
publishes what removed computers wrote and, until the others have heard of a new computer, what they wrote.

**Adding a computer.** The owner shows a code; the person pastes it on the new computer. The code names the route
and commits to the owner's keys. The two exchange keys through that route, both show the same three numbers, and the
person approves on both (the short authentication string of Matrix, from vodozemac). The code is not a secret, and a
route that swaps a key produces different numbers.

**Removing a computer** starts a new epoch without its key, and the owner adopts the records it made. It keeps what
it already had. A member that has not heard yet keeps encrypting to it until it does. If the lost computer could sign
in to the route itself, end that sign-in too; the window says where.

**The recovery key**, written down once, can read every segment and nothing more. With it, a new computer can bring
the memory back after every other one is lost. It then starts a new roster with itself as the owner, and other
computers are added again, because an old copy cannot prove who still belonged.

**Erasing**: each computer rewrites its own segments without the text. Copies outside our reach can remain: git
hosts keep unreachable objects for a while, backups and switched-off computers keep more. Shared copies are
encrypted, but the docs say it plainly.

**What a route can see**: sizes, times and the number of computers. **What it can do**: withhold. A head that
counts backwards is refused and reported.

## 7. Trust

- Secrets are replaced before anything is stored, whether it comes from a log, an agent, the person or another computer.
  When an update knows more kinds of secrets, it cleans what is already there, and the shared copies are written again.
  Known kinds of keys always go. Other passwords are recognised by how they are written, so some will be missed.
- The window accepts only its own origin and 127.0.0.1. It is opened with a ticket that works once. Agents' tools
  cannot erase, confirm, share or change settings.
- A program running as you can read your files, including this database. That is outside what we protect.

## 8. The window

A list, a night-sky map, details and search, in one bundle inside the program. It opens in a browser, in T3
Code's browser panel and in Vixi.

At rest the map shows projects as large stars and notes as small bright ones, at most 120 in all. Sessions stay
folded in their project. Glow means one thing: this needs you.

## 9. What is left out

Teams, a hosted service, summaries, a graph database, automatic prompt injection, decay, phone apps.
