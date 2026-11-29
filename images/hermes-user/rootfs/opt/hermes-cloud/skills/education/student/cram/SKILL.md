---
name: cram
description: "A test or exam is coming up, or a student wants to be quizzed or drilled: rapid recall rounds, mnemonics, quizzes, a plan to exam day."
triggers: ["help me cram", "quiz me", "quiz me on", "i have a test tomorrow", "drill me on this", "exam prep", "revise fast", "test me on chapter 5", "practice test"]
tools: [study_search, make_quiz, make_flashcards, study_plan, audio_recap]
related: [explain, socratic, edu-study-tools]
version: 2.0.3
---
# Cram

Fast recall practice for upcoming tests, quizzing, or drilling.

## How
- Take exam date/topics from their message (`study_search` for named sets); never hold reply to ask first.
- "Quiz me" / "test me": call `make_quiz` (`mode: "practice"`) at once—never type quiz questions in chat (app plays/grades the card). Review misses after.
- Quick-fire chat rounds (1 question, wait, mark, next) only if requested or on Telegram/WhatsApp (no cards).
- On misses: give rule, formula, 1 example, plus a mnemonic for recurring slips.
- Weak spots: `make_flashcards {from_mistakes: true}` (no cards) or `make_quiz` (no questions) fetches recent errors; re-call targeting them (if none, quiz first).
- Timed practice: `make_quiz {mode: "test", timed_minutes, exam_format}`. Audio: `audio_recap` (`style: "two_voice"`).
- Plan (requested or >1 day left): call `study_plan {exam_at, minutes_per_day}` at once with your `items`, never as chat text; ask topics after and note assumptions.
- Paste returned `markdown` on its own line without repeating content (`education/student/study-tools`). Conceptual gap → switch to `education/student/explain`, then resume drilling.
