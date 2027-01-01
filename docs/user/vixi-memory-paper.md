---
sidebar:
  label: Paper
---

# What must a shared AI memory keep?

> From the [vixi-memory repository](https://github.com/AradHajari/vixi-memory/blob/main/docs/PAPER.md).

**A preregistered comparison on logs of coding sessions, and Vixi Memory, an open-source memory that is local, verbatim, and shared
across AI providers and devices without a server**

Arad Hajari · December 2026 · code, data and logs: this repository

## Abstract

An AI forgets what it was told in another chat, and one of another provider never heard it, although the logs on the person's
computer can hold every word. A memory built on those logs and shared by all of them has to decide what to index, how to fit it
into few tokens, when to say nothing, and how to reach a person's other computers. We take the four in turn. The logs of our study
are those of coding sessions, and the study says nothing about other work. **(1)** The log of a coding session is mostly reasoning, tool
calls and tool output; the conversation is 4% of its bytes. In a preregistered study on 1,143 questions about 59 public projects, an index of
the conversation alone takes 6% of the space of an index of everything. Whether it is as accurate at the same 1,000 tokens stayed
open: it was 0.7 points worse (95% interval −3.6 to +2.1), and 1.8 worse (−4.4 to +0.8) than an index of everything that gives tool text at most half of the room,
and we had asked for at most 3. Questions whose answer is only in tool output are its clear weakness. **(2)** In 676 public questions, small models
that run on a laptop's CPU gain more from _what they are shown_ than from their size. A small reranker brings gold evidence into a
500-token budget for 9.9 points more of the questions when it reads an agent's answer together with what the person had asked, for 4.1 points
when it reads the answer alone, and one many times larger adds nothing on the same text. **(3)** The reranker's score tells questions about
something else apart (AUC above 0.99), but not questions on a known subject whose answer was never given (0.87 to 0.90). A strict gate hides
true answers, so the program lets some of both through and marks them as weak. **(4)** An encrypted
memory can be copied over several untrusted routes at once, such as a git host, a tailnet and a cloud folder, with no server. What decides
whether it loses anything is one rule: a computer writes and deletes only in its own folder, which always holds its whole memory. Four designs that let
a computer delete what another one had written lost records, on paper, in a model or in the program. The fifth, with that rule,
lost nothing in 30,000 random histories of a model and 16,000 of the program. Before that, more than a hundred faults around the rule had
to be mended in the program, and most of them were found by reviewers and not by random runs. All of it is one MIT-licensed program.

## 1. Introduction

A person tells one AI that they are vegetarian. Next week they ask an AI of another provider, on another computer, what to cook, and
it does not know. A developer explains to one why the release job must not run on a Friday, and the next one asks again. The words
exist: they are in a log file, on the first computer, in the format of the first app. The second case is the one we could measure,
because people publish logs of their coding sessions. So where this paper counts answers, it is mostly about those.

Most memories for agents add a step between that log and the next question. A language model reads the session and writes facts, a
graph or a summary. It costs tokens on every session, whether or not anyone ever asks, and what it leaves out is gone. Recent
work gives reasons to doubt the step. With everything else fixed, verbatim chunks beat extracted artefacts by 15.9 and 22.0
points on two benchmarks [1]; on LongMemEval-S, eleven memory systems fell below two rounds of plain retrieval with each of
three readers [2]. The same literature is a warning to us as well: on real repository tasks, 11 of 12 pairings of a solver
and a memory system did not beat having no memory [3].

So we do not propose another way to extract. We keep the words and ask four questions that a verbatim memory has to answer when
several AI apps and computers share it, the first one for _coding_ sessions:

1. **What has to be indexed?** A coding log is not a chat. Is the conversation enough, or do the answers sit in tool output?
2. **What should a small model read** when it ranks passages, given that no large model may run?
3. **When should memory stay silent**, and which wrong questions does a score not catch?
4. **How does it reach the other computers** without a server that can read it?

Our contributions are a preregistered test of the first, a set of measurements on the second and third, a protocol
with fault tests for the fourth, and a program that anyone can run. We do not claim to be the first to store sessions verbatim,
to avoid language models at write time, to pack excerpts into a budget, or to gate what is shown; section 2 names who was.

## 2. Related work

**Verbatim memory.** Vernier [4] stores turns as they are and packs trained selections into a budget with an exact knapsack.
AgentMemRec [5] treats selection as recommendation of a slate under a budget, PACMS [6] as submodular
selection. SmartSearch [7] ranks raw text without a language model. Among open tools, Funes keeps coding sessions
verbatim with recall that is pulled by the agent, and MemPalace, Longhand and others avoid models at write time.
Section 7 compares what can be compared. All of these are measured on dialogue or on their own sets; we
found no test of which _parts of a coding log_ a memory needs.

**When extraction helps.** Raw turns are not inferior at tight budgets, but extraction is more accurate at generous
ones [8]. Resolved state beats reading at query time on long chains of revisions [9]. Vixi Memory's notes, one sentence saved
by the agent during its normal work, are our answer to facts that change; we do not claim they win on such chains.

**Silence.** The Price of Scale [10] gives a conformal gate with a bound on speaking when nothing relevant is stored, and shows
why a fixed threshold on similarity fails as a store grows. RSCB-MC [11] treats not injecting as an action for coding
agents. Our memory is only asked, never injected, so the cost of a false alarm is smaller; we measure how a cross-encoder's score
behaves as the store grows, and separate two kinds of question that "nothing relevant" mixes.

**Sharing.** Several tools sync an append-only log per device, some of them encrypted. We found code and design
documents, not papers, and nobody who replicates one set over several untrusted routes at the same time. The merge itself
is a textbook last-writer-wins map; what we add is the membership, erasure and replay rules around it, and tests of them.

## 3. The system

Up to version 0.2 the program was called Nightbook, also while everything here was measured.

```
 agents' own logs ──► reader ──► records ──► words (FTS5) ─┐
 (Claude Code, Codex, …)        (SQLite)  └► vectors ──────┤
                                   ▲                       ▼
 other computers ◄─ sealed ────────┘        fusion ► reranker ► gate ► packing ──► agent
   over git, tailnet, folder, S3            (about 1,000 tokens)
```

**Records.** Messages, notes and marks are records with an identity, a time and the computer that wrote them. When two meet, the
later stays; an erasure beats everything. The result does not depend on order or repetition.

**Reading logs.** A background process follows the session files that agents already write. It keeps what the person typed
and what the agent answered, and drops what programs put into a person's message, such as reminders and instruction files.
Secrets are replaced before anything is stored. No language model runs, and no hook is installed.

**Search.** Words (BM25 over whole messages) and meaning (exact cosine over 700-character passages, 384 dimensions, one byte
each) are fused by reciprocal rank; a cross-encoder reads the best 24. The best passages are laid out by
date until the budget is full. [DESIGN.md](./vixi-memory-design.md) has every rule and section 4 the reasons.

**Tools.** Agents get `recall`, `read`, `remember`, `forget` and `show`. Their descriptions and the instructions of the server take about 750 tokens of a session, and the first answer ends with 110 more that remind it to save what was said in passing. A result is framed
as notes, says who said it and when, and carries an id to open the conversation around it.

**Notes and trust.** An agent can save one sentence and quote the words it rests on. If that quote is found in
something the person typed, the note links to it. That proves where the words came from, not that they were understood, so the
note stays "unconfirmed" until the person approves it, and an agent cannot replace or hide an approved one. This matters
because memory is an injection channel that lasts: a sentence that a web page put into one session must not become an
instruction in the next. For the same reason only notes that the person approved reach a session without being asked for. One that
was approved by silence, because it was shown for some seconds and nobody objected, reaches it only as the whole sentence that the
person had typed, never in the agent's words.

**Since 0.2, what was saved comes first.** This paper describes and measures the search in what was said, as the first release had it, and
sections 4 to 8 are about that search alone. In daily use, that release mostly showed old conversations, while its first user wanted to see what
the agents know. So each note now has a title and one place on a map of sections and topics, which an agent chooses when it
saves the note. `recall` first looks at the notes, and searches the conversations only when it finds no note relevant, or when it is asked to. The
search itself is the same. Of 30 questions of our own, 19 got the note they should have, and for 16 the notes were enough
([how](https://github.com/AradHajari/vixi-memory/blob/main/bench/retrieval/RESULTS.md#4-notes)).

**Since 0.3, what is near comes too.** "Is vegetarian" does not answer "What should I cook tonight?", so a search for answers leaves out what matters.
An agent now gets the nearest notes as well, 16 in all. Of what matters to 105 everyday requests of two made-up people the queries
of Claude Haiku and Sonnet find 92%, before 19%, in about 450 tokens. Most of the 16 do not matter: that is the price ([how](https://github.com/AradHajari/vixi-memory/blob/main/bench/retrieval/RESULTS.md#10-what-matters-without-being-asked-for)).

## 4. What should small models read?

**Setting.** 676 questions on six public sets of recall-eval [12]: 476 about coding sessions, 200 about chats, in English,
Chinese and Portuguese. A _gold_ message is one marked as holding the answer. LongMemEval-S [13] is the outside check. All choices
of the program were made here, so these numbers describe development data, not a test. p-values are McNemar's, brackets are 95%
paired bootstrap intervals over questions. Full tables: [RESULTS.md](https://github.com/AradHajari/vixi-memory/blob/main/bench/retrieval/RESULTS.md).

**Each part, one at a time.** Means of the six sets.

|                                        | hit@8     | MRR       | gold in 1,000 tokens |
| -------------------------------------- | --------- | --------- | -------------------- |
| Words only                             | 0.765     | 0.424     | 0.748                |
| + meaning, passage alone               | 0.791     | 0.433     | 0.772                |
| + meaning, read with the question      | 0.821     | 0.488     | 0.811                |
| + reranker, passage alone              | 0.831     | 0.561     | 0.811                |
| **+ reranker, read with the question** | **0.851** | **0.682** | **0.837**            |

_Read with the question_ means that a passage of the agent's answer is preceded by the first 200 characters of what the person
had asked. "Yes, but tag it first" says nothing alone. Both models see it; the reader pays no tokens for it.

**The reranker pays inside a budget, and most with the question.** Against no reranker, it brings a gold message
into 500 tokens for +0.099 [+0.067, +0.132] of the questions and into 1,000 for +0.036 [+0.013, +0.058]. When it reads the passage
alone, these are +0.041 [+0.007, +0.075] and +0.006 [−0.019, +0.030]: at 500 tokens it helps then too, though less than half as much. From
2,000 tokens up there is no clear gain either way.

**Size matters less than text.** On the same text, bge-reranker-v2-m3 gets as many gold messages into 1,000 tokens as
hs-rerank-1 (0.849 and 0.837). For embedding, the 8M model equals the 25M one once both read the question
(+0.001 [−0.018, +0.021]), and is 2.8 times as fast on a CPU.

**Whole passages beat windows of sentences.** A window of three sentences around the best match finds the gold message more often
(0.860 against 0.837 at 1,000 tokens) and shows less of its answer: −0.113 [−0.149, −0.077] on coding questions, and
on LongMemEval-S, where the answers are known word for word, −0.040 (p = .07) at 1,000 and −0.047 (p = .016) at 2,000. A metric that
counts messages would have chosen the worse layout.

**A limit per session hurts.** One passage per session, a common rule for variety, loses 0.215 of the gold messages at 1,000
tokens. Coding answers cluster.

**Outside check.** On LongMemEval-S, an answering session is among the first 5 for 98.9% of 470 questions and among the first 10
for 99.8%; all of them are among the first 5 for 93.2%. This is session retrieval, not question answering, and must not be put
beside QA scores. The same questions later helped to choose the bar below, so for that rule they are development data too.

**In the program.** The measurements above are from the lab's Python. The shipped program, on the same questions, with its
own frame, headers and warnings counted in the budget. It shows what reaches its bar and the best three passages a little below:

|                                   | funes-memory | sharegpt-en | sharegpt-zh | swe-chat-zh | swe-chat-pt | thomasmustier | mean  |
| --------------------------------- | ------------ | ----------- | ----------- | ----------- | ----------- | ------------- | ----- |
| questions                         | 240          | 100         | 100         | 100         | 36          | 100           |       |
| hit@8                             | 0.683        | 0.970       | 0.980       | 0.830       | 0.889       | 0.780         | 0.855 |
| MRR                               | 0.441        | 0.853       | 0.892       | 0.620       | 0.633       | 0.629         | 0.678 |
| gold in 500 tokens                | 0.567        | 0.970       | 0.940       | 0.680       | 0.861       | 0.710         | 0.788 |
| gold in 1,000 tokens              | 0.592        | 0.970       | 0.970       | 0.780       | 0.889       | 0.750         | 0.825 |
| gold in 1,000, passage not cut    | 0.588        | 0.970       | 0.970       | 0.770       | 0.889       | 0.740         | 0.821 |
| words alone: gold in 1,000 tokens | 0.517        | 0.940       | 0.750       | 0.620       | 0.778       | 0.690         | 0.716 |

On LongMemEval-S a bar alone is dear: it said "Nothing relevant" to 22% of the answerable questions. With the best three
passages below it, that is 3%, and an answering session is among the first five for 98% of the others. The price is that 67% of the questions
about something else bring back passages, before 20%; nearly all of these answers are marked as weak. A question takes 236, 281 and 325 ms (median) with 1,000, 10,000 and 30,000
messages, on an M5 Max that was also running other benchmarks.

### When to say nothing

We hid the answering sessions from each question (_near miss_: the subject is known, the answer is not there) and asked
questions of other sets (_foreign_). AUC against questions whose gold is in the first 24, mean over sets:

| Store, passages | near miss: reranker | cosine | words | foreign: reranker | cosine | words |
| --------------- | ------------------- | ------ | ----- | ----------------- | ------ | ----- |
| 10,000          | 0.90                | 0.84   | 0.78  | 1.00              | 0.99   | 0.96  |
| 30,000          | 0.89                | 0.82   | 0.78  | 1.00              | 0.99   | 0.95  |
| 100,000         | 0.87                | 0.81   | 0.76  | 1.00              | 0.99   | 0.95  |

Three findings. The bar that refuses 5% of found answers moves by about 0.4 as the store grows tenfold and by up to 9 between
kinds of question, so the _kind_ is the problem and not the size. A fitted combination of all three scores adds nothing. And no
bar we tried separates near misses well: at a bar of −2, 74% of them still got passages in this experiment.

**What the program does with it.** It shows what reaches −2 and the best three passages between −6 and −2, says "weak matches" when nothing
reaches 1, and tells the agent whose words it is reading. In a later run of that whole rule, with the bar of −2 alone in brackets:

| The answer is not there                        | shows something                            |
| ---------------------------------------------- | ------------------------------------------ |
| near misses of the six sets, answer taken out  | 96% (80%)                                  |
| near misses of LongMemEval-S, answer taken out | 29% (6%)                                   |
| 800 questions about something else             | 67% (20%), and 4% without the warning (4%) |

That is the price of losing fewer answers that are there. The reader has to see that these passages do not answer.

## 5. Is what was said enough?

**Design.** 60 public projects with 1,058 sessions, none of them in the development data. A writer that sees only what a developer
would remember (project, dates, first requests, names of changed files) asked 1,200 questions. A model of another family searched
the complete log, tool output and reasoning included, for the answer and its places. A third model checked each answer against the log, and
where it disagreed (146 of 1,177), a fourth decided without knowing whose answer was whose. Then the same search, packing, layout and reader ran over
indexes that differ only in the text they hold. A grader that knew neither reader nor index compared each answer with the reference; a second one agreed on 1,235 of 1,339
answers (κ = 0.84). Protocol, with every change and its reason: [PREREGISTRATION.md](https://github.com/AradHajari/vixi-memory/blob/main/bench/study/PREREGISTRATION.md). All tables:
[RESULTS.md](https://github.com/AradHajari/vixi-memory/blob/main/bench/study/RESULTS.md).

**What was left.** 1,143 questions can be answered from the logs and 32 cannot. 25 were dropped before any answer was graded: three asked the same as another,
two had no clear reference, and all 20 of one project were refused by the reference writer's provider as a "possible cybersecurity risk". So there are 59
projects. Only the budget of 1,000 tokens was graded; the plan had four more.

**Power.** If the two indexes were equally good, a study of this size would show it in 60% of cases (75% or 91% if they disagreed less often than on
the development data). That is below the 80% we aimed for, so by our own rule the result is **exploratory**.

### 5.1 Accuracy at equal tokens

Answerable questions answered correctly. Differences are the conversation minus that index, in points.

| Indexed                            | first reader | difference           | second reader | difference           |
| ---------------------------------- | ------------ | -------------------- | ------------- | -------------------- |
| **the conversation**               | **37.4%**    |                      | **37.9%**     |                      |
| everything                         | 38.1%        | −0.7 [−3.6, +2.1]    | 35.5%         | +2.4 [−0.3, +5.1]    |
| everything, tool text at most half | 39.2%        | −1.8 [−4.4, +0.8]    | 38.1%         | −0.2 [−2.7, +2.4]    |
| conversation and failures          | 37.2%        | +0.2 [−1.3, +1.8]    | 36.8%         | +1.1 [−0.2, +2.2]    |
| conversation and headers           | 38.1%        | −0.7 [−2.1, +0.7]    | 37.8%         | +0.1 [−1.1, +1.3]    |
| nothing                            | 0.0%         | +37.4 [+34.1, +40.6] | 0.0%          | +37.9 [+34.9, +40.9] |

![Accuracy of each index with both readers](https://raw.githubusercontent.com/AradHajari/vixi-memory/main/bench/study/charts/accuracy.svg)

**By our rule this is inconclusive.** We had asked that the conversation lose less than 3 points against both forms of _everything_, with the first reader and
with 95% confidence. The lower bounds are −3.6 and −4.4. So we have not shown that the conversation is as good, nor that it is worse. With the
second reader both bounds would have passed (−0.3 and −2.7), but the plan names the first.

**The hour mattered.** The study was to end at 22:00 UTC. That would have left out the largest project by the clock alone, so the end was moved to 24:00 UTC, before
anybody had looked at a difference. For the 47 projects that were complete at the first hour, the differences are −1.1 [−4.4, +2.1] and −3.3 [−6.2, −0.4]. The
word is the same, inconclusive, but the second interval lies below zero: among those projects the conversation was worse than _everything, tool text at most half_.
Whoever wants to be careful should count this against it.

**Three more things to know.** No index answers even 40% of the questions from 1,000 tokens. The program's
estimate counts tool text too low: with _everything_ the reader really got 1,138 tokens, prompt included, against 1,036 with the conversation, which,
if anything, helps _everything_. And of the 32 questions without an answer, the first reader recognised 81% with each of the three, too few questions to compare.

### 5.2 Size

| Index                     | text     | database, words and vectors | share    | encrypted, on a route | share |
| ------------------------- | -------- | --------------------------- | -------- | --------------------- | ----- |
| **the conversation**      | 47 MB    | 162 MB                      | **6.1%** | 14 MB                 | 9.4%  |
| conversation and headers  | 48 MB    | 169 MB                      | 6.4%     | 14 MB                 | 9.7%  |
| conversation and failures | 72 MB    | 251 MB                      | 9.5%     | 18 MB                 | 12.6% |
| everything                | 1,129 MB | 2,636 MB                    | 100%     | 146 MB                | 100%  |

![Size of each index](https://raw.githubusercontent.com/AradHajari/vixi-memory/main/bench/study/charts/size.svg)

The limit we had set was 10% of the database, and the conversation stays below it. On a shared route the gap is smaller, because tool output repeats itself and
compresses well.

### 5.3 Where the conversation fails

Nearly equal averages hide two opposite effects. First reader, by where the reference found the answer:

| The answer is in                       | questions | conversation | everything | everything, tool text at most half | conversation minus everything |
| -------------------------------------- | --------- | ------------ | ---------- | ---------------------------------- | ----------------------------- |
| the conversation only                  | 298       | 51.7%        | 43.3%      | 45.0%                              | +8.4 [+3.9, +12.9]            |
| more than one place, each enough       | 262       | 59.5%        | 56.1%      | 58.0%                              | +3.4 [−2.2, +9.1]             |
| several places together                | 212       | 27.8%        | 25.5%      | 25.9%                              | +2.4 [−3.9, +9.0]             |
| tool text only                         | 363       | 15.4%        | 28.6%      | 29.2%                              | −13.2 [−18.5, −8.3]           |
| _stress set: written from tool output_ | 150       | 9.3%         | 62.0%      | 54.7%                              | −52.7 [−61.2, −43.8]          |

Tool text in the index pushes the conversation out of the 1,000 tokens, and leaving it out loses what only it holds. For 363 of the 1,143 questions, about a third, the
answer was in tool text alone, although they were written from what a developer would remember. Eight more had it only in the agent's reasoning. The stress set, whose
questions were written from tool output on purpose, is reported apart and is not in any average: there the conversation nearly always fails.

The two cheap additions do not repair this. Error lines and one header a turn raise the 15.4% to 16.8% each. An agent that may read files
can still look into its own logs, where the tool output is as long as the agent keeps them. Vixi Memory opens only what it stored. How much of the gap such a
second look closes we did not measure.

## 6. Sharing without a server

**What we protect against.** A route, such as a git host or a cloud folder, may read, delay, withhold, reorder, replay and change
anything it stores. It must not learn what was said, make a computer accept words nobody wrote, or bring back what was
erased. We do not protect against a program running as the user, and a route does see sizes, times and the number of computers.
Whoever has the 24 recovery words _and_ gets at the files can read them; the words are the key.

**Protocol.** The memory is a set of records whose merge does not depend on order. Each computer keeps, on its own disk, a folder of
compressed, encrypted and signed files that together hold its whole memory. It mirrors that folder to every route, and it reads the
folders of the others. It writes and deletes only in its own. No file ever changes, and no two files get the same name. [SHARING.md](./vixi-memory-sharing.md) has
every rule.

**Why nothing is lost.** A computer deletes a file from its folder on a route only when each record of its database is packed into a file of its
folder, and all files of that folder were seen on the route. So a record leaves a folder only when a version at least as new is in the same folder.
The argument is about one computer and one folder. It needs no order between computers and no knowledge of what others hold. A
computer that went back to an old backup finds files of its own that it does not know, and reads them before it deletes anything. A cloud folder confirms nothing,
so there a file counts as seen only after an hour.

**What it costs.** A record is stored once for each computer instead of once. 5,000 messages are 1.3 MB, so five computers with 100,000
messages are about 125 MB on a route. Files with the same content have the same name on every computer, so nobody downloads the same thing twice.

**What we tried first.** Four earlier designs stored each record once and let any computer clean up. Each looked right on paper.

| Design | Who said that a file could go                                           | How it failed                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------ | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1      | Each computer's signed list of the files that count                     | A restored backup or a late answer made a list that forgot something                                                                                                                                                                                                                                                                                                                                                                           |
| 2      | Lists that are united and name what is gone                             | Two computers each declared the other's copy unneeded; a list forgot a file it had failed to read                                                                                                                                                                                                                                                                                                                                              |
| 3      | A new file names the older ones it replaces                             | A wrong or hostile name, with the database's own note of what is held where, lost records and brought erased ones back                                                                                                                                                                                                                                                                                                                         |
| 4      | Whoever sees a greater version of each of its records in a greater file | No loss in a model: 466,560 states searched completely and 280,000 random histories. As a program it had more than thirty faults, each proved with a test                                                                                                                                                                                                                                                                                      |
| 5      | Only its writer                                                         | No loss in a model: 30,000 random histories, and none in 16,000 of the program. Before those, two reviewers and our own runs found more than a hundred faults, nearly all of them around the rule: who belongs, pairing, old backups, a full disk. At least eight could lose what somebody wrote. For example, a full cloud drive took our deletions and not our files, and twice nobody else had the key of one of two rival lists of members |

The fourth is the instructive one. Its rule was right, and the model that said so was too. But the rule made each computer reason about
what others hold: what is greater, what was seen when, what is lost, who is a former member, who should go first. The faults sat in those
questions and not in the rule. The fifth design does not answer them better; it does not ask them. Two language models of other families than
the one that wrote the code found most of the failures, by writing tests, by exploring a model of the rules, and by reading them as an attacker.

**Checked on a model.** A model apart from the program has three computers and two routes. They write, erase, stop in the middle, run out of
disk, get a wrong clock, come from a backup, leave and come back, while routes show old lists, deliver in any order and damage files.
After every step, whatever was in a folder must still be there in that version or a later one, and at the end all must have the same, with nothing
erased on any route. 30,000 random histories pass. Each of the 18 rules can be taken out, and then a named case fails; for eight of them, 1,000 random
histories showed nothing. The model found one fault that no test had: with a wrong clock, a computer's goodbye could look older than its last report.
It has no keys, one owner and no cloud drive that is full, so it says nothing about those. [Details](https://github.com/AradHajari/vixi-memory/blob/main/bench/sharing/MODEL.md).

**Members.** The owner's computer signs the list of members, and so does a key made from the recovery words. A new computer is added by comparing
three numbers on two screens; the code that starts it is not a secret. Removing one changes the key. When the owner is lost, any
computer can take over with the 24 words. Every computer that it keeps then asks its user whether that was them, and every other one stops and
says what happened. So stolen words cannot write in silence.

**Several routes at once.** Each route holds everything by itself, so a computer that has two of them carries news from one to the
other without any rule for it. A computer that is only on the tailnet and one that only sees a cloud folder still hear from each other,
through a third that has both.

**Random faults.** The program runs random histories too, with its real database, files and encryption: three computers in seven arrangements of plain
places and imitated cloud folders, and up to 59 steps of the kinds above, also with removals, takeovers and two owners at once. It checks the same as
the model, and that a new computer gets everything by a code or with the words. The final program passed 14,000 histories, 2,000 in each arrangement,
and 2,000 more that begin with two takeovers apart from each other. Another 2,000 passed that look only at the lists of members.

Such a run finds only what its steps can reach. 3,000 histories of the program and 30,000 of the model had passed when a reviewer found nine more
faults, because no history had these steps. With those steps about 940 more had passed when the reviewer found another five, and later reviews found
more again, many of them about a computer of which only a part comes back from a backup. Each time we added steps that had been missing, and the runs
then found at least seven faults that nobody had seen. One was that a computer that was the only link between two owners told neither of the other.
Another one we first took for a mistake of the test. The last one needed two takeovers, a place that one computer had left, and an erasure after that:
the erased text stayed in an encrypted file that nobody cleared. The file showed in one of about 3,500 histories, and 1,000 did not find the fault
again when it was put back. It also went the other way: four times, the last one in the last run, a history failed because the test was wrong, and not
the program.

When 18,000 histories had passed and the program was ready to be released, the first run on GitHub's computers found one more fault, after 13
histories. A computer had left a place and came back from a backup from before that. It could not open its own goodbye there, because that had a later
key. So it kept showing its lists in the folder that it had left, and the others kept deleting them. Nothing was lost, but it did not end. The first
repair had a fault of its own, which a reviewer found. The numbers above are from after both repairs.

So we put 49 known faults back, one at a time, and ran 1,000 histories on each. The runs found 21 of them, 17 within 20 histories. Most of the others
lose nothing: with them, the program says something wrong or leaves something behind.
[Which ones](https://github.com/AradHajari/vixi-memory/blob/main/bench/sharing/RESULTS.md#random-histories-and-which-known-faults-they-find).

Three repairs in a row each brought a new fault, all of them around takeovers. Two of the three came from one fact that was kept in three places, one
of them only until the next restart: which other lists of members exist. Now it is kept once, and every decision is worked out from it. The review
after that found no fault of this kind, but four other rare ones. Put back, five of the nine faults around two takeovers are found by the runs, and
two of these five only by the runs that look at nothing but the lists.

**Chosen faults.** More than 200 named tests cover sharing, most of them one fault each. A round and a removal are stopped after every single write.
Routes lose, damage, withhold or bring back files; disks and cloud drives are full; a computer comes from a backup of its folder, its database or
both, or is copied; a stranger takes over with the words. Each of the 49 known faults is found by a named test, and 28 of them by nothing else. Not
every fault that was found has a test. Two show only on a real cloud drive: the question whether a file has arrived followed a link, and no answer of
the system counted as "waits". The third was a wrong time beside a route in the window. And a few rare ones are known and were left as they are. With
four computers and two takeovers apart from each other, one computer can go on saying that there are two owners. If the last message of a pairing is
lost, a computer can be in the list twice. And if sharing stopped on a computer, a note is erased there after that, and its database is damaged later,
the note can come back there.

**Cost.** 5,000 messages, 2.9 MB of text, are 1.28 MB for each computer. Over a private GitHub repository, a round takes 0.44 s with nothing new,
2.0 s to send a note and 3.0 s to get one; a new computer has everything 25 s after the numbers were compared, and the 24 words bring it back in 31 s. In
a folder on the same disk these are under 0.01, 0.02, 0.02, 4.3 and 1.1 s. All of this ran on one Mac, as medians of 15 rounds or as single runs.
Between two real computers a new note took 26 s over GitHub and 19 s over Tailscale (medians), nearly all of it waiting for the next look. How long a
real cloud drive takes was not measured. [Details](https://github.com/AradHajari/vixi-memory/blob/main/bench/sharing/RESULTS.md).

## 7. Beside other tools

We gave the same past sessions and the same questions to seven tools as their makers publish them, one call to the tool's search for each question, and looked whether
a part of the message that answers came back. [The comparison](./vixi-memory-comparison.md) has the method, the versions, all tables with intervals, and what
speaks for and against each tool. We made it and Vixi Memory is in it, so four things weigh in its favour, of which the largest is that we tuned
its search on these question sets.

Share of questions with evidence in the first 1,000 tokens of the answer and, after the stroke, in the whole answer, with its median length:

|                                       | funes-memory, 235 questions | sharegpt-en, 100 | swe-chat-pt, 36 |
| ------------------------------------- | --------------------------- | ---------------- | --------------- |
| Vixi Memory                           | 61 / 61%, 966 tokens        | 97 / 97%, 910    | 83 / 83%, 994   |
| Vixi Memory, asked for 4,000 tokens   | – / 77%, 3,255              | – / 97%, 985     | – / 89%, 2,782  |
| Funes                                 | 54 / 80%, 5,336             | 94 / 99%, 3,256  | 75 / 89%, 4,386 |
| Funes, text only                      | 56 / 81%, 5,654             | 94 / 99%, 3,256  | 81 / 92%, 4,374 |
| MemPalace                             | 22 / 34%, 2,705             | 93 / 97%, 2,505  | 53 / 58%, 2,454 |
| Longhand, `search`                    | 22 / 31%, 3,285             | 90 / 94%, 2,996  | 36 / 47%, 2,458 |
| agentmemory, `memory_recall`          | 19 / 26%, 3,777             | 82 / 87%, 3,360  | 56 / 69%, 3,520 |
| ripgrep, most words first             | 10 / 17%, 4,000             | 81 / 92%, 4,000  | 17 / 33%, 4,000 |
| ai-memory, answers with pages to open | 0 / 0%, 1,952               | 0 / 0%, 1,918    | 0 / 0%, 2,232   |

**Long coding sessions tell the tools apart, short chats do not.** On sharegpt-en six ways of asking find 92% or more, a word search over the raw files among
them. On funes-memory the same six range from 17% to 81%.

**Against Funes it is a matter of length.** In the first 1,000 tokens Vixi Memory is ahead by 7 points [+0, +14], against Funes with text only by 5 [−2, +11],
which is not clear. In a whole default answer Funes is ahead by 19 [14, 25], with more than five times the tokens. Asked for 4,000 tokens, Vixi Memory shows no
clear difference to it. In the first 500 tokens it is behind Funes with text only by 14 [6, 22]: Vixi Memory orders passages by time, so that
an agent sees which statement is newer, and pays for it there.

**Silence.** For 100 questions about something that the store does not hold, Vixi Memory said "Nothing relevant" to 46 to 70 and put a warning above all others but one.
Every other tool returned passages for all 100, 1,700 to 8,300 tokens, without such a line.

**What a session pays before anything is asked** for definitions and instructions: Vixi Memory about 750 tokens, Funes 2,724, Longhand 3,421, agentmemory 6,320,
MemPalace 9,138, ai-memory 29,439. Agents that load definitions only when needed pay less.

## 8. What it costs to run

Conversations of LongMemEval-S, written as session files of Claude Code, on a MacBook Air (M3, 16 GB) with nothing heavy beside it:

| Messages                                            | 1,006      | 10,002     | 30,013     |
| --------------------------------------------------- | ---------- | ---------- | ---------- |
| Their text, MB                                      | 1.0        | 9.9        | 30         |
| Our database with both indexes, MB                  | 3.5        | 32         | 97         |
| All found by their words after                      | 0.3 s      | 1.7 s      | 6.9 s      |
| All found by their meaning after                    | 19 s       | 3.0 min    | 9.6 min    |
| A question, median                                  | 385 ms     | 387 ms     | 431 ms     |
| 19 of 20 questions within                           | 495 ms     | 541 ms     | 672 ms     |
| The first question, which loads the models          | 1.2 s      | 1.0 s      | 1.1 s      |
| Memory before the first question                    | 3 MB       | 4 MB       | 5 MB       |
| At most, while the models load                      | 1.0 GB     | 1.0 GB     | 1.0 GB     |
| Memory after 60 questions, until five minutes later | 439 MB     | 477 MB     | 531 MB     |
| Memory six minutes after a question                 | 18 MB      | 37 MB      | 38 MB      |
| Of one processor core, just after use and at rest   | 0.3%, 0.1% | 0.8%, 0.1% | 1.3%, 0.2% |

Nearly all of a question's time is the cross-encoder, which reads 24 passages whatever the size of the store. So it hardly grows, and a
faster processor helps directly. Reading for meaning runs once for each new message, on up to four cores, and lets questions go first.
Memory is what macOS calls the footprint, the number in Activity Monitor. Resident memory is higher, because macOS leaves freed blocks with a program
until it needs them: [the comparison](./vixi-memory-comparison.md#time-memory-disk-and-network) has both, for every tool. Most of the memory after
questions is the two models. They leave after five minutes without a question. On Linux, in a container on the
same computer, questions took about as long. There it held 850 to 870 MB after them, and 50 to 120 MB six minutes later. Storing costs no tokens. A session
pays about 640 for the tools' descriptions and up to the budget for each question. [The numbers as they came](https://github.com/AradHajari/vixi-memory/blob/main/bench/cost/results.txt).

## 9. What this does not show

- **Usefulness.** We measure whether answers can be found and read, not whether the next task goes better. Benchmarks on real
  repositories say that this gap is large [3].
- **Other work than coding.** The study in section 5 is about coding sessions only, and so are 476 of the 676 questions in section 4.
  Whether what was said is enough in other chats, we did not test.
- **Real questions.** A model wrote the study's questions. They may be neater than a developer's.
- **Development data.** Section 4 was used to choose settings. Only section 5 is a test, and it is underpowered.
- **One person per log.** The public logs come from people who chose to publish them.
- **Near misses** still return passages. The reader has to notice.
- **Owner.** Only one computer can add or remove others, until another takes over with the recovery words.
- **Erasure ends where our reach ends.** A git host can keep an unreachable object for a while, and a computer that never comes
  back keeps what it had.

## 10. Data and ethics

We read only logs that their owners published. No quote from them is in this repository, because many state no licence and logs can hold
secrets; a place is given by session, position and hash. We left out a dataset whose authors ask readers to accept terms, and the
ungated copies of it. Models that helped are named with their versions in [MODELS.md](https://github.com/AradHajari/vixi-memory/blob/main/bench/study/MODELS.md). Claude wrote most
of the code and text of this project under the author's direction, and two models of other families reviewed the design, the protocol
and the code.

## 11. Run it again

| Section | What                                     | Where to begin                                                                                                                                                                                                                                                                                  |
| ------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4       | The search, in Python and in the program | [bench/retrieval/RESULTS.md](https://github.com/AradHajari/vixi-memory/blob/main/bench/retrieval/RESULTS.md); `cargo run --release --example recall_eval`, then `program.py`                                                                                                                    |
| 5       | The study                                | [PREREGISTRATION.md](https://github.com/AradHajari/vixi-memory/blob/main/bench/study/PREREGISTRATION.md) and [SETTINGS.md](https://github.com/AradHajari/vixi-memory/blob/main/bench/study/SETTINGS.md); `analyse.py`, which needs NumPy, makes every number from the grades in this repository |
| 6       | Sharing, as a model and in the program   | `python3 bench/sharing/model.py`; `CASES=2000 cargo test --release share`                                                                                                                                                                                                                       |
| 7       | The comparison                           | [bench/compare/README.md](./vixi-memory-comparison.md); `run.py report` makes the tables from the answers in this repository                                                                                                                                                                    |
| 8       | The costs                                | `python3 bench/cost/cost.py` with the program and LongMemEval-S; it says what it needs                                                                                                                                                                                                          |

This repository was private until its first release and begins with one commit. So where a file of the study or of a benchmark names an older
commit, it cannot be looked up, and the dates in the preregistration are our word. The program as the study ran it is kept as the tag `study`.

Sections 5 and 7 can be computed again from what is stored here, without a model. Answers of language models come out a little different each time.

## References

1. [Fidelity Before Structure: Verbatim Chunks Beat Lossy Artifact Extraction in Long-Conversation LLM Memory](https://arxiv.org/abs/2601.00821), 2025.
2. [Memory Tax: Dissecting the Net Value of Agent Memory](https://arxiv.org/abs/2610.34073), 2026.
3. [VibeMemBench: Evaluating Memory Systems for Coding Agents on Real Repository Coding Tasks](https://arxiv.org/abs/2609.23570), 2026.
4. [Compare Before You Pack: Single-Pass Joint Evidence Selection for Long-Term Conversational Memory](https://arxiv.org/abs/2611.40954), 2026.
5. [Agent Memory as Recommendation: Recommender-System Design for Long-Term Memory of LLM Agents](https://arxiv.org/abs/2610.34673), 2026.
6. [PACMS: Submodular Context Selection as a Pluggable Engine for LLM Agents](https://arxiv.org/abs/2606.20047), 2026.
7. [SmartSearch: How Ranking Beats Structure for Conversational Memory Retrieval](https://arxiv.org/abs/2603.15599), 2026.
8. [When Does Selection Replace Extraction? A Pre-Registered Test of Agent Memory with a Typed Decision Model](https://arxiv.org/abs/2609.34227), 2026.
9. [MoM: Memory of Memory](https://arxiv.org/abs/2609.25054), 2026.
10. [The Price of Scale in Proactive Memory Recall](https://arxiv.org/abs/2610.34507), 2026.
11. [Learning When to Remember: Risk-Sensitive Contextual Bandits for Abstention-Aware Memory Retrieval in LLM-Based Coding Agents](https://arxiv.org/abs/2604.27283), 2026.
12. [recall-eval](https://huggingface.co/datasets/huggingface/recall-eval), 2026.
13. [LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory](https://arxiv.org/abs/2410.10813), 2024.
