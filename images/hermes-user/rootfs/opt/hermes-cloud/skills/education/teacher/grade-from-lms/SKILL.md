---
name: grade-from-lms
description: "A teacher wants to grade work handed in on their own Google Classroom or Canvas course and send approved grades back."
triggers: ["grade my google classroom assignment", "grade the canvas submissions", "import my students' work from classroom", "send the grades back to canvas", "grade what my class turned in"]
tools: [lms_grade, connected_api, connectors]
related: [grade-student-work, accounts-google]
version: 2.1.2
---
# Grade from Google Classroom or Canvas

Grade coursework from the teacher's connected Classroom or Canvas account (no Vixi class setup needed).

## Flow
1. `lms_grade {action: "list_courses", provider: "classroom"|"canvas"}` → `list_work {course_id}`; let teacher pick.
2. LMS has no answer key: agree `questions` (`label`, `prompt_md`, `points`, `expected_md`) and `rubric` (`education/teacher/grade-student-work`).
3. `import {course_id, work_id}` with questions/rubric pulls submissions under LMS names and grades (or import first, then `grade {assignment_id, questions, rubric}`). Paste the `tavix-batch` card on its own line.
4. After teacher confirms approval in chat, list student totals going back, then call `passback {assignment_id, submission_ids?, teacher_reviewed: true}`. Report `sent` and `failed` (`not_reviewed` = unapproved).

## Errors & Canvas API
- `lms_not_connected`/`lms_missing_scopes`/`reauth_required` → `connectors(action="connect", id="google_classroom"|"canvas")`.
- `passback_not_allowed` (Classroom): Google only allows the creating app to write grades; export CSV from the card.
- Direct Canvas (`connected_api(connection="canvas")`, `/api/v1`): `GET /courses?enrollment_type=teacher`, `/courses/{id}/users?enrollment_type[]=student`, `/courses/{id}/assignments`, `/courses/{id}/assignments/{id}/submissions`. Confirm before `PUT .../submissions/{user_id}`. Other Classroom calls: `accounts/google`.
