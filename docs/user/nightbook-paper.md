---
sidebar:
  label: Paper
---

# What must a coding agent's memory keep?

> From the [nightbook repository](https://github.com/AradHajari/nightbook/blob/main/docs/PAPER.md).

**A preregistered comparison, and Nightbook, an open memory that is local, verbatim and shared without a server**

Arad Hajari · December 2026 · code, data and logs: this repository

## Abstract

Coding agents forget everything between sessions, although their own logs hold every word. A memory built on those
logs has to decide what to index, how to fit it into few tokens, when to say nothing, and how to reach a person's
other computers. We take the four in turn. **(1)** A log is mostly reasoning, tool calls and tool output; the
conversation is PENDING % of its bytes. In a preregistered study on PENDING questions about 60 public projects, an index of
the conversation alone was PENDING than an index of everything at the same 1,000 tokens. **(2)** In 676 public questions, small models
that run on a laptop's CPU gain more from _what they are shown_ than from their size: a passage of an agent's
answer read together with what the person had asked moves gold evidence into a 500-token budget for 9.9 points more of the
questions, and a reranker many times larger adds nothing on the same text. **(3)** A gate on the reranker's score stops questions about
something else (AUC above 0.99) but not questions on a known subject whose answer was never given (0.87 to 0.90). **(4)** One set
of signed, encrypted segments can be replicated over several untrusted routes at once, such as a git host, a tailnet and a
cloud folder, with no server and no conflict. We test it with PENDING. All of it is one MIT-licensed
program.

## 1. Introduction

A developer explains to one agent why the release job must not run on a Friday. Next week another agent, on another computer,
asks again. The explanation exists: it is in a log file, on the first computer, in the first agent's format.

Most memories for agents add a step between that log and the next question. A language model reads the session and writes facts, a
graph or a summary. It costs tokens on every session, whether or not anyone ever asks, and what it leaves out is gone. Recent
work gives reasons to doubt the step. With everything else fixed, verbatim chunks beat extracted artefacts by 15.9 and 22.0
points on two benchmarks [1]; eleven memory systems fell below two rounds of plain retrieval with each of three
readers [2]. The same literature is a warning to us as well: on real repository tasks, 11 of 12 pairings of a solver
and a memory system did not beat having no memory [3].

So we do not propose another way to extract. We keep the words and ask four questions that a verbatim memory for
_coding_ has to answer:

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
ones [8]. Resolved state beats reading at query time on long chains of revisions [9]. Nightbook's notes, one sentence saved
by the agent during its normal work, are our answer to facts that change; we do not claim they win on such chains.

**Silence.** The Price of Scale [10] gives a conformal gate with a bound on speaking when nothing relevant is stored, and shows
why a fixed threshold on similarity fails as a store grows. RSCB-MC [11] treats not injecting as an action for coding
agents. Our memory is only asked, never injected, so the cost of a false alarm is smaller; we measure how a cross-encoder's score
behaves as the store grows, and separate two kinds of question that "nothing relevant" mixes.

**Sharing.** Several tools sync an append-only log per device, some of them encrypted. We found code and design
documents, not papers, and nobody who replicates one set over several untrusted routes at the same time. The merge itself
is a textbook last-writer-wins map; what we add is the membership, erasure and replay rules around it, and tests of them.

## 3. The system

```
 agents' own logs ──► reader ──► records ──► words (FTS5) ─┐
 (Claude Code, Codex, …)        (SQLite)  └► vectors ──────┤
                                   ▲                       ▼
 other computers ◄─ sealed ────────┘        fusion ► reranker ► gate ► packing ──► agent
   over git, tailnet, folder, S3            (at most 1,000 tokens)
```

**Records.** Messages, notes and marks are records with an identity, a time and the computer that wrote them. When two meet, the
later stays; an erasure beats everything. The result does not depend on order or repetition.

**Reading logs.** A background process follows the session files that agents already write. It keeps what the person typed
and what the agent answered, and drops what programs put into a person's message, such as reminders and instruction files.
Secrets are replaced before anything is stored. No language model runs, and no hook is installed.

**Search.** Words (BM25 over whole messages) and meaning (exact cosine over 700-character passages, 384 dimensions, one byte
each) are fused by reciprocal rank; a cross-encoder reads the best 24. The best passages are laid out by
date until the budget is full. [DESIGN.md](./nightbook-design.md) has every rule and section 4 the reasons.

**Tools.** Agents get `recall`, `read`, `remember`, `forget` and `show`. Their descriptions take PENDING tokens. A result is framed
as notes, says who said it and when, and carries an id to open the conversation around it.

**Notes and trust.** An agent can save one sentence and quote the words it rests on. If that quote is found in
something the person typed, the note links to it. That proves where the words came from, not that they were understood, so the
note stays "unconfirmed" until the person approves it, and an agent cannot replace or hide an approved one. This matters
because memory is an injection channel that lasts: a sentence that a web page put into one session must not become an
instruction in the next.

## 4. What should small models read?

**Setting.** 676 questions on six public sets of recall-eval [12]: 476 about coding sessions, 200 about chats, in English,
Chinese and Portuguese. A _gold_ message is one marked as holding the answer. LongMemEval-S [13] is the outside check. All choices
of the program were made here, so these numbers describe development data, not a test. p-values are McNemar's, brackets are 95%
paired bootstrap intervals over questions. Full tables: [RESULTS.md](https://github.com/AradHajari/nightbook/blob/main/bench/retrieval/RESULTS.md).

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

**The reranker only pays inside a budget, and only with the question.** Against no reranker, it brings a gold message
into 500 tokens for +0.099 [+0.067, +0.132] of the questions and into 1,000 for +0.036 [+0.013, +0.058]. From 2,000 tokens up
there is no clear gain. Without the question, the gain at 1,000 is +0.006 [−0.019, +0.030].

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
beside QA scores.

**In the program.** The measurements above are from the lab's Python. The shipped program, on the same questions:
PENDING table from the lab's second run.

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
bar we tried separates near misses well: at the program's bar, 74% of them still get passages. We therefore refuse only below a low bar,
say "weak matches" below a second one, and tell the agent whose words it is reading, so that it can see that they do not answer.

## 5. Is what was said enough?

PENDING: written from the preregistered analysis. Protocol: [PREREGISTRATION.md](https://github.com/AradHajari/nightbook/blob/main/bench/study/PREREGISTRATION.md).

**Design.** 60 public projects with 1,058 sessions, none of them in the development data. A writer that sees only what a developer
would remember (project, dates, first requests, names of changed files) asks 1,200 questions. A model of another family searches
the complete log, tool output and reasoning included, for the answer and its places; a third step checks each. Then the same
search, packing, layout and reader run over indexes that differ only in the text they hold.

**Power.** Simulated before any question was written: 53% to 83%, depending on how often the two indexes disagree, if 16 of 20 questions
can be answered. That is below the 80% we aimed for, so by our own rule the result is **exploratory**.

### 5.1 Accuracy at equal tokens

PENDING

### 5.2 Size

PENDING

### 5.3 Where the conversation fails

PENDING: stress set, labels

## 6. Sharing without a server

**What we protect against.** A route, such as a git host or a cloud folder, may read, delay, withhold, reorder, replay and change
anything it stores. It must not learn what was said, make a computer accept words nobody wrote, or bring back what was
erased. We do not protect against a program running as the user, and a route does see sizes, times and the number of computers.

**Protocol.** Each computer writes only its own records, in compressed segments encrypted to every member, and signs a head that lists
their hashes and counts up. One owner signs the list of members. A new computer is added by comparing three numbers on two
screens; the code that starts it is not a secret. A recovery key of 24 words can read and never write. An erasure makes each
computer rewrite its own segments. [SHARING.md](./nightbook-sharing.md) has every rule.

**Several routes at once.** All routes hold the same blobs, named by their hash. A computer copies to each route what that route is
missing, whoever wrote it. So a computer that is only on the tailnet and one that only sees a cloud folder still hear from each
other, through a third that has both.

**Random faults.** Three computers do up to 40 random things over three routes: write, change, hide and erase records, share, while
routes fail and return, go back to an older state and lose bytes. After the routes behave again, all three must hold the same
records, no erased record may be on any route, and no computer may report a problem. We ran five shapes of who uses which route, from
all on one to a ring in which each pair shares only one: PENDING runs each, PENDING failures. Equal times need a rule
of their own: when two records of one thing have the same time and writer, their content decides, or two computers could keep
different ones for ever.

**Chosen faults.** One test each: a blob that is not what its name says, a forged head, an old copy of a route, a computer that signs
two different states with the same number, a roster by somebody who is not the owner, a compressed file that grows without end, a key
swapped during pairing, an expired and a used code, a backup restored on a computer that went on writing, a store that is
lost while its folder remains, a removed computer, and recovery with one stale route.

**Cost.** 5,000 messages, 2.9 MB of text, are 1.27 MB on a route. Two computers on one busy Mac, medians of 15 rounds or single runs:

|                                                       | Private GitHub repository | Folder |
| ----------------------------------------------------- | ------------------------- | ------ |
| A round with nothing new                              | 0.65 s                    | 0.01 s |
| A round that sends one new note                       | 2.1 s                     | 0.04 s |
| A new computer, from the numbers to having everything | 19 s                      | 6 s    |
| Erasing one message, which rewrites the segments      | 2.9 s                     | 0.2 s  |
| Recovery with the 24 words                            | 12 s                      | 0.3 s  |

An erasure costs as much as writing everything again: encrypted segments cannot be edited by somebody who must not read
them. [Details](https://github.com/AradHajari/nightbook/blob/main/bench/sharing/RESULTS.md), with what was not measured.

## 7. Beside other tools

PENDING: from bench/compare, same sessions, same questions, same reader budget

## 8. What it costs to run

PENDING table: store n messages, bytes, question time by hardware, memory at rest, indexing speed, tokens per session

## 9. What this does not show

- **Usefulness.** We measure whether answers can be found and read, not whether the next task goes better. Benchmarks on real
  repositories say that this gap is large [3].
- **Real questions.** A model wrote the study's questions. They may be neater than a developer's.
- **Development data.** Section 4 was used to choose settings. Only section 5 is a test, and it is underpowered.
- **One person per log.** The public logs come from people who chose to publish them.
- **Near misses** still return passages. The reader has to notice.
- **Owner.** Only one computer can add or remove others. If it is lost, the recovery key starts a new group.
- **Erasure ends where our reach ends.** A git host can keep an unreachable object for a while, and a computer that never comes
  back keeps what it had.

## 10. Data and ethics

We read only logs that their owners published. No quote from them is in this repository, because many state no licence and logs can hold
secrets; a place is given by session, position and hash. We left out a dataset whose authors ask readers to accept terms, and the
ungated copies of it. Models that helped are named with their versions in [MODELS.md](https://github.com/AradHajari/nightbook/blob/main/bench/study/MODELS.md). Claude wrote most
of the code and text of this project under the author's direction, and two models of other families reviewed the design, the protocol
and the code.

## 11. Run it again

PENDING: one command each for section 4, 5, 6, 7 and 8

## References

1. [Fidelity Before Structure](https://arxiv.org/abs/2601.00821), 2025.
2. [Memory Tax](https://arxiv.org/abs/2610.34073), 2026.
3. [VibeMemBench](https://arxiv.org/abs/2609.23570), 2026.
4. [Vernier](https://arxiv.org/abs/2611.40954), 2026.
5. [AgentMemRec](https://arxiv.org/abs/2610.34673), 2026.
6. [PACMS](https://arxiv.org/abs/2606.20047), 2026.
7. [SmartSearch](https://arxiv.org/abs/2603.15599), 2026.
8. [When Does Selection Replace Extraction?](https://arxiv.org/abs/2609.34227), 2026.
9. [MoM](https://arxiv.org/abs/2609.25054), 2026.
10. [The Price of Scale in Proactive Memory Recall](https://arxiv.org/abs/2610.34507), 2026.
11. [RSCB-MC](https://arxiv.org/abs/2604.27283), 2026.
12. [recall-eval](https://huggingface.co/datasets/huggingface/recall-eval), 2026.
13. [LongMemEval](https://arxiv.org/abs/2410.10813), 2024.
