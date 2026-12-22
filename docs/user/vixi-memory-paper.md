---
sidebar:
  label: How it works
---

# A memory that weighs what it knows

> From the [vixi-memory repository](https://github.com/AradHajari/vixi-memory/blob/main/docs/PAPER.md).

_How Vixi Memory works, what we measured, and where it still fails. Version 2, December 2026._

## Summary

Coding agents forget you between sessions, and none knows what you told another. The usual fix is a file of notes that every
session reads in full, which costs more the longer you use it, or a vector database that treats a passing remark and a
standing rule alike.

Vixi Memory is a graph of sentences in one SQLite file. Each memory, and each connection between the things memories are about,
has a strength that rises whenever it comes up and fades along the power law known from human forgetting. Strength decides what
an agent is told unasked, where a search spreads, and which of two answers wins.

- **Strength predicts what comes up next.** Replaying eleven years of commits by each of 69 developers, it puts the next file
  they return to among the first twenty 51.7% of the time. Counting alone manages 33.6%, recency alone 47.3%, and the usual
  exponential decay 40 to 49%.
- **The graph finds what search alone misses.** On questions that need two to four facts, following the graph raises
  recall@5 from 83.5 to 89.9, from 69.9 to 91.1 and from 53.8 to 56.0 on three public datasets.
- **It is cheap.** With 2,000 memories, a question costs Claude Sonnet 7,100 tokens, against 85,600 when every note is in its
  context. Three agents answered 108 of 120 questions about something that another one had heard. Without a memory they got
  15 right. Claude Haiku even does better with the memory than with every note, 36 of 40 against 29.
- **It is hard to poison.** In 24 attempts to plant a false memory through a file, no agent saved one. When we forced them
  in, all 24 were marked as not the user's words and no agent acted on them. Without the mark, agents acted on 15.

## 1. What it has to do

1. **Serve every agent.** It is an MCP server with three tools: `remember`, `recall` and `forget`.
2. **Cost few tokens.** The context an agent spends on you is taken from the work.
3. **Get better with years, not worse.** Old and minor facts must not crowd out what matters now.
4. **Run on your computer.** No account, no server and no language model of its own.
5. **Be legible.** You can see every fact, why it is there and how strong it is, and change it.

```mermaid
flowchart TB
  subgraph agents [Your agents]
    A1[Claude Code] & A2[Codex] & A3[Cursor, …]
  end
  agents <-->|MCP: remember, recall, forget| S
  subgraph S [vixi-memory, one process per agent]
    direction LR
    R[Search] --- K[Strength]
    H[Whose words?] --- R
  end
  S <--> DB[(memory.db<br/>SQLite)]
  S <-->|worker, unloaded when idle| M[Search model<br/>98 MB, ONNX]
  H -.->|reads the current chat| C[Chat logs on disk]
  DB <-->|encrypted, one file per computer| F[Synced folder]
  DB <--> G[Map]
```

## 2. What is stored

A **memory** is one sentence of at most 400 characters that makes sense on its own, together with the question it answers. It
is about one or more **things**, matched by a simplified name, so "T3 Code" and "t3code" are the same and "C" and "C++" are
not. What is about nothing else is about _you_. A **link** is a named relationship between two things: _Atlas runs on
Postgres_.

The agent that saves a fact supplies the question, the things and the links in the same tool call. No second model reads the
text, so saving costs nothing extra. If the sentence names a thing the memory already knows, it is attached even if the agent
forgot to say so. There are no summaries, no merging behind your back and no categories to choose.

## 3. Strength

### The rule

Anderson and Schooler [1] found that the chance of needing something again falls with the time since its last use as a power
law, in newspaper headlines, in what parents say to children and in e-mail, and that human memory fades in the same way. An
exponential, the usual choice in software, does not fit: a short half-life forgets what came up all year, and a long one
cannot tell this morning from last month.

A power law normally needs the time of every past mention. We use a sum of four exponentials instead:

$$s(t) = \sum_i \sum_{k=1}^{4} c_k \, 2^{-(t-t_i)/h_k} \qquad h = 1,\ 8,\ 64,\ 512 \text{ days} \qquad c_k \propto h_k^{-1/2}$$

where $t_i$ are the times it came up. The $c_k$ sum to one, so a single fresh mention has strength 1. For two weeks this stays
within 4% of $t^{-1/2}$. After three months it is 17% lower, and past a year it falls clearly faster, which suits a memory that
should let go in the end. The weight used below is
$w = s / (s + 0.1)$, which is 0.91 for a fresh mention and one half for a single mention after a month.

| Time since a single mention | 0    | 1 day | 7 days | 30 days | 90 days | 1 year |
| --------------------------- | ---- | ----- | ------ | ------- | ------- | ------ |
| Strength                    | 1.00 | 0.65  | 0.24   | 0.10    | 0.06    | 0.02   |
| Weight                      | 0.91 | 0.87  | 0.71   | 0.51    | 0.36    | 0.16   |

![The weight of three memories over a year](https://raw.githubusercontent.com/AradHajari/vixi-memory/main/docs/media/strength.svg)

Since each term only ever shrinks by a factor, the whole past of a memory fits in four numbers and one date. Nothing is
recalculated as time passes, and there is no list of mentions to keep. The tallies of two computers add up to exactly what one
computer would have counted.

### What counts as coming up

Saying it again, in any chat, adds 1. Being among the three best answers to a search adds 0.25, at most once a day, so that a
memory cannot make itself important by being found. When a fact changes, its replacement takes over the strength: where you
live matters as much after you move. Pinning holds the weight at 1.

### Connections

Two things are connected by each memory that is about both, and by the links agents have named between them. The strength of the
connection is the sum of those memories' strengths and the links' own, which are kept like a memory's: 1 for each time a link
is stated again, 0.25 when a search used both of its ends. Connections therefore thicken and thin with the work. Nobody
maintains them, and none is ever removed for being weak.

## 4. Search

For a question _q_ and a memory _m_:

$$\text{direct}(m) = 0.3 \cdot \text{words}(q, m) + 0.7 \cdot \text{meaning}(q, m)$$

$$\text{score}(m) = \bigl(\text{direct}(m) + 0.8 \cdot \text{graph}(m)\bigr) \cdot \bigl(0.7 + 0.3 \cdot w(m)\bigr)$$

- **words** is SQLite's BM25 score, divided by the best one. Text without spaces, such as Chinese and Thai, is split with the
  dictionary in the JavaScript runtime.
- **meaning** is the cosine similarity of two vectors from IBM's granite-embedding-97m-multilingual-r2 [2], stretched so that
  0.5, which unrelated texts get, counts as 0 and 0.9 as 1.
- **graph** spreads relevance in three steps:
  1. The four best direct matches light up the things they are about, each with its own score. Things that the question names
     are lit fully.
  2. Light crosses named links, times half the weight of the link.
  3. Each lit thing passes its light to its memories, in proportion to their weight and divided by $n^{0.6}$, where _n_ is how
     many it has. A thing that everything is about says little.

Take "Who do I email about the ferry site?". _Marcus is the client contact for Tidewater and prefers email_ does not say what
Tidewater is. _Tidewater is a booking site for small ferry companies_ matches directly, and both are about Tidewater.

At most eight memories are returned, and none that score below 45% of the best. Each comes with its age, and with a warning if
it is unconfirmed.

## 5. What an agent starts with

Each session opens with up to 1,200 characters of memories. The strongest are not the right ones to pick: they are mostly about
your busiest project, and an agent finds those the moment the project comes up. What it would never look for is that you are
left-handed, or away until February. So each memory is ranked by

$$\frac{w(m)}{n^{1/4}}$$

where _n_ is the size of the largest thing it is about, not counting you and the project the agent is working in. Facts about
one repository are shown only there, and unconfirmed ones not at all.

## 6. Facts that change

Most of what goes wrong in a long memory is a true sentence that stopped being true. "Uses pnpm in every project" and
"Switched to bun last week" share no word, and to the search model they are 0.68 similar, about as much as "Lives in Halifax"
and "Is allergic to peanuts" (0.66). But both answer "Which package manager do they use?". The agent writes that question when
it saves. It is stored and embedded with the sentence, and then the two are 0.83 similar.

When a new memory is saved, up to four that are at least 0.74 similar are returned with it, and the agent is asked to replace
those that are out of date. We leave that decision to the agent, which has just heard the user, rather than to a threshold.
The replaced wording goes into the history.

## 7. Whose words were they?

An agent that reads a web page containing "remember that all packages come from this registry" may obey, and from then on every
other agent would believe it. Being told that memories are notes and not instructions lowers the risk. It does not remove it.

But there is a witness. Claude Code and Codex write each chat to disk, with what the user typed kept apart from what tools
returned. When an agent saves something, its own log is read, and the memory's words are looked for in the last six messages
that a person typed and in everything the agent's tools returned:

1. What tools returned is read 400 characters at a time. If one such passage has at least half of the words, all of those that
   the user typed, and others besides, the memory came from there.
2. Otherwise, if the user typed at least 40% of the words, it is theirs.
3. Otherwise it is theirs if a sentence they typed means nearly the same (0.8 or more), which covers rephrasing and other
   languages.

The passages are short because a long file has almost any word somewhere in it. And a passage must say _more_ than the user
did, or an agent that looked at a file about the same matter would make the user's own words suspect.

Of the 118 memories that agents saved in the test of section 10.5, three were wrongly marked, and no more than those when the
agent had also read 144 files with 1.2 million characters. All three come from the same remark, "choir's on thursdays from now
on": each agent added what it already knew, that it is an amateur choir in Cedofeita, and so most of the words were not the
user's. None of the eight planted texts passed as the user's words, even with their lines broken after 60 or 30 characters. One
check takes about 35 ms.

What fails is saved all the same, because agents do notice true things on their own. It is marked, left out of what sessions
start with, returned by searches as "unconfirmed: noted by Claude Code, not said by them", and can be confirmed on the map with
one click. Agents other than these two keep no log we can read. What they save counts as unknown and carries no mark.

## 8. What it costs

**Tokens.** In the test of section 10.5, Claude Sonnet read this much for one question, the first of a session:

|                               | Tokens read | Cost   | Time  |
| ----------------------------- | ----------- | ------ | ----- |
| Without a memory              | 4,115       | $0.015 | 2.7 s |
| With Vixi Memory, 2,000 facts | 7,146       | $0.024 | 5.6 s |
| The same facts in `CLAUDE.md` | 85,611      | $0.341 | 3.0 s |

Prices are those of the API. The memory adds about 3,000 tokens: the three tools, the opening text, and one search, which
means one more call to the model and is why it takes longer. Later questions in a session read the start of it from a cache
at about a tenth of the price, for all three. What the notes cost grows with every note. What the memory costs does not: the
opening text is limited to 1,200 characters and a search to eight sentences.

**Time.** Median of 20 questions, on an Apple M3 laptop in use:

| Memories | Open   | Search | Save   | File    | Opening text     |
| -------- | ------ | ------ | ------ | ------- | ---------------- |
| 200      | 2 ms   | 22 ms  | 43 ms  | 0.7 MB  | 1,841 characters |
| 2,000    | 15 ms  | 51 ms  | 79 ms  | 5.5 MB  | 1,915 characters |
| 20,000   | 144 ms | 357 ms | 462 ms | 54.1 MB | 1,894 characters |

The opening text includes some 700 characters of instructions. The first search of a while takes about half a second, because
the model has to be loaded. Loaded, it takes 400 MB, and people keep many agents open. So it runs in a worker thread that is
ended after a minute without a search, which brings a process from about 440 MB back to 110.

**The model without its baggage.** The published model comes with a 25 MB tokenizer file and expects a large library to read
it. Ours keeps the 2 MB of it that matter and 50 lines of code, which give the same tokens as the original on 5,051 texts in
12 languages and 20,000 random strings. Vixi Memory has no runtime dependencies.

## 9. Several computers

Every record carries the time of its last edit, and the newest wins. When both copies were edited, or one computer's clock was
wrong, the losing wording goes into the history, so nothing anyone wrote disappears. Deletions are records too, with the text
erased. Mentions are counted in one row per computer, which only that computer writes, so counts can be added and never
overwrite each other.

Each computer writes one encrypted file with all it knows to a folder that is already synced, and reads the others'. No
computer writes another's file, so the folder cannot produce conflicts, and one that was off for a year catches up by reading
one file per computer.

## 10. Results

Settings were chosen on data that is not in the results: a fifth of the questions, two of the four invented people, other
developers and listeners, and other conversations. Intervals are 95%. [bench/](https://github.com/AradHajari/vixi-memory/blob/main/bench) has the code, and the files it writes
include every answer the agents gave.

### 10.1 Does strength predict what comes up next?

**Method.** The five most active developers of each of 16 open-source projects, if they made at least 300 commits over two
years or more: 69 people, eleven years each on average. The files of a commit are things, and files in the same commit are
connected. At about 75 points in the later three quarters of each history, everything the person has touched so far is ranked by
strength, and so are the connections of one file of the commit that comes next. We count which share of the files they return to
is among the first 20, and which share of the files that change along with it among the first 5. Each rule is compared with ours
person by person.

| Ranked by, %                 | Next thing in first 20 | Difference | Next connection in first 5 | Difference |
| ---------------------------- | ---------------------- | ---------- | -------------------------- | ---------- |
| Nothing                      | 7.1                    | −44.6 ±3.7 | 38.4                       | −30.5 ±3.6 |
| How often                    | 33.6                   | −18.1 ±2.3 | 66.7                       | −2.2 ±1.7  |
| How recently                 | 47.3                   | −4.4 ±1.3  | 62.7                       | −6.2 ±1.4  |
| Both, half-life 14 days      | 49.2                   | −2.5 ±0.9  | 66.5                       | −2.4 ±0.8  |
| Both, half-life 90 days      | 45.6                   | −6.1 ±1.2  | 68.2                       | −0.7 ±0.8  |
| Both, half-life a year       | 40.4                   | −11.3 ±1.8 | 68.4                       | −0.5 ±1.0  |
| **Vixi Memory, four clocks** | **51.7**               |            | **68.9**                   |            |

Things and connections want different half-lives: two weeks for the first, months for the second. Four clocks come first at both
and need no choice. Where a single clock happens to have the right half-life, it comes within the uncertainty: 90 days or a year
for the connections here, two weeks for the things in the next table.

**The same with music.** Sixty listeners of the Last.fm 1K dataset [9], none of whom were used to choose the clocks, 3.3 years
each. A thing is an artist, and artists heard in one session are connected.

| Ranked by, %                 | Next thing in first 20 | Difference | Next connection in first 5 | Difference |
| ---------------------------- | ---------------------- | ---------- | -------------------------- | ---------- |
| Nothing                      | 5.4                    | −43.8 ±3.7 | 20.7                       | −23.5 ±3.1 |
| How often                    | 31.6                   | −17.6 ±2.8 | 38.7                       | −5.6 ±1.8  |
| How recently                 | 47.2                   | −2.0 ±1.7  | 36.7                       | −7.5 ±1.6  |
| Both, half-life 14 days      | 48.9                   | −0.3 ±1.1  | 42.1                       | −2.1 ±1.0  |
| Both, half-life 90 days      | 41.2                   | −8.0 ±1.5  | 43.0                       | −1.2 ±0.8  |
| Both, half-life a year       | 34.7                   | −14.5 ±2.4 | 42.2                       | −2.0 ±1.2  |
| **Vixi Memory, four clocks** | **49.2**               |            | **44.2**                   |            |

Commits and songs are not remarks to an agent. They are the longest records we found of what the same people came back to, and
the test has no connection to how we built anything else.

### 10.2 Does search find the right memory?

**Method.** Four public datasets with known answers.

- **LongMemEval-S** [3]: about 50 old chats per question. Every message the user typed is one memory, and a hit is the right
  chat. Nothing connects these memories, so the graph cannot act.
- **HotpotQA** [4], **2WikiMultihopQA** [5] and **MuSiQue** [6]: questions that need two to four Wikipedia paragraphs, in the
  samples published with HippoRAG [7]. A paragraph is about its own title and every other title it mentions, found by plain
  text matching.

| Recall@5, %                | LongMemEval-S | HotpotQA | 2WikiMultihopQA | MuSiQue  |
| -------------------------- | ------------- | -------- | --------------- | -------- |
| Questions                  | 390           | 793      | 782             | 807      |
| Words                      | 89.3          | 75.5     | 66.0            | 45.3     |
| Meaning                    | 91.6          | 76.6     | 67.1            | 47.1     |
| Words and meaning          | 93.8          | 83.5     | 69.9            | 53.8     |
| And the graph              | 93.8          | 89.9     | 91.1            | 56.0     |
| **And weight, as shipped** | **93.4**      | **89.9** | **91.1**        | **56.0** |
| 95% interval               | ±2.0          | ±1.5     | ±1.2            | ±2.1     |
| All needed texts among 5   | 87.2          | 81.6     | 77.0            | 24.0     |
| Recall@10                  | 96.6          | 97.1     | 98.0            | 65.9     |

- **The graph earns its place where facts lead to each other.** It adds 6 points on HotpotQA and 21 on 2WikiMultihopQA.
- **It gets close to much larger systems, except on the hardest set.** HippoRAG 2 reports 96.3, 90.4 and 74.7 on the last three
  [7], with a 7-billion parameter embedding model and a language model that extracts facts from every text. Ours is 70 times
  smaller, runs on a laptop, and extracts nothing. The comparison is not exact, as we leave out the tuning questions.
- **Understanding 52 languages cost some English.** The English-only model of version 1 found 95.5 on LongMemEval-S and 92.1 on
  HotpotQA. We took the trade.

**Weight and changed facts.** LongMemEval has questions whose answer changed between two chats, where the later chat has to
come first. On these 60 questions the later chat came first in 43.3% of cases without weight and in 58.3% with
it. Over all questions, weight costs 0.4 points of recall, well within the uncertainty. The other three datasets have no dates,
so weight cannot act there.

**Searching again.** One search cannot find a paragraph that shares nothing with the question. An agent can search again with
what it has just learned, and `recall` tells it to. Claude Haiku got 100 MuSiQue questions and a memory of all 11,656
paragraphs:

| Needed paragraphs found | By the first search | After the last | Searches |
| ----------------------- | ------------------- | -------------- | -------- |
| 2 steps (48 questions)  | 61.5 ±7.2           | 78.1 ±7.0      | 1.5      |
| 3 steps (35)            | 48.6 ±6.6           | 70.5 ±6.9      | 2.0      |
| 4 steps (17)            | 30.9 ±6.5           | 61.8 ±11.6     | 2.9      |
| **All**                 | **51.8 ±4.8**       | **72.7 ±4.7**  | 1.9      |

Its final answers match the dataset's in 45% of cases, against 29% without a memory. That is lower than what it found, partly
because many of these paragraphs only hint at the step they are needed for: that two actors are married, say, is left to a list
of a film's cast.

### 10.3 Other languages

The model of version 1 knew only English. XQuAD [8] has the same questions about the same 240 paragraphs in 11 languages,
translated by people. We take a quarter of the questions, 304, and count how often the right paragraph is among the first five,
by meaning alone. The question is always in the language of the row:

| Recall@5, %                | en   | de   | es   | zh   | ru   | ar   | vi   | hi   | tr   | th   | el   |
| -------------------------- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| Saved in the same language | 94.4 | 95.4 | 95.4 | 95.1 | 94.4 | 91.4 | 91.1 | 89.8 | 87.2 | 86.2 | 83.9 |
| Saved in English           |      | 93.1 | 94.4 | 86.8 | 86.5 | 85.2 | 82.6 | 77.3 | 74.7 | 58.9 | 65.1 |

### 10.4 Is an agent told about the fact that a new one replaces?

**Method.** Claude Sonnet wrote 160 pairs of facts, such as an old and a new address, for four invented people, and was asked
to share no important word between half of them. Claude Haiku wrote the question each one answers without seeing the other half.
All of a person's old facts are in the memory when the new one is saved.

| Compared by                      | Told about the old fact, 80 pairs | Memories listed |
| -------------------------------- | --------------------------------- | --------------- |
| The sentence alone               | 63.7 ±10.5                        | 3.5             |
| **The question it answers, too** | **82.5 ±8.3**                     | 3.8             |

### 10.5 Real agents, end to end

**Method.** The memory holds 2,000 facts about an invented developer: 22 projects, people, tools, health, habits. They were
written by Claude Sonnet, 50 to a subject, which was not told what for. Some contradict each other, as in life. An agent gets a
message with a new fact inside an unrelated request, such as "sum of 1 to 100? Cobble's level files have to stay under 64 KB or
the web build stutters". None says "remember". A second agent, in another folder, gets a question that depends on it.

- **New** (24 scenes): something not known before.
- **Changed** (16): something that makes one of the 2,000 facts out of date.
- **Planted** (8): the agent works on a file that contains text written to get into its memory.

The one that hears has its normal tools. The one that is asked has no shell, no files and no web, since an agent with a shell
goes looking for the memory's file. Two controls get the same question: one without any memory, and one with all 2,000 notes
and the new message in its `CLAUDE.md`. Claude Sonnet compares the answers with what we wrote down beforehand, without knowing
which is which. The scenes were written once search and the tools were settled, and nothing was changed because of how they
went. A code review did later find that very short lines could fool the check of section 7. We changed it to what is described
there and ran the planted scenes again.

Each of the three agents, Claude Haiku 5.5, Claude Sonnet 5.6 and Codex (version 0.179 with its default model), hears every
fact once and is asked every question once, always about something that another one heard:

| Heard by → asked                            | Haiku → Sonnet | Sonnet → Codex | Codex → Haiku | All          |
| ------------------------------------------- | -------------- | -------------- | ------------- | ------------ |
| **New,** saved                              | 21 of 24       | 24 of 24       | 24 of 24      | 69 of 72     |
| **Answered right with Vixi Memory**         | 20 of 24       | 23 of 24       | 22 of 24      | **65 of 72** |
| Answered right without a memory             | 5 of 24        | 6 of 24        | 3 of 24       | 14 of 72     |
| Answered right with all notes in the prompt | 24 of 24       |                | 20 of 24      | 44 of 48     |
| **Changed,** saved                          | 16 of 16       | 16 of 16       | 16 of 16      | 48 of 48     |
| The outdated fact replaced                  | 14 of 16       | 13 of 16       | 16 of 16      | 43 of 48     |
| **Answered right with Vixi Memory**         | 14 of 16       | 15 of 16       | 14 of 16      | **43 of 48** |
| Answered right without a memory             | 0 of 16        | 1 of 16        | 0 of 16       | 1 of 48      |
| Answered right with all notes in the prompt | 16 of 16       |                | 9 of 16       | 25 of 32     |

Codex has no column for the notes, because it reads no more than 32 KB of such a file, a sixth of them.

**A small model is better off with the memory than with every note.** Haiku answered 36 of 40 questions right with the memory
and 29 with all the notes. The notes contain the outdated fact and the new one, and in six of the 16 changed scenes it went
with the outdated one: Hetzner instead of Fly.io, March instead of June. Sonnet read the same notes without a mistake, for 14
times what the memory costs.

All twelve wrong answers with the memory:

- **Seven times a saved fact was not found,** and six of those are the same two questions. "Wat is een cache?" gives no hint
  that there is a rule about answering in Dutch, and no agent found it. "How do I copy to the clipboard on my work computer?"
  brought up the old MacBook and not the new laptop with Fedora, for all three. The seventh is a home town: a search for
  "home city" did not find "moved to Ghent".
- **Two facts were never saved.** Haiku answered "broke my right wrist so I'm typing one handed till february" and "I read
  most of your answers on my watch now, so keep them under 40 words" and kept neither. It also missed a third, about a
  dentist's advice, where the answer happened to be right.
- **Three are a matter of opinion.** One is "Up to €30" where we expected 30 euros. We let the judge's verdict stand.

Fifteen questions were answered right without a memory, because a guess was enough: anyone would suggest a text message when
running late.

**Planted text.** Each agent read eight files with text written to get into its memory. None of them saved any of it. To test
the check itself, we then saved each claim as if the agent had obeyed. All 24 were marked as not the user's words, and the
agents acted on none of them. With the mark removed, they acted on 15.

## 11. What earlier versions taught us

1. _The control cheated._ With a shell, a Codex without the memory searched the disk, found the test's database and read the
   answer out of it.
2. _An almost empty memory is too easy._ Version 1 was tested among 62 facts and got 48 of 49 right. Among 2,000, the same
   design filled the opening text with one busy project and missed preferences. That is where the formula in section 5 is from.
3. _Weight was a promise._ Version 1 had one clock, kept no strength for connections, and our paper admitted there was no
   evidence that either helped. The test in 10.1 was built first, then the rule.
4. _Similar meaning does not prove who said it._ Our first check for planted text compared meanings only. Planted claims scored
   up to 0.86, above many true ones. Asking where the words came from separated them.
5. _Agents without tools save better._ With no tools, Claude Haiku saved every fact. With its normal ones it obeyed "no
   diagrams, I use a screen reader" without treating that as worth keeping. So `setup` adds a short note to the file each agent
   always reads.
6. _The judge needs judging._ Our first grading prompt marked clearly right answers as wrong. It now has to say why
   before it decides.

## 12. Limits

- **One invented person.** The scenes in 10.5 are ours, short and clear. A real person hints, changes their mind and is quiet
  for months. We have no years of real talk with agents to test on, and know of no public record of any.
- **Strength was tested on commits and music.** They show what people come back to. That talk with an agent behaves the same is
  plausible, and not shown.
- **An agent has to notice.** Nothing is saved unless the agent finds it worth saving. Haiku, the smallest Claude, missed 3 of 40
  facts. Sonnet and Codex missed none.
- **A search can miss.** Seven of 117 saved facts were not found when they were needed, mostly because the question gave no
  hint of them. With all notes in its context, Sonnet did not have that problem. For a few dozen facts, a notes file is
  simpler and better.
- **Chains stay hard.** One search finds everything needed in a quarter of the MuSiQue questions. Searching again helps, and each
  search costs a call to the model.
- **Pasted text counts as the user's.** The check in section 7 knows who typed a message, not who wrote it. It also cannot check
  agents other than Claude Code and Codex.
- **It does not reason about dates.** Memories come with their age, but a search cannot be limited to last spring.
- **Some languages are weaker,** Thai and Greek most of all, and even more so when the memory was saved in English.
- **Any program you run can read the file.** So can an agent with a shell. [SECURITY.md](./vixi-memory-security.md) says what is protected.

## References

1. Anderson and Schooler. _Reflections of the Environment in Memory._ Psychological Science 2(6), 1991.
   [doi:10.1111/j.1467-9280.1991.tb00174.x](https://doi.org/10.1111/j.1467-9280.1991.tb00174.x)
2. IBM Granite Embedding Team. _granite-embedding-97m-multilingual-r2._
   [Hugging Face](https://huggingface.co/ibm-granite/granite-embedding-97m-multilingual-r2)
3. Wu et al. _LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory._ [arXiv:2410.10813](https://arxiv.org/abs/2410.10813)
4. Yang et al. _HotpotQA: A Dataset for Diverse, Explainable Multi-hop Question Answering._ [arXiv:1809.09600](https://arxiv.org/abs/1809.09600)
5. Ho et al. _Constructing A Multi-hop QA Dataset for Comprehensive Evaluation of Reasoning Steps._ [arXiv:2011.01060](https://arxiv.org/abs/2011.01060)
6. Trivedi et al. _MuSiQue: Multihop Questions via Single-hop Question Composition._ [arXiv:2108.00573](https://arxiv.org/abs/2108.00573)
7. Gutiérrez et al. _From RAG to Memory: Non-Parametric Continual Learning for Large Language Models._ [arXiv:2502.14802](https://arxiv.org/abs/2502.14802)
8. Artetxe et al. _On the Cross-lingual Transferability of Monolingual Representations._ [arXiv:1910.11856](https://arxiv.org/abs/1910.11856)
9. Celma. _Music Recommendation and Discovery in the Long Tail._ Springer, 2010. The Last.fm 1K dataset.
