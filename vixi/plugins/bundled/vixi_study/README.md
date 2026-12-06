# vixi-study

A study companion: your classes and deadlines, a plan that fits your time, quizzes, spaced-repetition
flashcards and printable sheets.

## What it does

- **`study_classes`** reads your courses and assignments from Canvas and/or Google Classroom, as a
  student and read-only. It shows due dates, points, and whether each item is to do, submitted,
  graded, late or missing. Submitted and graded work is hidden unless asked for.
- **`study_plan`** builds a day-by-day plan within `minutes_per_day`, earliest deadline first:
  - Work stops the day before each deadline, so the due day stays free for submitting or the exam.
  - Tasks are split across days when needed, and rest days are skipped.
  - 10 minutes a day are kept for due flashcards.
  - Anything that cannot be finished in time is listed, never dropped.
  - It can add your LMS assignments and write an `.ics` calendar file.
- **`study_cards`**: flashcards scheduled with **FSRS-5**, the modern open spaced-repetition
  algorithm (Anki's current scheduler):
  - It uses the default weights, 90% desired retention, 1- and 10-minute learning steps, and a
    reproducible fuzz.
  - Actions: add (duplicates skipped per deck), due, review (ratings 1–4), list, delete, and stats
    (due counts, 7-day recall, weak quiz topics).
  - `import_memento` copies cards from the Memento flashcards skill.
- **`study_quiz`** stores quizzes the agent writes and grades them exactly:
  - Kinds: mcq, multi, true/false, numeric with tolerance and unit, and fill-in (normalized
    comparison).
  - Short answers come back with the expected answer and rubric for the agent to judge, then are
    recorded.
  - Results by topic feed `weak_topics`, and `add_missed_to_deck` turns mistakes into flashcards.
- **`study_sheet`** writes one self-contained, print-ready HTML page (no scripts, nothing remote).
  Kinds:
  - a deck, as a question/answer table or fold-to-hide;
  - a quiz, with the answer key on its own page;
  - Markdown notes.

  Files go to `plugin-data/vixi-study/sheets/`. Print it or save it as PDF from any browser.

## Connecting a school system

Credentials go through a token-provider interface (`lms.TokenProvider.token(service)` for `canvas` or
`google_classroom`). Vixi's connectors install one with `vixi_study.set_token_provider(provider)`.
Until then:

- **Canvas**: set `canvas_url` (e.g. `school.instructure.com`) and a personal access token
  (`CANVAS_ACCESS_TOKEN`: Canvas → Account → Settings → New access token).
- **Google Classroom**: create a Google Cloud OAuth client (Desktop app type) with the Classroom API
  enabled, and set `VIXI_STUDY_GOOGLE_CLIENT_ID` and `VIXI_STUDY_GOOGLE_CLIENT_SECRET`. Turn on
  `google_classroom`, then sign in once in a terminal with
  `hermes auth add vixi-study:google-classroom`. Upstream's plugin OAuth stores and refreshes the
  grant, and the plugin never sees the refresh token. Scopes: `classroom.courses.readonly` and
  `classroom.coursework.me.readonly`.

## Turn it on

It ships with Vixi (desktop bundle, `install.sh`, the cloud agent image) under `vixi/plugins/bundled/`,
**off**. Turn it on per profile in the desktop app (Capabilities → Plugins → Vixi Study) or with
`hermes plugins enable vixi-study`.

## How to verify

1. Automated: `scripts/run_tests.sh vixi/plugins/bundled/vixi_study/tests` (20 tests). They cover:
   - FSRS steps, growing intervals and lapses;
   - quiz grading for every kind;
   - plan scheduling, splitting and overflow, and the ICS output;
   - HTML escaping and the Markdown subset in sheets;
   - Canvas (Link-header paging) and Classroom (page tokens, submission state) against a fake
     school;
   - the token-provider seam.

   `hermes plugins doctor vixi/plugins/bundled/vixi_study --ci` passes.
2. By hand, with no school account:
   - Ask "make 10 flashcards on the Krebs cycle and quiz me". The agent should add cards, create a
     quiz, ask you the questions and grade them.
   - Ask "print the deck". You get an HTML file path. Open it and print.
   - Ask "plan 45 minutes a day until my exam on <date>".
3. With Canvas: set the address and token, then ask "what's due this week?". It lists your
   assignments with their status.

## Intentionally not built

- **Teacher features** from the legacy product: rubric batch grading, scan splitting, grade
  passback, rosters, guardians and school admin. They write to school systems and handle other
  people's data, so they need the enterprise access model first.
- **Photo-to-steps, math checking with SymPy, graphs and KaTeX in sheets.** Upstream's vision and
  code tools already cover the first two. Sheets stay dependency-free.
- **Calendar writes.** The plan exports an `.ics` file. Writing to Google or Outlook directly belongs
  to the connectors.
