---
name: schedule-reminders
description: "Reminders and recurring AI tasks with automation_create: reminder vs agent, time triggers, writing the prompt, list, pause, stop."
triggers: ["remind me in 20 minutes", "remind me tomorrow at 9", "every morning send me", "every monday summarise", "check the price daily", "stop that reminder", "what reminders do i have", "pause the daily brief", "stop the automation that is running", "cancel the running automation", "remind me", "remind me to", "set a reminder", "tomorrow remind me", "every day at", alarm, "don't let me forget to"]
tools: [automation_create, automation_list, automation_update, automation_pause, automation_resume, automation_delete, automation_run_now, automation_cancel, automation_test]
related: [schedule-conditions, schedule-long-tasks, calendar-todos, messaging-sending]
version: 3.1.2
---
# Reminders and scheduled tasks (Automations)

Server-fired under Automations (calendar with `show_on_calendar`); results deliver to current channel. Confirm what + when in 1 line.

Unfinished work in this chat ("finish the rest in 2 hours") is not an automation: use `wake_me(after_s, note)` and end turn (keeps history + plan).

- **Kind:** `reminder` (sends `text`, instant, no AI); `agent` (self-contained `prompt`—no chat memory: what, whom, accounts, exact output; `continuity:true` skips prior reports; omit error/`[SILENT]` boilerplate); `run_spec` (`schedule/conditions`). No time → todo (`calendar/todos`).
- **Time triggers:** User's timezone (never ask). Current time = newest `"Now:"` line, else prompt-written time.
  - Once: `{type:"at", at:"2026-11-05T09:00:00-05:00"}` (add relative offsets to current time).
  - Interval: `{type:"every", minutes:120}` (Free ≥60). Clock: `{type:"cron", cron:"0 8 * * 1-5"}`.
  - Recurrence: `{type:"rrule", rrule:"FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=14", dtstart:ISO}`.
  - `max_runs:1`, `ends_at`; preview next 5 with `automation_test({trigger})`. Missed fires run once when back (one-shots ≤12h late; `catch_up:false` skips). Use run's start/scheduled times for "today".
- **Manage & pitfalls:** `automation_list` first (never guess IDs), then `update` (changed fields only), `pause`, `resume`, `run_now`, `cancel({id})` (stops active run, keeps schedule). "Stop reminders": list matches; prefer pause (`delete` drops history + shows card if run). Never point to Settings for notifications. Runs inherit chat mode; non-Auto stops before sending/paying (`messaging/sending`).
