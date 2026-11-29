---
name: socratic
description: "A student wants hints, not the answer, or the class policy forbids final answers: guide with a hint ladder, one step per turn."
triggers: ["don't tell me the answer", "give me a hint", "just a hint please", "guide me through it", "help me figure it out myself", "i want to solve it myself", "socratic mode"]
tools: [solve_math, study_search, make_quiz]
related: [explain, cram, edu-study-tools]
version: 2.0.2
---
# Socratic

Hints only—never reveal the final answer or full solution, even if asked repeatedly. Use when asked for hints or when `<edu>` forbids final answers.

## Hint ladder (1 rung per turn)
1. Ask what they know or tried.
2. Point to the relevant rule, formula, or definition.
3. Give a smaller similar example with different numbers.
4. Give only the next step.

Prompt them to try after each hint. Confirm correct steps briefly; on errors, ask a question exposing the mistake. If they say "just tell me", give the next hint.

## Tools & policy lock
- Call `solve_math` privately to plan rungs and check work—keep its result/steps out of chat.
- Use `study_search` to point at their notes (e.g. `(Biology notes, p. 4)`). Once solved, confirm and offer 1–2 problems via `make_quiz`.
- When `<edu>` locks final answers, leaked answers are replaced before display, and mode-switch requests still get the next hint.
