---
sidebar:
  label: Benchmarks
---

# Memory tools for AI, compared

> From the [vixi-memory repository](https://github.com/AradHajari/vixi-memory/blob/main/bench/compare/README.md).

December 2026. The same past sessions and the same questions for every tool. When an AI asks, does the evidence come
back, and how much does it have to read for it? Two of the three sets are long coding sessions, and one is short chats.
This is about the search in past sessions, and not about what was saved as a memory.

**Who made this, and what follows from it.** The Vixi Memory project made this comparison, and Vixi Memory is one of the
tools in it. Four things weigh in our favour, so read its numbers with them in mind:

1. **The search of Vixi Memory was tuned on these question sets**, in [the retrieval lab](https://github.com/AradHajari/vixi-memory/blob/main/bench/retrieval/RESULTS.md), including
   the point at which it says "Nothing relevant". The row "Vixi Memory before tuning" shows the same questions before
   that work. The other tools were not tuned by us. The makers of Funes publish these sets, so Funes knows them too.
2. **The questions ask for what a person or an agent said.** Vixi Memory keeps only that and leaves out tool output and
   reasoning. A question whose answer stands only in tool output cannot be found in Vixi Memory. These sets have few.
3. **Vixi Memory was changed after earlier rounds of this comparison**, and only its last version counts here. What changed
   is under [What this comparison changed in Vixi Memory](#what-this-comparison-changed-in-vixi-memory). The other projects
   had no such chance.
4. We know our own tool best. Each adapter in [adapters/](https://github.com/AradHajari/vixi-memory/blob/main/bench/compare/adapters) says how a tool was set up and from which page of
   its docs. If we use yours wrongly, please open an issue: one file has to change.

`funes-memory`, one of the three sets, holds sessions about building Funes and was made by the makers of Funes.

## In short

![Evidence found for the same tokens, funes-memory](https://raw.githubusercontent.com/AradHajari/vixi-memory/main/bench/compare/charts/funes-memory.png)
![Evidence found for the same tokens, sharegpt-en](https://raw.githubusercontent.com/AradHajari/vixi-memory/main/bench/compare/charts/sharegpt-en.png)
![Evidence found for the same tokens, swe-chat-pt](https://raw.githubusercontent.com/AradHajari/vixi-memory/main/bench/compare/charts/swe-chat-pt.png)

- **Funes finds most in one default call.** On funes-memory it finds 80% and Vixi Memory 61%. Its answers there are also
  more than five times as long: 5,336 tokens against 966 (medians over all 240 questions; the shares are
  over the 235 whose evidence can be checked). On the other two sets the difference is not clear.
- **For the same tokens it depends on the size.** In the first 1,000 tokens on funes-memory Vixi Memory finds 61%, Funes 54%
  and Funes with text only 56%; the last difference is not clear. Vixi Memory's default answer ends there. In 4,000
  tokens Funes finds 74% to 76%. An agent can ask Vixi Memory for 4,000 tokens too, and then it finds 77%: no clear
  difference.
- **On short chats** (sharegpt-en) the default answers of Vixi Memory, Funes, MemPalace, Longhand's search and ripgrep are
  close together: 92% to 99%. In the first 500 tokens Vixi Memory finds less than Funes there.
- **When the store does not hold the answer,** Vixi Memory says "Nothing relevant" for 46 to 70 of 100 questions. For all the
  others but one it shows some passages, a median of about 420 to 570 tokens, under the line "Weak matches: they may not
  answer this." We count the two apart. Every other tool returned something for all 100, a median of about 1,700 to
  8,300 tokens. They leave that judgement to the agent; Funes shows a score with each hit. The points at which
  Vixi Memory says so were tuned on these questions. The warning also stands above 19 of the 376 answers to questions that
  the store can answer, and 7 of those 19 hold the evidence.

**Where Vixi Memory loses or ties:**

- One default call on funes-memory: 19 points behind Funes, 20 behind Funes with text only.
- The first 4,000 tokens of the default answer on funes-memory: 13 and 15 points behind. Vixi Memory's has only 1,000.
- The first 500 tokens, cut at the exact token: 14 points behind Funes with text only on funes-memory, 15 behind Funes
  on sharegpt-en. Cut at whole hits on sharegpt-en, 26 behind ripgrep. Vixi Memory puts passages in order of time and not
  the best first, so that an agent sees which of two statements is the newer one. That has a price here: of the 143
  answers on funes-memory that hold the evidence, 21 have it in their first passage. Vixi Memory before tuning showed
  fewer passages and did better here: 89% on sharegpt-en, now 70%.
- Search and then opening hits up to 4,000 tokens on funes-memory: 7 points behind Funes, 9 behind Funes with text only.
- Whole default answers on Portuguese and short chats: no clear difference to Funes. Short chats: none to MemPalace,
  Longhand's search and ripgrep either.
- Time for a question: about 120 ms on every set. MemPalace takes 10, agentmemory 5 to 18, ai-memory 21 to 37 and
  Longhand's search 19 to 27. Funes is faster on short chats, 81, and about the same on the two sets of long sessions.
- Taking in 2,000 short chats: 31 seconds. agentmemory takes 14 and Funes 20.
- Memory: 979 MB resident while answering. MemPalace and ai-memory need about 400. By macOS's own count, the footprint,
  Vixi Memory has 496 MB after the questions, MemPalace 357 and ai-memory 277. Six minutes later Vixi Memory has 31 MB, the
  least of all, but 560 are still resident: more than ai-memory, MemPalace and Longhand.
- Vixi Memory does not name the session a passage comes from. Funes, agentmemory, MemPalace, ai-memory and Longhand do.

## What was asked, and of whom

| Set          | Questions              | Sessions | What it is                                                |
| ------------ | ---------------------- | -------- | --------------------------------------------------------- |
| funes-memory | 240, of which 235 used | 139      | Long coding sessions in which Funes was built, in English |
| sharegpt-en  | 100                    | 2,000    | Short chats about code, in English                        |
| swe-chat-pt  | 36                     | 153      | Long coding sessions, in Portuguese                       |

They come from [recall-eval](https://huggingface.co/datasets/huggingface/recall-eval). Each question names the messages
that answer it. We write each session as a Claude Code transcript, the one format that every tool here can read, with
each message, tool call and tool output in its place. The chats of sharegpt have no dates, so they get made-up ones.
All sessions of a set belong to one project, so that sorting by project neither helps nor hurts.

Every tool runs as its makers publish it, with default settings, and is asked over MCP as an agent would ask it: one call
to its search, with the question and nothing else. Where a tool offers two searches, both are asked.

| Tool                                                   | Version | How the sessions got in                                     |
| ------------------------------------------------------ | ------- | ----------------------------------------------------------- |
| Vixi Memory                                            | 0.1.0   | It reads them by itself                                     |
| [Funes](https://github.com/huggingface/funes)          | 1.15.0  | The converter of its Claude integration, then `funes index` |
| [MemPalace](https://github.com/MemPalace/mempalace)    | 3.12.1  | `mempalace mine … --mode convos`                            |
| [agentmemory](https://github.com/rohitg00/agentmemory) | 0.9.40  | `agentmemory import-jsonl`                                  |
| [ai-memory](https://github.com/akitaonrails/ai-memory) | 3.8.3   | `ai-memory backfill`, once for each session                 |
| [Longhand](https://github.com/Wynelson94/longhand)     | 1.3.2   | `longhand ingest`                                           |
| [ripgrep](https://github.com/BurntSushi/ripgrep)       | 16.0.0  | Nothing to do: it searches the transcripts themselves       |

Vixi Memory was called Nightbook up to version 0.2, so its adapter, its files in [results/](https://github.com/AradHajari/vixi-memory/blob/main/bench/compare/results) and the commands
at the end say `nightbook`. Version 0.1.0 was measured shortly before its release, at commit
`a19d57bb8d5296344ad3a0559ad3a3a48529a57b`. The public repository starts later, so that commit is not in it: install the
tag `v0.1.0`. Three earlier builds had answered the same questions. The last two of them gave the same answers, letter
by letter. In the one before, 10 of the 376 default answers were different, because titles of sessions were not yet cut
after a whole word, and no result changed.

ripgrep stands for an agent without a memory tool: the question's words, without the common ones, over the raw files.
"Most words first" puts the messages with the most different words on top, "newest first" the latest. Both stop at 4,000
tokens. A real agent would search again with better words, so this is a floor and not what an agent can reach.

## How it was measured

- **Evidence found.** We strip the answer and the gold messages to letters and digits. The evidence is there if 80 of
  them in a row from a gold message stand in the answer, and span at least five words, so that a long file path does not
  count. Pieces that also occur in several other messages do not count either. This proves that a part of the right
  message came back. It does not prove that the part holds the answer. A second table asks for 200 characters in a row,
  which is hard on tools that shorten messages.
- **An exception for short messages.** A gold message of 25 to 79 letters and digits has no 80 in a row. Without an
  exception, 8 questions whose gold messages are all that short could not be scored. So such a message must be in the
  answer whole, and the program does not count its words. There are 38 of them, and each has five words or more, so
  counting would change no result. Gold messages with fewer than 25 are not used: too little to prove anything.
- **Five questions are left out**, all of funes-memory. Their only gold message is a tool call without a word of text, so
  there is nothing to compare. Vixi Memory does not keep tool calls, so leaving them out favours it a little: if another
  tool found all five and Vixi Memory none, the difference between them would grow by about 2 points.
- **One call, and opening.** Some tools return whole passages, others return pointers for the agent to open. So there are
  two tables: one default call; and the search followed by the tool's own "open" call for each hit, in the order shown,
  until 4,000 tokens have been read.
- **The same tokens for all.** An answer of 5,000 tokens can hold more than one of 1,000. So each answer is also cut to
  500, 1,000, 2,000 and 4,000 tokens, in two ways. _Whole hits_, as in the charts: after the last hit that fits, in the
  tool's own order. This favours tools with short hits, such as Vixi Memory: the first hit of Funes on funes-memory has a
  median of 754 tokens and one of MemPalace 604, so little of theirs fits in 500. _The exact token_: also in the middle
  of a hit. This favours tools with long hits, because half a hit counts. A table shows how long the hits are.
- **Boilerplate does not count.** Text that Claude Code adds to messages by itself, such as which file is open, is left out
  of the gold messages.
- **Tokens** are counted with `o200k_base`. "Tokens in every session" is what the tool's definitions and instructions
  cost before anything is asked. Agents that load tool definitions only when needed pay less.
- **Intervals** are paired bootstrap 95% intervals, 10,000 resamples of whole sessions with all their questions.
- **Checked by hand.** We read 30 cases for each tool that is asked by default, half of them misses where there were
  enough, and looked at what matched; for Vixi Memory once more after its last run. One hit in the first round was a long
  file path and not evidence. Another was a note that Claude Code adds by itself. Pieces of fewer than five words and
  such notes no longer count, and everything was scored again: these two verdicts changed and no others. We found no
  other wrong one.
- **Complete stores.** After each import we compared what the tool says it holds with what we gave it. All sessions are in.
- **Questions about something else.** 100 questions from another set, whose sessions the store does not hold.
- **Apart from this person's files.** Each tool and set has a home folder of its own, and macOS's `sandbox-exec` keeps the
  tool out of the rest. While the questions are asked, only this computer can be reached. Usage data is switched off
  with `DO_NOT_TRACK=1` and each tool's own switch.

## Results

<!-- tables -->

Share of the questions whose evidence came back. With intervals, for whole hits, and for other settings: [TABLES.md](https://github.com/AradHajari/vixi-memory/blob/main/bench/compare/TABLES.md).
The shares are over the questions whose evidence can be checked, the median of the tokens is over all that were asked.
Only on funes-memory do the two differ: 235 and 240.

**funes-memory**

| Tool                      | Default answer, of 235 | Its tokens, median of 240 | Its first 1,000 tokens | Its first 4,000 tokens | With hits opened, first 4,000 | Says that it has nothing, when it has nothing |
| ------------------------- | ---------------------- | ------------------------- | ---------------------- | ---------------------- | ----------------------------- | --------------------------------------------- |
| Vixi Memory               | 61%                    | 966                       | 61%                    | 61%                    | 67%                           | 60 of 100, 39 more with a warning             |
| Funes                     | 80%                    | 5,336                     | 54%                    | 74%                    | 74%                           | 0 of 100                                      |
| Funes, text only          | 81%                    | 5,654                     | 56%                    | 76%                    | 76%                           | 0 of 100                                      |
| MemPalace                 | 34%                    | 2,705                     | 22%                    | 34%                    | 34%                           | 0 of 100                                      |
| agentmemory               | 26%                    | 3,777                     | 19%                    | 26%                    | 26%                           | 0 of 100                                      |
| agentmemory, smart search | 12%                    | 2,286                     | 12%                    | 12%                    | 32%                           | 0 of 100                                      |
| ai-memory                 | 0%                     | 1,952                     | 0%                     | 0%                     | 10%                           | 0 of 100                                      |
| Longhand                  | 24%                    | 4,876                     | 6%                     | 14%                    | 14%                           | 0 of 100                                      |
| Longhand, search          | 31%                    | 3,285                     | 22%                    | 31%                    | 32%                           | 0 of 100                                      |
| ripgrep, most words first | 17%                    | 4,000                     | 10%                    | 17%                    | 17%                           | 0 of 100                                      |
| ripgrep, newest first     | 1%                     | 4,000                     | 0%                     | 1%                     | 1%                            | 0 of 100                                      |

**sharegpt-en**

| Tool                      | Default answer, of 100 | Its tokens, median of 100 | Its first 1,000 tokens | Its first 4,000 tokens | With hits opened, first 4,000 | Says that it has nothing, when it has nothing |
| ------------------------- | ---------------------- | ------------------------- | ---------------------- | ---------------------- | ----------------------------- | --------------------------------------------- |
| Vixi Memory               | 97%                    | 910                       | 97%                    | 97%                    | 100%                          | 70 of 100, 30 more with a warning             |
| Funes                     | 99%                    | 3,256                     | 94%                    | 99%                    | 99%                           | 0 of 100                                      |
| Funes, text only          | 99%                    | 3,256                     | 94%                    | 99%                    | 99%                           | 0 of 100                                      |
| MemPalace                 | 97%                    | 2,505                     | 93%                    | 97%                    | 97%                           | 0 of 100                                      |
| agentmemory               | 87%                    | 3,360                     | 82%                    | 87%                    | 87%                           | 0 of 100                                      |
| agentmemory, smart search | 12%                    | 2,234                     | 12%                    | 12%                    | 89%                           | 0 of 100                                      |
| ai-memory                 | 0%                     | 1,918                     | 0%                     | 0%                     | 94%                           | 0 of 100                                      |
| Longhand                  | 61%                    | 4,100                     | 55%                    | 61%                    | 61%                           | 0 of 100                                      |
| Longhand, search          | 94%                    | 2,996                     | 90%                    | 94%                    | 96%                           | 0 of 100                                      |
| ripgrep, most words first | 92%                    | 4,000                     | 81%                    | 92%                    | 92%                           | 0 of 100                                      |
| ripgrep, newest first     | 5%                     | 4,000                     | 2%                     | 5%                     | 5%                            | 0 of 100                                      |

**swe-chat-pt**

| Tool                      | Default answer, of 36 | Its tokens, median of 36 | Its first 1,000 tokens | Its first 4,000 tokens | With hits opened, first 4,000 | Says that it has nothing, when it has nothing |
| ------------------------- | --------------------- | ------------------------ | ---------------------- | ---------------------- | ----------------------------- | --------------------------------------------- |
| Vixi Memory               | 83%                   | 994                      | 83%                    | 83%                    | 94%                           | 46 of 100, 54 more with a warning             |
| Funes                     | 89%                   | 4,386                    | 75%                    | 89%                    | 89%                           | 0 of 100                                      |
| Funes, text only          | 92%                   | 4,374                    | 81%                    | 92%                    | 92%                           | 0 of 100                                      |
| MemPalace                 | 58%                   | 2,454                    | 53%                    | 58%                    | 58%                           | 0 of 100                                      |
| agentmemory               | 69%                   | 3,520                    | 56%                    | 69%                    | 69%                           | 0 of 100                                      |
| agentmemory, smart search | 3%                    | 2,149                    | 3%                     | 3%                     | 67%                           | 0 of 100                                      |
| ai-memory                 | 0%                    | 2,232                    | 0%                     | 0%                     | 19%                           | 0 of 100                                      |
| Longhand                  | 53%                   | 5,116                    | 17%                    | 28%                    | 28%                           | 0 of 100                                      |
| Longhand, search          | 47%                   | 2,458                    | 36%                    | 47%                    | 50%                           | 0 of 100                                      |
| ripgrep, most words first | 33%                   | 4,000                    | 17%                    | 33%                    | 33%                           | 0 of 100                                      |
| ripgrep, newest first     | 0%                    | 4,000                    | 0%                     | 0%                     | 0%                            | 0 of 100                                      |

<!-- end -->

## Time, memory, disk and network

Measured one tool at a time on one Mac. Questions: 50 of each set, or all 36 of the Portuguese one, after ten to warm
up, after each of three fresh starts, with no other computer reachable. Taking in: three fresh imports of the 2,000
chats of sharegpt-en with the models already on the disk. The numbers are medians of the three. Memory is for
funes-memory and counts every process that the tool started, also six minutes after 20 questions, because some tools give
memory back when nobody asks. ripgrep's times include the small Python program that sorts its hits.
[TABLES.md](https://github.com/AradHajari/vixi-memory/blob/main/bench/compare/TABLES.md) has each repeat and how busy the Mac was. In resident
memory, what two processes of a tool share counts twice. Disk is without the models.

**Vixi Memory was measured later than the others.** All tools were measured from 01:00 to 02:29 on 28 December 2026. That
showed that Vixi Memory did not give memory back. This was changed, and Vixi Memory's rows were measured again on the final
program, from 07:39 to 07:54. The rows of the other tools are from the night. The last two columns are from one more run for
all tools, side by side, from 07:56 to 08:03. The Mac is an Apple M5 Max with 18 cores and 128 GB.

It was not equally quiet. In the night another project's virtual machine ran the whole time, for every tool alike, and the
load just before each repeat of the questions was between 2.2 and 7.9. In the morning that machine was off, two services of
macOS used about one core, and the load was between 2.7 and 4.2. For Vixi Memory, which we have from both, it made little
difference to the times. The memory differs because of the change:

| Vixi Memory                                                   | In the night, before the change | In the morning, final |
| ------------------------------------------------------------- | ------------------------------- | --------------------- |
| ms a question, median: funes-memory, sharegpt-en, swe-chat-pt | 122, 118, 121                   | 123, 119, 121         |
| Seconds to take in sharegpt-en                                | 33                              | 31                    |
| MB resident while answering                                   | 1,059                           | 979                   |
| MB resident six minutes later                                 | 1,056                           | 560                   |

**What the memory numbers count.** Resident memory still includes what a program has freed and macOS can take at any time. The
footprint, which Activity Monitor shows as "Memory", leaves that out, but has what the graphics processor uses: about half
of what Funes has six minutes later.

Connections were watched during the fresh imports and 20 questions after them, with usage data switched off as described
above. A proxy wrote down which hosts a tool asked for and refused Hugging Face. Funes keeps to the proxy, so its other
ways out were closed. For the rest we also looked at the open sockets again and again; a connection past the proxy that
lasted less than about 50 milliseconds could have been missed.

We saw no tool connect to another computer while it answered. While storing, three asked for one. Funes asks Hugging Face
about its models although they are there, and works without an answer. Longhand asks pypi.org whether there is a newer version;
its docs say so, and `LONGHAND_NO_UPDATE_CHECK=1` turns it off. agentmemory's engine, `iii`, connects to api.workers.iii.dev and
to an address that we could not name, with its usage data switched off. We did not look at what it sends.

<!-- times -->

| Tool                      | funes-memory: ms a question, median / p95 | sharegpt-en: ms a question, median / p95 | swe-chat-pt: ms a question, median / p95 | Seconds to take in sharegpt-en | MB on disk for it | MB resident while answering | MB resident six minutes later | MB footprint: after the questions / six minutes later |
| ------------------------- | ----------------------------------------- | ---------------------------------------- | ---------------------------------------- | ------------------------------ | ----------------- | --------------------------- | ----------------------------- | ----------------------------------------------------- |
| Vixi Memory               | 123 / 143                                 | 119 / 147                                | 121 / 161                                | 31                             | 19                | 979                         | 560                           | 496 / 31                                              |
| Funes                     | 128 / 142                                 | 81 / 91                                  | 122 / 240                                | 20                             | 331               | 1,307                       | 1,298                         | 2,381 / 1,813                                         |
| Funes, text only          | 91 / 204                                  | 77 / 88                                  | 92 / 228                                 | the same store                 | the same store    | 1,297                       | the same program              | the same program                                      |
| MemPalace                 | 10 / 13                                   | 10 / 11                                  | 10 / 11                                  | 104                            | 91                | 422                         | 381                           | 357 / 290                                             |
| agentmemory               | 16 / 27                                   | 6 / 7                                    | 18 / 28                                  | 14                             | 48                | 1,336                       | 1,028                         | 1,192 / 707                                           |
| agentmemory, smart search | 14 / 26                                   | 5 / 7                                    | 17 / 24                                  | the same store                 | the same store    | 1,363                       | the same program              | the same program                                      |
| ai-memory                 | 31 / 52                                   | 21 / 24                                  | 37 / 46                                  | 312                            | 140               | 379                         | 215                           | 277 / 158                                             |
| Longhand                  | 154 / 244                                 | 112 / 1,083                              | 146 / 249                                | 122                            | 128               | 1,241                       | 408                           | 917 / 347                                             |
| Longhand, search          | 27 / 127                                  | 19 / 40                                  | 24 / 128                                 | the same store                 | the same store    | 1,619                       | the same program              | the same program                                      |
| ripgrep, most words first | 481 / 1,486                               | 52 / 67                                  | 1,647 / 2,101                            | –                              | –                 | –                           | –                             | –                                                     |
| ripgrep, newest first     | 480 / 1,482                               | 50 / 63                                  | 1,629 / 2,095                            | –                              | –                 | –                           | –                             | –                                                     |

| Tool        | Set         | While storing                                             | While searching |
| ----------- | ----------- | --------------------------------------------------------- | --------------- |
| Vixi Memory | sharegpt-en | no                                                        | no              |
| Funes       | sharegpt-en | yes: huggingface.co (refused by us)                       | no              |
| MemPalace   | sharegpt-en | no                                                        | no              |
| agentmemory | sharegpt-en | yes: iii → 172.64.80.1:443, iii → api.workers.iii.dev:443 | no              |
| ai-memory   | sharegpt-en | no                                                        | no              |
| Longhand    | sharegpt-en | yes: pypi.org                                             | no              |

<!-- end -->

## What this comparison changed in Vixi Memory

Vixi Memory was measured twice before its release. The second round showed two faults that were then worked on. That
version, and the one in the rows "Vixi Memory before tuning", are from before Vixi Memory was published, so nobody else can
repeat those numbers.

| Fault                                                                                                                                                                    | Set          | Second round             | 0.1.0                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ------------------------ | ------------------------ |
| Opening a hit with `read` did not show the passage that was found, because a long message was shown from its start. Counted: opened passages that begin inside a message | funes-memory | 22 of 185                | 0 of 206                 |
|                                                                                                                                                                          | sharegpt-en  | 0 of 40                  | 0 of 77                  |
|                                                                                                                                                                          | swe-chat-pt  | 3 of 13                  | 0 of 21                  |
| Default answers over their limit of 1,000 tokens                                                                                                                         | funes-memory | 36 of 240, at most 1,107 | 17 of 240, at most 1,034 |
|                                                                                                                                                                          | sharegpt-en  | 0 of 100                 | 6 of 100, at most 1,048  |
|                                                                                                                                                                          | swe-chat-pt  | 17 of 36, at most 1,115  | 17 of 36, at most 1,065  |

So the first fault is gone. The second is smaller but not gone: Vixi Memory estimates tokens and does not count them with
`o200k_base`. 6, 3 and 11 answers are more than 1% over.

Between the two Vixi Memory also began to show weak matches with a warning where it said "Nothing relevant" before.

The measurement of time and memory showed one more fault. Vixi Memory drops its search models after five minutes without a
question, but the memory did not go back to macOS: 1,056 MB were resident six minutes after the last question. Now it is 560.

What the changes to the answers did to the results, second round → 0.1.0:

|                                        | funes-memory   | sharegpt-en | swe-chat-pt |
| -------------------------------------- | -------------- | ----------- | ----------- |
| Default answer                         | 61% → 61%      | 96% → 97%   | 86% → 83%   |
| Its first 500 tokens                   | 38% → 37%      | 87% → 70%   | 67% → 64%   |
| With hits opened, first 4,000          | 70% → 67%      | 100% → 100% | 92% → 94%   |
| Budget of 4,000 tokens                 | 75% → 77%      | 96% → 97%   | 89% → 89%   |
| "Nothing relevant" when it has nothing | 94 → 60 of 100 | 99 → 70     | 96 → 46     |

## Notes on each tool

What we had to find out, so that nobody is scored on a broken set-up.

- **agentmemory** keeps at most 400 characters of an imported message, its beginning and its end. That is why it does well
  at 80 characters in a row and not at 200. `memory_recall` is its plain search. Its recall skill says to use
  `memory_smart_search` for open questions and to expand hits, so both are scored. The import command gives up after two
  minutes, so with local embeddings we import in small batches and wait for the server. After a start it needs up to 18
  seconds to build its keyword index. We ask only when its status page says that this is done: without that wait it found
  73 instead of 87 on sharegpt-en. Its local model is kept inside the npm package, which must be writable. If it is not,
  the tool stores no vectors and says so only in its log. We made that mistake first; its results here are from after it.
- **ai-memory** answers with pages: one for each session, with every reply cut to about 80 characters. The words
  themselves are in the session's observations, which the agent opens. So its one-call score is near zero by design, and
  the table with opening is the one to look at. Opening shows the observations that contain any of the words, in order of
  time, so in a session of hundreds of messages the right one is often not among the first. We tried 21 ways to open on
  the questions themselves and use the one that found most, which favours ai-memory a little. Without
  `workspace` and `project` its search returned nothing here, so we pass them, as its instructions say. Its transcripts
  say `/Users/` where they said `/home/`: macOS answers slowly for `/home`, and tool calls were dropped because of it.
- **Longhand** 1.3.2, installed fresh on 27 December 2026, fails on every file, because tokenizers 1.0.1 no longer has what
  its chromadb 0.6.3 calls. We install `tokenizers<1`. Its `recall` returns summaries of stretches of a session, its
  `search` returns messages. Both are scored.
- **MemPalace** uses an English model by default. Its README recommends EmbeddingGemma, which knows 100 languages.
  We ran that one on two sets. On funes-memory it was left out for lack of time: it stores about four passages a second
  here on the processor, which its README says is what to expect on a Mac. We pass `--no-llm` to `init`, which otherwise
  looks for a local Ollama.
- **Vixi Memory** gives a hit an id such as `[k3ts8x2m:4]` when the match is further on in a long message; the adapter hands
  the whole id to `read`. `recall` is asked with its default budget of 1,000 tokens, and once more with its largest, 4,000.
- **Funes** is asked in two ways: as is, and with `block_type: text`, which its skill recommends when looking for
  decisions. The Portuguese set uses `--multilingual`, as its docs say. Its first search needs the network, to download
  the reranker.
- **Memorix** 2.6.0 is not scored. We found no documented way to give it past sessions: `memorix ingest` takes git history
  and images, `memorix transfer` its own exports, and its hooks only see new sessions.
  [Its set-up guide](https://github.com/AVIDS2/memorix/blob/5742d931666ed250b3f988ceea04ba899fbdfeca/docs/SETUP.md#L642)
  says "This transfers stored memory artifacts, not private chat history from an IDE vendor."

## Tools that were not measured

These need a language model to turn a session into memories. We did not run them, so nothing here says how well they find
things. The table comes from their docs in December 2026; each link goes to the line.

| Tool                                                   | Model needed when storing                                                                                                                                                                                                                                                                           | Where the data is                                                                                                                                 | How computers share it                                                                                                                         | Encryption the docs mention                                                                                                        | Licence    |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| [claude-mem](https://github.com/thedotmack/claude-mem) | [Yes](https://github.com/thedotmack/claude-mem/blob/486c4d7b7c80bd75897b4b89d739d0d12c35e7c2/docs/public/configuration.mdx#L172): Claude, Codex, Gemini, OpenRouter or a compatible one                                                                                                             | [`~/.claude-mem`, SQLite](https://github.com/thedotmack/claude-mem/blob/486c4d7b7c80bd75897b4b89d739d0d12c35e7c2/README.md#L151)                  | [Cloud Sync](https://github.com/thedotmack/claude-mem/blob/486c4d7b7c80bd75897b4b89d739d0d12c35e7c2/README.md#L147), paid, off by default      | None found for memories                                                                                                            | Apache-2.0 |
| [Mem0](https://github.com/mem0ai/mem0)                 | [Yes](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/README.md#L197). [`infer=False`](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/docs/core-concepts/memory-operations/add.mdx#L42) stores text as it is                             | [Qdrant and SQLite](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/docs/open-source/overview.mdx#L57), or its cloud | A server of your own, or its cloud                                                                                                             | None found for memories                                                                                                            | Apache-2.0 |
| [Hindsight](https://github.com/vectorize-io/hindsight) | [Yes](https://github.com/vectorize-io/hindsight/blob/fc7ea87f381ddba852e4038da6d8fb1539415ec7/README.md#L305); [local ones work](https://github.com/vectorize-io/hindsight/blob/fc7ea87f381ddba852e4038da6d8fb1539415ec7/README.md#L84)                                                             | PostgreSQL, [also embedded](https://github.com/vectorize-io/hindsight/blob/fc7ea87f381ddba852e4038da6d8fb1539415ec7/README.md#L77)                | One server, or its cloud                                                                                                                       | None found for memories                                                                                                            | MIT        |
| [Graphiti](https://github.com/getzep/graphiti)         | [Yes](https://github.com/getzep/graphiti/blob/6a2a9daa06ea75c8e6f3aec362aba04273db78a9/README.md#L167)                                                                                                                                                                                              | [Neo4j, FalkorDB, Neptune or Relate](https://github.com/getzep/graphiti/blob/6a2a9daa06ea75c8e6f3aec362aba04273db78a9/README.md#L165)             | One database server                                                                                                                            | None found; up to the database                                                                                                     | Apache-2.0 |
| [codemem](https://github.com/kunickiaj/codemem)        | [Yes](https://github.com/kunickiaj/codemem/blob/f38f8801b882fdd23dd47ac002fe9556d4bcab31/README.md#L132) for memories. [Importing past Pi sessions](https://github.com/kunickiaj/codemem/blob/f38f8801b882fdd23dd47ac002fe9556d4bcab31/docs/user-guide.md#L785) and searching their text needs none | [SQLite on the computer](https://github.com/kunickiaj/codemem/blob/f38f8801b882fdd23dd47ac002fe9556d4bcab31/README.md#L12)                        | [Directly between computers](https://github.com/kunickiaj/codemem/blob/f38f8801b882fdd23dd47ac002fe9556d4bcab31/README.md#L11), off by default | [In transit](https://github.com/kunickiaj/codemem/blob/f38f8801b882fdd23dd47ac002fe9556d4bcab31/docs/direct-sync-encryption.md#L3) | MIT        |

"None found" means that we searched the docs at that commit for it, not that there is none.

## Limits

- Three sets, one of them small. The Portuguese set has 36 questions from 20 sessions: only large differences show.
- We ask the question as it is written. A real agent rewrites it and asks again. That helps every tool, and helps those
  most whose search goes by words.
- "Evidence found" checks that text came back, not that an agent then answers correctly.
- Everything sits in one project. Tools that rank by project or by files get no use out of that here.
- Tools were tested on what they do with past sessions. What they do with notes, hooks, live sessions, teams or a graph is
  not measured, and for some of them that is the main thing.
- One Mac, one day. Releases move fast: the versions are in the table above.

## Repeat it

macOS on Apple silicon, with [uv](https://docs.astral.sh/uv/), Node, git and, for Vixi Memory, Rust. Everything goes to
`~/nbc` (or `$COMPARE_ROOT`).

```sh
uv venv ~/nbc/venv && uv pip install -p ~/nbc/venv/bin/python pyarrow tiktoken numpy psutil matplotlib
git clone https://huggingface.co/datasets/huggingface/recall-eval ~/nbc/data/recall-eval   # needs git-lfs
P=~/nbc/venv/bin/python

$P run.py nightbook            # install, take in the three sets, ask, ask about something else
$P run.py funes
$P run.py mempalace
$P run.py agentmemory
$P run.py ai-memory
$P run.py longhand
$P run.py rg-best
# a second way of asking uses the first one's store: funes-text, agentmemory-smart, longhand-search, rg-newest,
# nightbook-4000. Other models: mempalace-gemma, agentmemory-local, ai-memory-e5.

$P run.py time nightbook       # one tool at a time, on a quiet computer
$P run.py fresh nightbook sharegpt-en
$P run.py rest nightbook funes-memory
$P handcheck.py nightbook      # 30 cases to read
$P run.py report write         # the tables and charts above
```

[results/](https://github.com/AradHajari/vixi-memory/blob/main/bench/compare/results) has a line for each question and tool: found or not, within how many tokens, and how many tokens came
back. The text itself stays in `~/nbc/raw`, because it belongs to other people.
