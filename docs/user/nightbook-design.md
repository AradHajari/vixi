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
stays; at the same time, the larger computer id.** What a computer changes always gets a later time than it had, even
when the clock was set back. If the last time it used is more than a day ahead, the clock was wrong and that time no
longer counts, so that one wrong date does not put everything it writes from then on into the future.

A record from after the year 9999 is refused, because nothing could ever be newer. The clocks of our computers end a day
before that, so only a forged record can come so close that nothing newer fits. Changing that thing is an error, and
erasing it works: an erasure beats everything, whatever its time, and a session's erasure covers its messages.

The rule gives the same result in any order and any number of times, so sharing is only a matter of getting records
across.

| Record    | Identity                                                                               | Holds                                                                   |
| --------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `session` | hash of agent + the agent's own session id                                             | project, the title its agent gave it, start                             |
| `message` | hash of session + the agent's own message id, or speaker, time and text if it has none | speaker, time, text                                                     |
| `note`    | random                                                                                 | sentence, subjects, project or everywhere, quote, the notes it replaces |
| `link`    | note + message                                                                         | nothing: the quote of this note is in that message, of that session     |
| `mark`    | target + field                                                                         | `hidden`, `confirmed` or `accepted`, on or off                          |
| `erased`  | hash of the target's identity                                                          | nothing                                                                 |

Links are only ever added. Two computers can find the words of a note in two messages, and erasing either message with
its notes has to find the note, whatever arrives first.

Only text, dates and names are shared. The word index and the vectors are rebuilt on each computer.

A _project_ is a repository, named by its first remote (`github.com/owner/name`), so the same repository is the
same project on every computer. The name is in lower case, however the remote is written. A remote that is a folder on
this computer does not count. A folder without a remote is named by its folder name. The home folder, temporary folders
and the folders that agents make for a single chat are "no project".

A session that was forked repeats the messages before it. They belong to the session they were first written in, and
the original always wins over a copy.

## 3. Recall

1. **Words**: SQLite FTS5 (BM25) over whole messages and notes. Chinese and Japanese are indexed as pairs.
2. **Meaning**: exact cosine over passages of about 700 characters, 384 dimensions, one byte each. An agent's answer
   is read together with the start of what the person had typed last, because "Yes, with a tag" means nothing alone, and
   a note together with its subjects. No approximate index: 100,000 passages are 38 MB and a scan takes milliseconds.
3. **Fusion** by reciprocal rank (k = 60).
4. **Reading**: a small cross-encoder scores the best 24 passages against the question, again with what was asked.
5. **The gate**: every passage that is relevant enough is shown, and the best three of those a little below, because a rule
   that was said in passing scores low when somebody asks for it later. If nothing is left, the answer is "Nothing relevant",
   and only then. If none of those shown is clearly relevant, the answer says that its matches are weak. A question about something else
   therefore often gets weak matches, and one about a known subject whose answer was never said nearly always gets something.
6. **Packing**: the best passages are taken until the token budget is full. From 1,000 tokens on, the best three come
   with the passage before and after them. What does not fit is cut around its match, at a sentence, and `…` marks the
   cut. There is always room for the best one. The budget is 1,000 tokens unless the agent asks for less or more, from
   200 to 4,000, and counts every line we add. Tokens are estimated from the kinds of words, for o200k: in 40 of
   the 376 answers of [the comparison](./nightbook-comparison.md) the real number was higher, 1,065 at most.
7. **Order**: notes come first, as one group, because they are what holds now. Then the excerpts of sessions. Both are
   oldest first, and neighbours from the same day of one session share a header. Each excerpt carries its date,
   project, agent, speaker and an id that `read` opens. If the excerpt is from further on in a long message, the id says
   which passage it is (`k3ts8x2m:4`), and `read` opens the message there. Each note says who wrote it. Every
   further line of a quoted text starts with `> `, so that nothing that was said looks like a heading or a note of ours.

A question about one project, or from one date on, finds only what is there. An old note that matches leads to the note
that replaced it, but if that one lives in another project, neither is shown.

