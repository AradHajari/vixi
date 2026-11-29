---
name: grade-student-work
description: "A teacher attaches scans, photos or PDFs of student work and wants it graded with a rubric: Vixi drafts grades the teacher reviews."
triggers: ["grade these worksheets", "mark this homework", "grade with this rubric", "here are my students' tests", "grade this scan of the whole class", "can you mark these essays", "grade the photos i took"]
tools: [grade_submissions, solve_math]
related: [grade-from-lms, edu-teacher-docs]
version: 2.0.1
---
# Grade student work

Always use `grade_submissions` for attached student work (files, photos, combined class scans) on any plan; never grade manually in chat.

## Flow
1. Agree `questions` and `rubric` (from chat/worksheet or draft to confirm); verify math keys with `solve_math`.
2. Call `grade_submissions` (no `assignment_id`): `title`, `kind`, `questions` (`label`, `prompt_md`, `points`, `expected_md`), `rubric`, `file_ids`. Question ids default to `q1`, `q2`, …; rubric items target `question_id` (≤0 deduction or ≥0 credit). Combined scan: add `split: "pages_per_student"` + `pages_per_student`.
3. Reads names from name boxes/filenames (or `student_names`), grades (~90s wait), and returns summary/progress + `tavix-batch` card in `review`: paste on its own line.
4. Report only `summary` fields (average, top rubric items, low-confidence count, manual-grade count). Teacher reviews/approves in the card and exports CSV or feedback PDFs.

## Free plan & school classes
- **Free (AI grading off):** still saves the batch for manual grading with an upgrade button on the card; say so in 1 sentence (no menu paths).
- **School classes:** pass `assignment_id` + `file_ids` (or combined scan + `split`). On roster mismatch, nothing grades—show the returned proposal `table`, confirm unmatched rows, then retry with `assignment_id`, `draft_id`, `assign`, `skip`. Students see grades only after teacher release.
