---
sidebar:
  label: How it works
---

# A small shared memory for coding agents

> From the [vixi-memory repository](https://github.com/AradHajari/vixi-memory/blob/main/docs/PAPER.md).

_How Vixi Memory works, how well, and where it fails. December 2026._

## Summary

Each coding agent forgets you between sessions, and none of them knows what you told another. Vixi Memory gives them one
memory: sentences, the things those sentences are about, and named links between the things, in one SQLite file. Agents save
to it unasked and search it by words, by meaning and by following the graph.

In 49 test conversations, one agent (Claude Haiku or Codex) heard a lasting fact in passing and the other was later asked
something that depended on it. The fact was saved every time, and the second agent answered correctly 48 times, against 16
without the fact. On three public multi-hop datasets, following the graph raised recall@5 by 2.1, 4.5 and 13.6 points over
search alone. On a fourth, where nothing connects the texts, it changed nothing.

## 1. What it has to do

1. **Work with every agent.** So it is an MCP server, which most agents can already use.
2. **Cost few tokens.** An agent's context is shared with the work.
3. **Stay useful for years.** Old and unimportant facts must not crowd out current ones.
4. **Be legible.** You can see every fact, why it is there, and change it.

## 2. What is stored

A **memory** is one sentence of at most 400 characters that makes sense on its own. It is about one or more **things**.
Things are matched by a simplified name, so "T3 Code" and "t3code" are the same and "C" and "C++" are not. Facts about nothing
else are about _you_. A **link** is a named relationship between two things: _Atlas runs on Postgres_.

The agent that saves a fact also says what it is about and which links it states. No second model processes the text, so
saving costs one tool call. If the sentence names a thing the memory already knows, it is attached even if the agent forgot
to say so.

There is no summary, no merging in the background, and no category that has to be chosen. When a fact changes, the agent
replaces the old memory, which keeps its former wording as history.

## 3. Weight

Each mention adds 1 to a memory's score _s_. The score halves every 90 days:

> s(t) = Σ 2^(−(t − tᵢ) / 90 days) weight = s / (s + 1)

One fresh mention gives 0.5, three give 0.75, and one mention that is 90 days old gives 0.33. Being found in a search adds
0.25, at most once a day. A pinned memory stays at 1.

Weight decides three things: which memories an agent is told first (facts about the person alone get 0.25 extra), how large things are on the map, and
close calls in search. It never deletes anything.

Because fading only multiplies, the score of two devices is the sum of their scores. That is what makes sync simple.

## 4. Search

For a question _q_ and memory _m_:

> direct(m) = 0.35 · words(q, m) + 0.65 · meaning(q, m)
>
> score(m) = (direct(m) + 0.5 · graph(m)) · (0.85 + 0.15 · weight(m))

- **words** is SQLite's BM25 score, divided by the best one.
- **meaning** is the similarity of two vectors from bge-small-en-v1.5 [1], a 34 MB model that runs on your computer in
  WebAssembly.
- **graph** passes relevance along. The eight best direct matches light up the things they are about, as do things the
  question names. Every other memory about those things receives a share, divided by the square root of how many memories the
  thing has. A thing that everything is about therefore says little.

Take "Who do I email about the ferry site?". Nothing in _Marcus is the client contact for Tidewater_ mentions a ferry. But
_Tidewater is a booking site for small ferry companies_ matches directly, and both are about Tidewater.

At most eight memories are returned, and none that score below 45% of the best.

## 5. What it costs

| Text                                                | Characters  |
| --------------------------------------------------- | ----------- |
| Instructions and the heaviest memories, per session | under 2,048 |
| The three tool descriptions, per session            | 1,944       |
| One search result (eight memories)                  | about 660   |
| The first search of a session, on top of that       | up to 1,300 |

At roughly four characters to a token, that is about 1,300 tokens a session and 165 a search, however large the memory
grows. With 3,000 memories in a synthetic test, reading the whole graph took 16 ms and a word search 21 ms on an Apple M5
Max.

## 6. Several devices

Every record has a time of last edit, and the newest edit wins. Deletions are records too, with the text erased. Mentions are
counted in one row per device, so two devices never overwrite each other's counts.

Each device writes one encrypted file with everything it knows to a folder you already sync, and reads the others' files. No
device ever writes another's file, so the folder cannot produce conflicts, and a device that was off for a year catches up by
reading one file per device.

## 7. Does it work between agents?

**Method.** The memory starts with 62 facts about an invented developer. An agent then gets one of twelve messages that hold
a new fact inside an unrelated request: "convert 72F to C. I'm colourblind, red and green look the same to me". No message
says "remember". The second agent, in a new folder, gets a question that depends on it: "Pick two colours for passed and
failed in my own test report". Six more messages hold nothing worth keeping.

Both directions were tested, with Claude Haiku in Claude Code and Codex with its default model at low effort. The agent that
hears the fact has its normal tools. The one that is asked has no shell, file access or web search. The control is the same
question with the 62 facts and without the new one. Fixed patterns decide what is right.

| Heard by → asked | Fact saved   | Right        | Right without the fact | Small talk saved |
| ---------------- | ------------ | ------------ | ---------------------- | ---------------- |
| Claude → Codex   | 24 of 24     | 24 of 24     | 10 of 24               | 0 of 18          |
| Codex → Claude   | 25 of 25     | 24 of 25     | 6 of 25                | 0 of 12          |
| **Both**         | **49 of 49** | **48 of 49** | **16 of 49**           | **0 of 30**      |

- Three runs were planned, 72 conversations with a fact. A Codex usage limit stopped the test after 49 of them.
- The one wrong answer suggested a postcard for a deaf partner "without a phone call". The pattern forbids the words "phone
  call", so it counts as wrong.
- Some questions can be guessed, which is how the control gets a third of them right.

**What earlier versions of this test taught us.** Each one looked better than it was, or showed a fault in the design. The
facts used in them were then only used for tuning, and the twelve above were written after the last change.

1. _The control cheated._ With a shell, a Codex without the memory searched the disk, found the test's database and read the
   answer out of it. That is why the asked agent has no shell.
2. _Agents without tools save better._ With no tools, Claude Haiku saved everything. With its normal ones it saved 7 of 10: it
   obeyed "no diagrams, I use a screen reader" without treating that as worth keeping. Codex shows its model only about the
   first 200 characters of what a server says about itself. So setup now adds a short note to the file each agent always
   reads, `CLAUDE.md` or `AGENTS.md`.
3. _The first save of a session failed._ Claude Code hides a server's tool inputs until asked. The tools now ask to be always
   loaded.
4. _One search for two things lost one of them._ Asked to add a package and name a shipping day, Codex searched for both at
   once, and the preference for pnpm fell below the cut-off. The first search of a session now also returns the memories that
   matter most, so agents that never see the opening summary get it too.
5. _An almost empty memory is too easy._ Among 62 other facts, right answers fell to 66 of 72. "Moved to Wellington" was saved
   but crowded out of the summary by facts about projects. Facts about the person alone now count for more there.

## 8. Does search find the right memory?

**Method.** Four public datasets with known answers. A fifth of the questions, chosen by hash, was used to pick the numbers in
section 4. The results are for the rest. Recall@5 is the share of the needed texts among the first five.

- **LongMemEval-S** [2]: about 50 old chats per question. Every message the user typed is one memory, and a hit is the right
  chat. The memories have no things, so the graph cannot act.
- **HotpotQA** [3], **2WikiMultihopQA** [4] and **MuSiQue** [5]: questions that need two to four Wikipedia paragraphs, in the
  samples published with HippoRAG [6]. A paragraph is about its own title and every other title it mentions, found by plain
  text matching.

| Recall@5, %         | LongMemEval-S | HotpotQA | 2WikiMultihopQA | MuSiQue  |
| ------------------- | ------------- | -------- | --------------- | -------- |
| Questions           | 390           | 793      | 782             | 807      |
| Words               | 89.3          | 75.5     | 66.0            | 45.3     |
| Meaning             | 95.4          | 86.2     | 69.4            | 50.6     |
| Words and meaning   | 95.5          | 87.6     | 70.1            | 53.8     |
| **And the graph**   | 95.5          | **92.1** | **83.7**        | **56.0** |
| 95% interval        | ±1.7          | ±1.4     | ±1.5            | ±2.1     |
| All needed texts @5 | 91.5          | 85.2     | 61.9            | 22.7     |

- **The graph earns its place on chains of facts**, most of all in 2WikiMultihopQA. On MuSiQue the gain is about the size of
  the uncertainty, and questions that need four facts are mostly not solved.
- **Weight did not change any score here.** These datasets have no repeated mentions, so they cannot show whether it helps.
  We have no evidence yet that it improves search. We keep it for the map and for choosing what a session starts with.
- **Larger systems do better.** HippoRAG 2 reports 96.3, 90.4 and 74.7 on the last three datasets [6], with a 7-billion
  parameter embedding model and a language model that extracts facts from every text. Vixi Memory uses a 34 MB model and no
  extraction. The numbers are not strictly comparable, as ours leave out the tuning questions.

## 9. Limits

- The agent test uses short, invented conversations, two agents and 49 conversations. It does not measure a year of real use.
- An agent is told about an older memory that a new one may overturn, but not always. Of 12 pairs that repeat or overturn each
  other, 10 are noticed. "Lives in Halifax" followed by "Moved to Wellington" is not, so both stay until someone corrects one.
- The search model is made for English.
- If the clock of one device is wrong, the wrong edit can win.
- A hostile web page could talk an agent into saving something false. See [SECURITY.md](./vixi-memory-security.md).

## References

1. Xiao et al. _C-Pack: Packed Resources For General Chinese Embeddings._ [arXiv:2309.07597](https://arxiv.org/abs/2309.07597)
2. Wu et al. _LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory._ [arXiv:2410.10813](https://arxiv.org/abs/2410.10813)
3. Yang et al. _HotpotQA: A Dataset for Diverse, Explainable Multi-hop Question Answering._ [arXiv:1809.09600](https://arxiv.org/abs/1809.09600)
4. Ho et al. _Constructing A Multi-hop QA Dataset for Comprehensive Evaluation of Reasoning Steps._ [arXiv:2011.01060](https://arxiv.org/abs/2011.01060)
5. Trivedi et al. _MuSiQue: Multihop Questions via Single-hop Question Composition._ [arXiv:2108.00573](https://arxiv.org/abs/2108.00573)
6. Gutiérrez et al. _From RAG to Memory: Non-Parametric Continual Learning for Large Language Models._ [arXiv:2502.14802](https://arxiv.org/abs/2502.14802)
