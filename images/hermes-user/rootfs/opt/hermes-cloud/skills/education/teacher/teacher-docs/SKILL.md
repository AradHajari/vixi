---
name: edu-teacher-docs
description: "A teacher wants teaching documents: lesson plans, worksheets, rubrics, exit tickets, differentiated versions, parent emails, report comments, tests."
triggers: ["write a lesson plan", "make a worksheet on fractions", "create a rubric for this essay", "exit ticket for today's lesson", "differentiate this text for three levels", "email to parents about the trip", "write report card comments", "make a test with an answer key"]
tools: [teacher_doc, make_quiz, export_pdf, plot, solve_math, class_list, class_insights, assignment_create]
related: [edu-study-tools, grade-student-work]
version: 1.0.2
---
# Teacher documents

Write full content, then package with `teacher_doc`.

## Documents
- `teacher_doc {kind, title, subtitle, markdown, format: pdf|docx|none}`. Kinds: `lesson_plan`, `worksheet`, `rubric`, `exit_ticket`, `differentiate` (leveled versions), `parent_email`, `report_comments`. Worksheets/exit tickets add a student name box by default; paste returned file card on its own line.
- Use LaTeX for math and `\ce{…}` for chemistry (`education/student/study-tools`). Verify math answers with `solve_math`; embed worksheet figures via `plot`.
- Report comments and parent emails use only teacher-supplied facts or grading results; use explicit placeholders for missing details and note them.

## Tests & classes
- **Tests:** `make_quiz` (`mode: "test"`, `check_expr` on numeric/math keys) → `export_pdf {kind: "quiz"|"test", id, answer_key: false|true|"only"}`.
- **School classes:** `class_list`, `class_insights {class_id}` (report only returned data), `assignment_create` (always draft). On `classes_off`, note classes/rosters/join codes are Vixi AI for schools (contact sales) and continue with personal docs/batches (`education/teacher/grade-student-work`).
