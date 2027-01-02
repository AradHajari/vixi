---
sidebar:
  label: How it works
---

# Vixi Memory design

> From the [vixi-memory repository](https://github.com/AradHajari/vixi-memory/blob/main/docs/DESIGN.md).

Vixi Memory is an open-source memory, shared across a person's AI providers and devices: one map of what their AI knows
about them. This file says what it does, how, and why. The code follows it; a change to one changes the other in the
same commit. An _agent_ is the AI in an app that is connected, such as Claude Code, Codex or Gemini CLI, also when T3
Code runs them. The devices are computers with macOS, Linux or Windows.

## 1. What is remembered

**Memories.** One sentence an agent saves because it will matter later: "Is vegetarian". It has a title of a few words
and a place on the map, says what else it is about, and quotes the words it came from. If that quote is found in
something the person typed, it is linked to that message and shows it. That proves where the words came from, not that
the agent understood them, so a memory is _confirmed_ only when the person wrote it or approved it. Until then it says
"unconfirmed" wherever it appears. In the code and in the rest of this file it is a `Note`, or a note.

**Past chats.** The words of every past session in the apps whose logs we can read, as they were written: what the
person typed and what the agent answered. They are where agents look when nothing was saved, and the person sees them
only in the settings. Nothing is summarised and no language model runs when something is stored. (When an agent saves a
note, the small search model looks for notes that say the same.) Reasoning, tool calls and tool output are left out.
They are most of the bytes and hold few of the answers; [the paper](./vixi-memory-paper.md) measures what that costs. The agent's own
log stays where it is.

With automatic approval, which is off until the person turns it on, a new note is shown in a small window for some seconds
and then _accepted_ if they said nothing. Without that window nothing is accepted, so where there is none, on Linux, there
is no automatic approval. Silence is weaker than a yes: agents read "shown to the user" beside an accepted note, and
"approved by the user" only beside a confirmed one. It no longer says "unconfirmed", but an agent that hears something
newer can still replace it, and it never settles a disagreement between two notes, also not one that comes later.

**When a fact changes**, the new note names the one it replaces, and all that one had replaced, so that nothing older
comes back when a note in between is erased. The sentence of a note is never edited. Recall returns the newest and
mentions the one before ("before: Eats fish"). The new one keeps the title and the place of the old one, unless it says
others. If two computers replace the same note, or one from an import disagrees with a confirmed one, both stay and are
marked as a conflict until the person chooses. The choice hides the other side with all that led to it. Two are a conflict only if
both came from the same older one: two that were merged and come back were never one. Session text is never edited, only
dated.

**Forgetting** happens because someone asks, never because time passed.

- _Forget_ hides an item everywhere, and of a note its older versions too, so that none of them comes back in its place.
  It can be undone. An agent may do this. Afterwards only the person can see it,
  and an agent that saves the same again makes a new note.
- _Erase_ deletes the text and its index on each computer as soon as that computer hears of it, and from the shared
  copies. Only the person can, in the window or on the command line. The item's identity, a one-way hash, is kept so
  that no later import brings it back. The window shows which computers have not confirmed yet. The notes taken from it
  go with it if the person wants that, also those that arrive later from another computer. Which ones is tried out before,
  by what does it afterwards, so exactly those go that the question names. A sentence that the person wrote or corrected
  themselves goes only if it was named. Otherwise it stays, without the words that it quoted. A computer that still has 0.3 takes
  it along. If the notes stay, no agent hears the words of what was erased, as if it was forgotten,
  also of a whole chat or project.

### The map

A place is one to three names: a section, a topic, and perhaps a topic in that, such as `Projects › Harbor › Payments`.
There is no record for a topic. It is there while something is in it, so nothing has to be kept in step. A name is the
same without its capitals, and is written as the oldest note in it has it. Seven sections are there from the start: Me,
How I work, Taste, People, Work, Projects, Devices & tools. Only the person can add one, so that agents do not scatter
the memory over names of their own.

One topic has a meaning of its own: `Me › Must know`, for what no AI may ever miss, such as an allergy. What is in it
comes with every answer, besides everything else and whatever was asked for, and first in the text that each chat begins
with. No search finds "is allergic to shellfish" every time somebody asks for a place with Thai food, and here once is
enough to do harm. The limit is 12, the approved ones first and then the newest, and both the agent that saves one more
and the window say so. Nobody asked for these, so the rule of that text holds here too ([section 4](#4-what-agents-see)):
what the person did not approve is there only in the words that they typed themselves, or not at all. That is so for
one too many as well, when a question finds it. If the person forgets those words, no AI reads what an agent made of them, in no answer and not by its id.
It is the one place where agents only add, and correct what nobody approved. They cannot take anything out, change what the
person approved there, forget a message on which one of these rests, or move more in than the 12. Each memory there is checked against what takes its place, and words
that the person typed give way only to others that they typed. Recognising such sentences
by their meaning was tried and is not built: it missed insulin and epilepsy.

The agent that saves a note puts it into its place, because it knows best what it is about. It hears which other topics
there are if it made a new one, and moves the note by its id if one of them fits. A note that has no place, from 0.1 or
from a chat that began before the update, is shown in the topic of its project, or as unsorted, and called by how its
sentence begins. Nothing is written down for that. Any agent can sort them when the person asks for it.

A title, a place, or what else it is about can change without the sentence. Then the same record is written again with a
later time. It also says where the note was before, for the card in the chat that moved it. Agents may do that with an
approved note too, because the person asks for it in a chat ("put that under Harbor").

Who renames a topic takes along everything in it, also what is hidden or was replaced, so that the old name does not
come back with it, and the notes that are about this topic if no other has the same name. What is hidden or was replaced
counts for that too, because it can come back. If an agent renames the topic, what the person approved in _Me › Must know_
stays about what they approved. If there is no room for it in the new place, it stays where it was.

**Going back** from a new name, a move or an edit brings back what was stored, also that there was no title or place,
and what was marked. A note that was changed since stays as it is, and the person is told. A mark that somebody made
again since stays too. Every record has a stamp, its time and its computer, and the whole stamp is the version: two
computers can write in the same millisecond.

### What an agent changes

An agent saves, corrects, moves, merges, splits and forgets at once, also what the person approved, and nothing waits
for a yes. The person sees what it did, on the card in the chat and in the corner of the screen, and one press takes all
of it back. Plans that wait for a yes were built and taken out: somebody who tidies up fifty memories by asking for it
does not want to be asked back, and who is asked too often says yes without reading.

**What that costs.** A web page or a file that fools an agent can make it change the memory. Nobody is asked first. What
is there against it:

- The person sees it, and undoes it. If they see it late, what was removed is among the forgotten ones, and of a larger
  change a checkpoint has the map from before.
- Nothing that an agent writes counts as approved by that. So it does not get into the text that every chat gets at its
  start, and says "unconfirmed" in answers. What only moves keeps its approval.
- An agent cannot change what the person approved in _Me › Must know_. It cannot erase, and cannot reach the settings
  and the shared folders.
- `rearrange` changes only what this chat has read as it is now.

How it works:

- **One call is one step.** All of it is done in one transaction, or nothing. What it did is kept as a _plan_, in
  groups: a merge is one, a topic with another name is one, each new memory is one. Plans stay in the database of this computer, the last 200.
  What they write are ordinary records.
- **What it did is measured and not worked out.** Before a record is written, the program notes how everything was that
  hangs together with it, and afterwards it compares. That difference is what the person sees, what the numbers count,
  and what an undo takes back. An erasure and the way back to a checkpoint say beforehand what they will do, and for
  that they are done in the same way and taken back in the same transaction.
- **Undo takes back one plan, or one group of it**, and nothing else. Later groups of the same plan that needed it or
  changed the same memories go with it, and the window says how many before. A group in which something was changed since
  stays as it is, and the person is told. What the person corrected on another computer since does not come back by it, also
  if that correction was forgotten. An edit that they took back is no correction. Who undoes it says which state of it they saw. If it is another one by now, nothing is
  done, and they see that one.

**Merging and splitting.** What came of several memories, or the parts of one, name nothing that they replace, because
every version would read two that replace the same one as a conflict, and one that replaces two as the end of both.
Instead the old ones are hidden, and that mark says what took their place. Version 0.2 does not know this field, and
simply shows what was made and not what it was made of. With the mark gone, the old ones are there as before. If one of
them was corrected on another computer meanwhile, that correction and the merged one are a conflict. If the person takes
the correction, the other memories that had been merged come back. If everything that was made of them is erased, they
come back too, in whatever order the records arrive: then the mark is still there, and a list of this computer says that
it does not count. Older versions do not work that out, so the next time that this computer shares, it writes for them
what came of it. What the person forgot before it was erased stays away with all that it was made of. If the
person had corrected the merged one on another computer before it was erased here, their correction takes the place of
what came back as soon as it arrives. A memory that an undo takes back is hidden with a mark that names itself, so that it does not count
as something that the person forgot, and so is the new sentence of an edit that they take back. If a split is undone on
one computer while another one goes back to it, a part can be missing. Then the whole stands beside the rest. If two computers rearrange the same memory at the same time, both results stand and
nothing is lost, but only the later one is known to come from it, so that is not always shown as a conflict.

**Checkpoints.** Before everything that changes memories which do not belong together, also by an undo, the map is kept. A
correction or a merge is one change, and its own undo is enough. The checkpoint has which memories stand, with title,
place, subjects and marks, without their sentences, which never change. It is a few kilobytes, only on this computer,
and the last 50 stay. What was merged, and is not any more, does not belong together. _Going back_ makes the map as it was then. What was saved since is kept, unless the person leaves
it out. What the person corrected or approved since stays, with all that belongs to it. If that correction was forgotten,
it comes back, and not what it corrected, for each part of a split alone. If they took that back themselves, it does
not. Nor does anything come back from a merge
that the person decided against since. What an agent did and is still there can still be undone. Going back keeps a checkpoint too,
and writes ordinary records, so the other computers follow.

What is erased goes from plans and checkpoints as well, with the reason that the agent gave for the plan.

**Strength** says how large and bright a note is on the map, from 0 to 1. It is computed when somebody looks:

- 0.1 for every note, and 0.2 for one that is approved: nothing is ever quite gone, and nothing is deleted or found less
  for that.
- Up to 0.8 for how often agents used it. The first uses count most: with 3 of them it is half of that.
- Of that, a third stays, and the rest halves every 60 days after the last use. So what was used all the time a year ago
  is dim, but larger than what was never used.
- One that was never used gets up to 0.1 for being new, in the same way.

A use is that `recall` returned a note that clearly answers, or that an agent wanted to save it once more. No answer
waits for the count: if the file is being written just then, it is counted the next time. Every computer counts its own,
writes that down at most once an hour for each note, and the sum counts, so the map looks the same everywhere. A
correction inherits the uses of what it corrects.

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

| Record    | Identity                                                                               | Holds                                                                                                                                                                                                                                          |
| --------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session` | hash of agent + the agent's own session id                                             | project, the title its agent gave it, start                                                                                                                                                                                                    |
| `message` | hash of session + the agent's own message id, or speaker, time and text if it has none | speaker, time, text                                                                                                                                                                                                                            |
| `note`    | random                                                                                 | sentence, title, place, the last 8 names that it or its topics had before, what else it is about, quote, the notes it replaces; from 0.1 also a project                                                                                        |
| `link`    | note + message                                                                         | nothing: the quote of this note is in that message, of that session                                                                                                                                                                            |
| `mark`    | target + field                                                                         | `hidden`, `confirmed` or `accepted`, on or off. `hidden` can say which notes took its place. One for each note and computer says how often agents used it there, and when last. One on the hash of a name says that the person knows this name |
| `erased`  | hash of the target's identity                                                          | nothing                                                                                                                                                                                                                                        |

Links are only ever added. Two computers can find the words of a note in two messages, and erasing either message with
its notes has to find the note, whatever arrives first. A note can be merged or split on a computer that does not
know yet which message its quote is from. So what is made of it gets a second link, to the note itself, in which message and
session are both the hash of that note, and goes as soon as the two computers hear of each other.

Only text, dates and names are shared. The word index and the vectors are rebuilt on each computer.

A _project_ is a repository, named by its first remote (`github.com/owner/name`), so the same repository is the
same project on every computer. The name is in lower case, however the remote is written. A remote that is a folder on
this computer does not count. A folder without a remote is named by its folder name. The home folder, temporary folders
and the folders that agents make for a single chat are "no project".

A session that was forked repeats the messages before it. They belong to the session they were first written in, and
the original always wins over a copy.

## 3. Recall

**Memories first.** A question is answered from the notes. Past chats are searched too when no note is enough, or when the
agent asks for that. A note is enough if the model that reads it finds it relevant. Without the models it has to answer
clearly, because one that only shares a word with the question hid what was said in past chats
([measured](https://github.com/AradHajari/vixi-memory/blob/main/bench/retrieval/RESULTS.md#9-when-past-chats-are-searched-too)). The answer says which part is which, and
if past chats were not searched, that they can be.

**Never the asker's own chat**, because it is in front of the agent already, and would only give it its own question
back. Codex and OpenCode say with each call which session it is. Claude Code tells it to the programs that it starts,
and T3 Code tells its thread, which its database translates; while that is being written, what it said last counts. Who
asks is only looked up when past chats are searched. If a newer chat of that agent about the same project has begun
meanwhile, what such a program was told may be an old one (Claude keeps the program when the person clears the chat),
and nothing is left out. Then, and with every other agent, only a passage that says the question itself and is not older
than six hours is left out. What a helper asks is its own chat, so it still finds what the person said in the one that
sent it. The other way around, what an agent wrote to its helpers is left out of their chats too.

What is left out has the same words with the same numbers and signs: "release at < 50" is no copy of "release at > 50".

**Nothing twice.** What was said in the same words in several chats, a brief for four helpers or a pasted message, is
shown once: where the person typed it, or else the oldest.

Both searches work in the same way:

1. **Words**: SQLite FTS5 (BM25) over whole messages and notes. Chinese and Japanese are indexed as pairs.
2. **Meaning**: exact cosine over passages of about 700 characters, 384 dimensions, one byte each. An agent's answer is
   read together with the start of what the person had typed last, because "Yes, with a tag" means nothing alone, and a
   note together with its title, its topics and what it is about. No approximate index: 100,000 passages are 38 MB and a
   scan takes milliseconds.
3. **Fusion** by reciprocal rank (k = 60).
4. **Reading**: a small cross-encoder scores the best 24 passages against the question, again with what was asked. Of the
   memories these are the 24 nearest in meaning, because "What should I do tonight?" shares its words with many, and the
   best 8 others.
5. **The gate**: every passage that is relevant enough is shown, and the best three of those a little below, because a
   rule that was said in passing scores low when somebody asks for it later. If none of those shown is clearly relevant,
   the answer says that its matches are weak. For notes the bar is higher: of those a little below only the ones that are nearly as
   good as the best. Then an agent gets the nearest others too, until there are 16, under "Others that may matter here".
   "Is vegetarian" does not answer "What should I cook tonight?", so a model that looks for answers scores it low, and
   without it the dinner is wrong. Only the agent can tell which ones matter. The order comes from both, the searches and
   that model, and while there are few notes or no models yet, the newest fill up. What is in `Me › Must know` comes
   besides these. With the bar alone, the queries that Claude writes find 19
   of 100 notes that matter to an everyday request, now 92
   ([measured](https://github.com/AradHajari/vixi-memory/blob/main/bench/retrieval/RESULTS.md#10-what-matters-without-being-asked-for)). The person sees of the others only
   those of the first four that probably matter, as such, and they do not count as used. If there is no note and no chat
   about it, the answer is "Nothing about this in the memory or in past chats".
6. **Packing**: the best passages are taken until the token budget is full. From 1,000 tokens on, the best three come
   with the passage before and after them. What does not fit is cut around its match, at a sentence, and `…` marks the
   cut. There is always room for the best one. What is in `Me › Must know` comes besides the budget, right after it, each with at
   most about 60 tokens, so that none is ever left out. If past
   chats were searched, the best of them has its room before the memories that may not matter, and all that fit if the agent asked for
   chats. The budget is 1,000 tokens unless the agent asks for less or more, from 200
   to 4,000, and counts every line we add. It is 350, and 30 more for each of the nearest others, when nobody asked for past chats, and a note
   may say it already or nothing in them is clearly about the question: a guess is not worth more. Tokens are estimated from the kinds of
   words, for o200k: in 40 of the 376 answers of [the comparison](./vixi-memory-comparison.md) the real number was
   higher, 1,065 at most.
7. **Order**: notes come first, the best first, one line each: `[k3ts8x2m] Projects › Harbor · Deploys on Fridays:
   Harbor is deployed on Fridays only. (sentence said by the user, 2026-12-28)`. Then, under a heading of their own, the excerpts
   of past chats, oldest first, and neighbours from the same day of one session share a header. Each excerpt carries its
   date, project, agent, speaker and an id that `read` opens. If the excerpt is from further on in a long message, the
   id says which passage it is (`k3ts8x2m:4`), and `read` opens the message there. Each note says whether the person
   said or approved it. Every further line of a quoted text starts with `> `, so that nothing that was said looks like a
   heading or a note of ours.

A question about one project, or from one date on, finds only what is there, and the notes in the topic of that project
belong to it. An old note that matches leads to the note that replaced it, but if that one lives in another project,
neither is shown.

Every number here was chosen in [the retrieval lab](https://github.com/AradHajari/vixi-memory/blob/main/bench/retrieval/RESULTS.md), on public question sets.

Models run on the CPU inside the same program and are unloaded when idle. Until they are downloaded, recall works with
words alone: an item counts when it has a fifth of the question's words, and clearly with two fifths, where a rare word
weighs far more than a common one. The same rule lets in what is so new that it has no vector yet, also when the
cross-encoder does not see the answer in it. If the models fail, words go on alone. If the memory itself cannot be
read, that is an error, never "Nothing about this".

A note keeps looking for the message its quote is in, however old it is, each time new messages come from an agent's log
or another computer. People type the same words in several projects, and erasing a message takes its notes along, so in
doubt there is no link: the note of a project belongs only to a message typed there, the last one before the note was
made, and a note that holds everywhere to one of the same day or of the only project that has it. Before something is
erased, each link is asked for again, because a message can turn out to be from another project: a fork may be read
before the conversation that it was copied from. The person sees the notes that go along, and those that stay although a
sentence of theirs stands in what goes, or the other way around. A sentence of one or two words has to be a whole one in
both. The title of a memory that goes is looked for in the same way if it has more than three words. What an agent
writes in words of its own is not found that way, and neither is a part of a sentence. If what goes changed while the
question was open, nothing is erased and the person is asked again.

## 4. What agents see

| Tool        | Arguments                                                 | Does                                                                                                 |
| ----------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `recall`    | `query`, `chats?`, `since?`                               | Finds memories, and what was said in past chats if none is about it                                  |
| `read`      | `id`                                                      | Opens a memory, the past chat around an excerpt, a whole topic (`Projects/Harbor`), or the `map`     |
| `remember`  | `text`, `title`, `place`, `about?`, `quote?`, `replaces?` | Saves a memory                                                                                       |
| `remember`  | `id`, `place`, `title?`, `about?`                         | Moves or renames one                                                                                 |
| `forget`    | `id`                                                      | Hides a memory, or a passage of a past chat                                                          |
| `rearrange` | `changes?`, `topics?`, `why?`                             | Makes several changes at once: merge, split, reword, move, forget, add, and another name for a topic |
| `show`      | `query?`                                                  | Opens the map inside a host that can display MCP Apps                                                |

Every word of this list is read in every chat, so it is short. What else is understood is not in it: `project` and `budget` of
`recall`, and `scope` of `remember`, which chats that began with 0.1 still send. Nothing fails because such a chat does not know the
title and the place: the answer asks for them. A section that does not exist is an error that names those that do.

A topic is read whole: every memory in it and under it, those elsewhere that are about it, and which others only
name it. What does not fit into about 4,000 tokens is the next part, and every part says so. The program knows
which version of a memory a chat read last. What it has not read whole, or what changed since, `rearrange` refuses, and answers
with the memory as it is now. `remember` names what disagrees and up to six older memories that are close in meaning, and says
which way fits which case. `forget` names what is left in the topic, if that is little, and `rearrange` what it leaves out there.

Not every chat can show a window. T3 Code does it for Claude and Codex and not for its other agents, a terminal never does, and nobody
says so beforehand, except for a host that announces it when it connects. But whoever shows the map fetches it right after `show`. If
nobody did after four seconds, it opens in the browser of the computer with the memory. So whoever asks for the map always sees it.

A chat that can show windows also draws a small card where an agent called `recall`, `remember`, `forget` or `rearrange`. The
result names the memories that were saved, or that were enough for an answer, each with its id, title and place, and has the plan
of what was changed, in its `_meta`, which the agent does not see, so it costs no tokens. So a card shows what was done also where
nobody answers. An erasure does not reach it, as it does not reach the answer in that chat. What the program
itself keeps for the floating window goes with an erasure.

Memory is pulled: nothing is added to a prompt. The one exception is the short text a server gives when an agent connects,
at most about 400 tokens. After what the memory is for comes the outline of the map, at most 120 tokens, the strongest
topics first, so that the agent knows what there is to ask for: `Map: Projects (Harbor, Kettle) · How I work (Testing) ·
Me`. Then come the memories that matter most here: those in _Me › Must know_, those in the topic that is called like the folder
or project the agent runs in, or after which that is called with all its names (`harbor-pay` for `Harbor › Pay`, if only one
topic can be meant and the person knows these names), then those in _How I work_ and _Me_, and what is not sorted, the
strongest first. When the first `recall` carries
this text, it does not repeat what it found.

**This text is read without anyone asking for it, so an agent must not be able to write into it.** Of a memory that the
person confirmed it has the sentence, which no agent can change. One that was accepted is there with the whole sentence
that the person typed, not with the agent's words, and not at all if that message was not found, is hidden or turned out
to be from a program. Titles are never in it, because an agent can change them. A topic is named only if it holds
something the person confirmed or typed, and if they know the name: they wrote or picked it, or it was there when they
approved a memory, or it stands in their own sentence letter for letter, or a project is called so. That is a mark on
the name itself. A sentence of an agent that they approved counts as theirs here, so it and their own projects may name
a topic. So when an agent moves an approved memory, the new name has none, and who renames a section says nothing about
the topics in it. Nor does an approval if an agent moved the memory while the person read it: the sentence is approved,
and the name is not. What these rules leave out is still on the map and can be found.

For agents that ignore this text, the first `recall` of a session carries it, within that answer's budget. For all of them
that answer ends with about 120 tokens that say when to save, correct, forget or rearrange before answering, because most
models that looked saved nothing of what was said in passing. Somebody who asks for a budget does not get them. `read` returns
up to about 1,500 tokens. Both are estimated from the kinds of words, so the real numbers can be a little higher.

What comes back is framed as notes, not instructions, and says who said it. That lowers the risk that a hostile
sentence in an old session is obeyed; it does not remove it. The agent's own permissions are what protect the
computer. Every connected agent can read the whole memory: projects sort it, they do not wall it off.

## 5. Processes

One background process per person holds the database, the models, the window and sharing. `vixi-memory mcp`, which
each agent starts, is a pipe to it and starts it when needed. They talk over HTTP on 127.0.0.1 with a random
token, new at every start and kept in a file only the person can read, and the port is another one each time. Before the
pipe sends the token, the process has to prove that it knows it, because after a crash another program could have taken
the port. The process stops after 30 idle
minutes, unless a window is open or sharing is on; then it starts at login. Five minutes after the last question the
models leave memory. macOS and Linux keep much of what a program has freed, so it asks for that back: on Linux with
`malloc_trim`, and on macOS with a setting that is only read when a program starts, for which it starts itself once more.

If the person turned the floating window on, the background process starts `vixi-memory float` when an agent saved or
found something, and there is never more than one. That process has the system's web view, about 100 MB, so it leaves
three minutes after the last card. It reads its ticket from a pipe and ends when the pipe does. If it breaks, the
memory does not notice, and the next call starts another one.

**The way for the cards.** An app ends the program of a chat that is quiet, T3 Code after a few minutes, and then it passes
nothing on. So a card asks the background process itself, at a port of its own, which it keeps in `card.json` so that older
cards find it again. Only the cards are there. The process stays for a day after it made the last card that can need it, and
later the card says how to start it again.

- **A key for one card.** The result of a call has a key for its card, in its `_meta`. It names what the call did, and is signed
  with a secret that stays in the database of this computer and is in no answer. With it one can read what an agent may read,
  and take back what that one call did, and nothing else: no yes, no settings, no other memory. Nothing of it runs out, since the
  card stays in the chat. It is good only at the port it was made for.
- **Any page may ask**, because a card is a page without an origin in an app that we do not know. Only the key counts. Every wrong
  one gets the same answer, a third of a second later, and does not keep the process awake.
- **What it does not stop.** An agent does not see `_meta`, but one that runs commands can read the files of its app, and there the
  key is. It could undo its own changes with that, and the person could take them from the checkpoints or the forgotten ones.
  On a Mac or a PC with several users, another one could sit at the port while we are not running, get the key of a card and use
  it later: on Linux we see who asks. That one could read the memories that an agent reads, and undo what that card shows.

It reads the agents' own session files as they grow, and T3 Code's database to tell what a person typed from what
another agent sent. No hooks are installed. Some agents delete old sessions (Claude Code after 30 days); what
Vixi Memory has read stays.

Other programs' files are theirs. A log is read on from where we stopped, if what comes just before that place is still
the same, and otherwise from its start. A database is opened for reading only, never blocks its program, and gets no new
file beside it. If one cannot be read now, it is tried again later. An agent's settings are changed only when the person
connects or disconnects it, or when our entry from version 0.2 gets its new name, and only our own entry in them, with
what they say about it: every other byte stays. An entry called `vixi-memory` that starts something else is left alone,
and so is a file that we do not understand or that changed meanwhile.

**The name before.** Until version 0.2 the program was called Nightbook and kept the memory in `~/.nightbook`. The first
start of a later one brings that folder to `~/.vixi/memory` in one step and leaves a link, because chats that are still
open run the old program and must not begin a second memory. Windows has no such step, so there the memory stays where it
is, and so does a folder with any link in it: what a link means can change when the folder moves. If there is a memory under
both names, the program goes on with one only if it is the same and its settings are the same, and otherwise says what
to do and changes nothing. Our entry in an AI app's settings gets the new name, and what the person had set on it stays.
If there are entries under both names and they are set differently, the person decides which one goes.

**When something breaks**, the memory stays whole and says so:

- Every change is one transaction, and an agent hears "Saved" only after it. A full disk is an error, and reading goes on.
- A log that cannot be read is tried again, after a longer wait each time. So is the download of the models.
- A model counts if its size is right. Its hash is checked when it arrives and when it does not load. A damaged model or
  vector is thrown away and made again.
- Settings that are damaged stop the start with an error that names the file, because they may have said no to something.
- If the process ends while an agent asks, for an update or because it was told to, the next one gets the question.
- When the computer wakes up, all of this looks for new work at once.

If a page of `memory.db` is damaged, the window and `vixi-memory status` say so, and what is on other pages can still be read.
`vixi-memory repair`, or the button in the window, makes a new file from them and keeps the damaged one beside it. A test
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
five computers with 100,000 messages take about 125 MB on a way. [SHARING.md](./vixi-memory-sharing.md) has the details and the proof.

Earlier designs stored everything once and let any computer clean up, and lost records. [The paper](./vixi-memory-paper.md) tells that story.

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
  cannot erase, confirm, share or change settings. A card in a chat can only take back what it shows (section 5).
- The folder with the memory can be opened only by the person. `VIXI_MEMORY_HOME` can name another one, but not one that
  holds something else, because its permissions would change.
- A program running as you can read your files, including this database. That is outside what we protect.

## 8. The window

One map of what is saved, and nothing else. It is in one bundle inside the program, and opens in a browser, in T3 Code's
browser panel and in Vixi.

The person stands in the middle. From there grow the sections, from those the topics, and at their tips hang the
memories, one dot each. A section has its colour everywhere: on the map, in the list, in a card.

- **No branch crosses another one.** Each section has a sector of the circle around the person, and each topic one of its
  own inside that, as wide as what is in it needs. All branches are straight, and none leaves its sector or runs through
  another dot. Each section is always on the same side: Projects at the right, How I work at the left. Of all ways to
  spread out the topics of a section, one is taken where they are near and each has room for its name.
- **From afar only sections and topics have names**, as far as there is room. The memories are dots, and get their names
  when one comes nearer, points, searches or opens. A map with few memories always has them all. A name never lies on
  another one, on a dot or a branch that is not its own, or over an edge: one without room stays away until the pointer
  is on its dot. Those that matter most choose first, and those with the most in them are the last to stay away. Only a
  section may cover small dots or a branch, where it has no better place.
- **What is open stands in rows**, a section with its topics as well as a topic with its memories, so that all names can
  be read, and the rest of the map steps back. Topics that share memories with it hang below, on dashed lines. What does
  not fit says how many more are below.
- **Places stay.** A memory that grows keeps its sectors until it is twice as large, and the rooms for memories grow in
  steps, so a new memory hardly ever moves another. One that replaces another in the same topic takes over its dot,
  which only changes its words. Nothing is laid out by chance: the same memory makes the same map on every computer, and
  no place has to be kept.
- **Size and brightness say how often a memory is used.** A ring says that nobody has said yet that it is right, and nothing
  else asks for attention on the map.
- **The list is the same tree in words.** On a phone it comes first, and a screen reader has all of it. The keys go through
  both.
- **Checking is one button.** It shows what agents saved and nobody approved one after another, and takes all of a
  topic at once if the person wants. Memories that disagree are one question: one of them is right, or neither. An answer
  that is taken back is asked again.
- **The person can write a memory too**, with the + at the top or in an open topic, which is then its place.
- **The seven sections keep their names**, because all agents know them. All other topics can be renamed.
- **Words first, then meaning.** With each key the window finds the memories that have the words. Only when those are few it
  asks the program for what is close in meaning. The map goes to what was found, if that lies together. Before the first
  word the search shows the five memories that were saved or used last.
- **Past chats are in the settings**, to be searched, forgotten and erased. They are nowhere else, because nobody saved
  them on purpose.

The map draws on a canvas, and only when something changed: 1,000 memories move at 60 frames a second, and are laid out in
about a tenth of a second.

### The card in a chat

Where an agent used the memory, the chat shows a small piece of the map: the topic, and at the tips of its branch the
memories that were found or changed. Nothing else is on it: not what was asked, not what was said in past chats, and no
words the agent sent, except those that it saves.

- **What was changed is said in plain words**: "Claude moved a memory", "Was in Writing". Of one that got other words the old
  ones are a quiet line, "Was: ...". Of several each has a row, such as "One memory instead of two". Of more than five the first
  three are there, and "58 became 32". What goes into _Me › Must know_ is always there, first and with its sentence. Nothing on a
  card hides behind a press: that is on the page behind _View map_, where a row opens. The small window and the page beside the map say it with the same words, from `web/src/plan/plain.ts`.
- **Two buttons.** _Undo_ takes back all that this call did, and then the card says "Undone". _View map_ opens the map in the same
  chat, before and after, with the same rows, and there one of several can be undone alone. Where an app shows nothing larger,
  the card says what to run.
- **Undo never reverses unseen what the person decided since.** A memory that they renamed, moved or edited stays, and its row
  says "Changed since, stays". One that only was approved since goes with the change that made it, but not before the card has shown
  that: the first press does nothing then. The card sends what it showed, so if that is another thing by now, nothing is done and it shows that.
- **On that map everything that changed has the same light ring.** What became of it is said in words and not in colours.
- **Titles come first.** The sentence is there at once for a single memory, and with a click for each of several. Of more than
  seven, six are shown.
- **Of what was used it says how it is now**: changed or removed since, or at odds with another.
- **It stays.** The call names its memories itself, with title and place, so they are drawn at once, and also where
  nobody answers any more. Then one line says how to undo it: any call of an agent brings the process and the buttons back. Of
  a change that is older than the last 200 it says so, and _View map_ shows a memory of it that is still there. One that was
  removed since is struck through.
- Nothing found is one line without a frame. Older calls only have ids. For those, bones hold the room until the program has
  answered.

### The floating window

On macOS and Windows a small card can show for some seconds what an agent did: the same piece of the map, with one memory
at a time to read. A click on its title opens the big window there. It is off until the person wants it. Linux has no web
view that is always there.

- **It comes in the app in which the agent works**, at the bottom right above the box in which the person types.
  `vixi-memory mcp` says which process it is, and the first of its parents with windows of its own is the app. An agent
  in the background has none, so then it is the window in front. It is narrower in a narrow one. If the window is
  covered, too small or on another desktop, the card comes in the corner of the screen. The person can drag it to
  another corner.
- **Once it is there, it stays** until its time is over or the person closes it, whichever app, window or desktop they
  turn to, also one in full screen. It keeps its place on the screen meanwhile. It moves in three cases only: with the
  window it stands in, into the app of the agent when that comes to the same screen, because it must not cover the box
  for the words, and when its screen is gone. Only a screen that is locked, dark or mirrored takes it away. Its time
  stands still then, and it comes back.
- **It is easy to close**: with its ×, with a swipe of two fingers to a side, or by dragging it out at its own side. It
  goes with the hand and fades, and a swipe that was too short gives it back. That closes all that waits too, and
  lookups are not shown for a minute. What was saved stays, and can be undone in the chat and on the map.
- **It never disturbs.** It never takes the focus. On macOS it does not come while somebody types. It comes over an app
  in full screen as the messages of the system do, but not where that app shows a film, presents or has a call, which is
  when it keeps the screen from going dark, and not over a game that covers the menu bar. There it comes only in the app
  of the agent. Windows says only that it is busy, which can also be a presentation, so there the window in front has to
  be the app's and fill its screen. It is in screenshots and shared screens like any other window. The person can keep
  it out of them, as far as the system allows that, in its menu.
- **Everything can be reached.** What an agent saved together is on one card, and what it changed with one call looks as
  on the card in the chat. All of it can be undone there. Three titles are in view, and the current one has its
  sentence. Each has its time, then the next one comes, and an answer goes on to the next at once. Of many the first
  five come by themselves, or all of them if that approves them. The arrows go back and forth through what the agent
  touched, and through nothing else. They keep their place, so they can be pressed without looking.
- **It is not a log.** A lookup or a single move is shown at most every 30 seconds, never when something new waits, and
  not at all when nothing was found.
- **Seen is what counts.** With automatic approval a memory is accepted six seconds after it came, more if it is long.
  Only time in which the page was visible counts, and pointing at the card stops it. One that did not fit, one that
  disagrees with another, or one nobody could see stays unconfirmed.
- The page (`web/src/float`) decides what is shown and for how long. The program gives it a window and a place
  (`src/float`), and the page can ask that window to show, hide, move, open the big window and end. It cannot go to
  another address.

## 9. What is left out

Teams, a hosted service, summaries, a graph database, automatic prompt injection, forgetting by itself, phone apps.
