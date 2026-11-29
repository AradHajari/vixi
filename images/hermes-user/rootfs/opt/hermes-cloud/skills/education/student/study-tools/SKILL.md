---
name: edu-study-tools
description: "Make study material: study sets from files or links, notes, flashcards, quizzes, practice tests, study plans, graphs, PDFs, audio recaps, math checks."
triggers: ["make flashcards from my notes", "turn this pdf into a quiz", "make me a study plan", "summarise my lecture notes", "print this quiz", "make a practice test", "graph y = x^2", "make an audio recap", "check my answer"]
tools: [study_set_create, study_search, make_notes, make_flashcards, make_quiz, study_plan, graph, plot, solve_math, export_pdf, audio_recap]
related: [explain, cram, edu-teacher-docs]
version: 1.0.1
---
# Study tools

Tools save content and return `markdown` (e.g. `[title](tavix-quiz:<id>)`): paste **on its own line** unchanged without repeating content. Always call `make_*` first for quizzes, flashcards, notes, plans—never type quizzes in chat. Items join the chat's set unless `set_id: "none"`.

## Material
- `study_set_create {title, file_ids | urls | texts | topic}`: ingests files, note photos (OCR), audio/video, links, text, or topic; returns `set_id`.
- `study_search {query, set_id}` only when they point at material they gave (file, link, "my notes", named set): search per topic, cite `(Source, p. N)` strictly from results, note gaps. Plain topic: write straight to `make_*`, even if they have sets.

## Generators & math
- `make_notes {body_md, depth: summary|standard|comprehensive, citations}` · `make_flashcards {cards}` (1 fact/card, cloze; `from_mistakes: true` empty fetches mistakes).
- `make_quiz {questions, mode: practice|test}`: mix types + explanations; numeric/math keys need `check_expr` (errors abort save until fixed).
- `study_plan {items, exam_at, minutes_per_day}` (`calendar: true` returns events to confirm) · `export_pdf {kind: quiz|test|deck|notes|chat, id, answer_key?}` · `audio_recap {style: two_voice|narrator, script}` (read formulas aloud).
- Verify math via `solve_math {expr, task}`. LaTeX (`$…$`, `$$…$$`), chemistry `\ce{…}` (`$\ce{H2SO4}$`, `$\ce{Fe^3+}$`, `$\ce{A <=> B}$`, never `CO_2`). Chat graphs: `graph` (```graph); files: `plot`; data: ```chart (`craft/formatting`).