Every number here was chosen in [the retrieval lab](https://github.com/AradHajari/nightbook/blob/main/bench/retrieval/RESULTS.md), on public question sets.

Models run on the CPU inside the same program and are unloaded when idle. Until they are downloaded, recall works with
words alone: an item counts when it has a fifth of the question's words, and clearly with two fifths, where a rare word
weighs far more than a common one. The same rule lets in what is so new that it has no vector yet, also when the
cross-encoder does not see the answer in it. If the models fail, words go on alone. If the memory itself cannot be
read, that is an error, never "Nothing relevant".

A note keeps looking for the message its quote is in, however old it is, each time new messages come from an agent's
log or another computer. People type the same words in several projects, and erasing a message takes its notes along, so
in doubt there is no link: the note of a project belongs only to a message typed there, the last one before the note was
made, and a note that holds everywhere to one of the same day or of the only project that has it. Before something is
erased, each link is asked for again, because a message can turn out to be from another project: a fork may be read before
the conversation that it was copied from. The person sees the notes that go along, and those that stay although a
sentence of theirs stands in what goes, or the other way around. A sentence of one or two words has to be a whole one in
both. What an agent writes in words of its own is not found that way, and neither is a part of a sentence. If what goes
changed while the question was open, nothing is erased and the person is asked again.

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
connects. It holds notes that apply everywhere, up to about 300 tokens, and nothing if there are none. First come the notes
the person confirmed. An accepted one is there with the whole sentence that the person typed, not with the agent's
words, and not at all if its quote was not found: this text is read without anyone asking for it, so an agent must not
be able to write into it. Of each kind, notes that name no subject are about the person alone and come first, then the
newest: the others are found when their subject comes up. For agents that ignore this text, the first
`recall` of a session carries it, within that answer's budget. `read` returns up to about 1,500 tokens. Both are
estimated from the kinds of words, so the real numbers can be a little higher.

What comes back is framed as notes, not instructions, and says who said it. That lowers the risk that a hostile
sentence in an old session is obeyed; it does not remove it. The agent's own permissions are what protect the
computer. Every connected agent can read the whole memory: projects sort it, they do not wall it off.

## 5. Processes

One background process per person holds the database, the models, the window and sharing. `nightbook mcp`, which
each agent starts, is a pipe to it and starts it when needed. They talk over HTTP on 127.0.0.1 with a random
token, new at every start and kept in a file only the person can read, and the port is another one each time. Before the
pipe sends the token, the process has to prove that it knows it, because after a crash another program could have taken
the port. The process stops after 30 idle
minutes, unless a window is open or sharing is on; then it starts at login. Five minutes after the last question the
models leave memory. macOS and Linux keep much of what a program has freed, so it asks for that back: on Linux with
`malloc_trim`, and on macOS with a setting that is only read when a program starts, for which it starts itself once more.

If the person turned the floating window on, the background process starts `nightbook float` when an agent saved or
found something, and there is never more than one. That process has the system's web view, about 100 MB, so it leaves
three minutes after the last card. It reads its ticket from a pipe and ends when the pipe does. If it breaks, the
memory does not notice, and the next call starts another one.

It reads the agents' own session files as they grow, and T3 Code's database to tell what a person typed from what
another agent sent. No hooks are installed. Some agents delete old sessions (Claude Code after 30 days); what
Nightbook has read stays.

Other programs' files are theirs. A log is read on from where we stopped, if what comes just before that place is still
the same, and otherwise from its start. A database is opened for reading only, never blocks its program, and gets no
new file beside it. If one cannot be read now, it is tried again later. An agent's settings are changed only
when the person connects or disconnects it, and only our own entry in them: every other byte stays. An entry called
`nightbook` that starts something else is left alone, and so is a file that we do not understand or that changed
meanwhile.

**When something breaks**, the memory stays whole and says so:

- Every change is one transaction, and an agent hears "Saved" only after it. A full disk is an error, and reading goes on.
- A log that cannot be read is tried again, after a longer wait each time. So is the download of the models.
- A model counts if its size is right. Its hash is checked when it arrives and when it does not load. A damaged model or
  vector is thrown away and made again.
- Settings that are damaged stop the start with an error that names the file, because they may have said no to something.
- If the process ends while an agent asks, for an update or because it was told to, the next one gets the question.
- When the computer wakes up, all of this looks for new work at once.

If a page of `memory.db` is damaged, the window and `nightbook status` say so, and what is on other pages can still be read.
`nightbook repair`, or the button in the window, makes a new file from them and keeps the damaged one beside it. A test
damages each page of a memory in turn: most take a few messages, and only the first page of a table takes all of it. What is lost here comes
back from the agents' logs, or from another computer. If the list of what was erased is not whole, nothing from before the last look
at the logs is taken from them again, then or later, because something that was erased could come back that way. What was said
more than two seconds after that look comes. A line that was only half written during that look stays out too, and is still in the
agent's log.

## 6. Sharing

Computers put their records in compressed, encrypted files on one or more **ways**. A way only has to list, get, put and
delete files by name, and nobody has to trust it. Several work at once.

| Way       | Where                                              | Needs                                  |
| --------- | -------------------------------------------------- | -------------------------------------- |
| Git       | a private repository                               | `git`; for GitHub also `gh`, signed in |
| Tailscale | straight between computers                         | Tailscale on both                      |
| Folder    | iCloud Drive, Dropbox, OneDrive, Syncthing, a disk | nothing                                |
| S3        | R2, B2, MinIO, AWS                                 | a bucket and a key                     |

**One rule.** Each computer keeps a folder of files that together hold its whole memory, copies it to every way, and reads the
folders of the others. It writes and deletes only in its own. So no computer has to know what another one holds, there is no main
computer, an old backup or a crash loses nothing, and a computer with two ways carries news from one to the other. The price is space:
five computers with 100,000 messages take about 125 MB on a way. [SHARING.md](./nightbook-sharing.md) has the details and the proof.

Earlier designs stored everything once and let any computer clean up, and lost records. [The paper](./nightbook-paper.md) tells that story.

**Who belongs.** The _owner_ is the computer that made the 24 recovery words. It signs the _roster_: the computers and the keys that
all files are encrypted with. Only the owner adds or removes computers. Everything else works without it.

**Adding a computer.** The owner shows a code, and the person pastes it on the new computer. Both show the same three numbers, and the
person approves on both. The code is no secret. Somebody in between who swaps a key makes the numbers differ.

**Removing a computer** changes the keys. It keeps what it had. If it could sign in to the way itself, that sign-in has to end
too; the window says where.

**The 24 words**, written down once, bring everything back on a new computer after all others are lost, and let another computer
take over from an owner that is gone. Then every computer that it keeps asks whether that was you, and sends nothing until you
answer. One that it leaves out stops and says what happened. The words are replaced by new ones when they were used.

**Erasing** replaces the shared files that hold the text. Copies outside our reach can remain: a git host keeps
unreachable objects for a while, and backups and switched-off computers keep more. Shared copies are encrypted, but the docs say it
plainly.

**What a way can see**: sizes, times, the number of computers, and when something is erased. **What it can do**: withhold.

## 7. Trust

- Secrets are replaced before anything is stored, whether it comes from a log, an agent, the person or another computer.
  When an update knows more kinds of secrets, it cleans what is already there, and the shared copies are written again.
  Known kinds of keys always go. Other passwords are recognised by how they are written, so some will be missed.
- The window accepts only its own origin and 127.0.0.1. It is opened with a ticket that works once. Agents' tools
  cannot erase, confirm, share or change settings.
- The folder with the memory can be opened only by the person. `NIGHTBOOK_HOME` can name another one, but not one that
  holds something else, because its permissions would change.
- A program running as you can read your files, including this database. That is outside what we protect.

## 8. The window

A list, a night-sky map, details and search, in one bundle inside the program. It opens in a browser, in T3
Code's browser panel and in Vixi.

At rest the map shows projects as large stars and notes as small bright ones, as many as have room: about 160 in all in a
window that fills a large screen. Sessions stay
folded in their project. Every star is something in the memory and has a name. Its size and brightness say how often
agents found it, and how long ago: what is used shines, what is not fades, and nothing is ever deleted or ranked lower for
that. A glow means one thing: this needs you.

### The floating window

On macOS and Windows a small card can show for some seconds what an agent did: the sentence it saved or found, and
the project with the notes nearest to it, each with its name. Pointing at one shows what it says, and a click opens it.
It is off until the person wants it. Linux has no web view that is always there.

- **It stands in the app in which the agent works**, at the bottom right above the box in which the person types.
  `nightbook mcp` says which process it is, and the first of its parents with windows of its own is the app. An agent
  in the background has none, so then it is the window in front. The card moves with that window, leaves when it is
  closed or minimised, and is narrower in a narrow one. The person can drag it to another corner. If the window is
  covered or too small, the card stands in the corner of the screen.
- **It never disturbs.** It never takes the focus. It stays away while something fills the screen, the screen is
  mirrored or locked, and, on macOS, while somebody types. It is in screenshots and shared screens like any other
  window. The person can keep it out of them, as far as the system allows that, in its menu.
- **It makes room for a long draft** (macOS). The box for the words grows upward, under the card. So when the person types
  in the app it stands in, the card fades, and it is back two seconds after the last key. Its time stands still
  meanwhile. A lookup that is away for a minute does not come back. The program asks the system how long ago a key was
  pressed, never which one. Windows does not tell a key from the mouse, so there the card stays and has to be dragged.
- **Everything can be reached.** What an agent saved is one list. Each note has its time, then the next one comes, and
  an answer goes on to the next at once. The arrows go back and forth, first through what the agent touched, then
  through up to 500 other notes of the project, the nearest first. They keep their place, so they can be pressed without looking.
- **It is not a log.** A lookup is shown at most every 30 seconds, never when a note waits, and not at all when it found
  nothing certain. Of a long one the first five come by themselves.
- **Seen is what counts.** With automatic approval a note is accepted six seconds after it came, more if it is long.
  Only time in which the page was visible counts, and pointing at the card stops it. A note that did not fit, one
  that disagrees with another, or one nobody could see stays unconfirmed.
- The page (`web/src/float`) decides all of this. The program only gives it a window (`src/float`), and the page can
  ask that window to show, hide, move, open the big window and end. It cannot go to another address.

## 9. What is left out

Teams, a hosted service, summaries, a graph database, automatic prompt injection, decay, phone apps.
