---
name: calendar-todos
description: "The user's todo list and Today view with todo_* tools (Vixi, Todoist, Google Tasks, To Do): add, tick off, reschedule, plan the day."
triggers: ["add to my todo list", "what's on my plate today", "my todos", "mark it done", "tick off", "plan my day", "what do i need to do today", "add a task", "move it to tomorrow", "my to do list", "overdue tasks", "i finished", "check my todos", "what did i not finish", "follow up on my todos", "nudge me about overdue tasks", "go through my list"]
tools: [todo_view, todo_add, todo_update, todo_complete, todo_plan_day]
related: [calendar-events, schedule-reminders, accounts-trackers]
version: 1.1.0
---
# Todos & Today (`todo_*`)

User's real todos (Vixi, Todoist, Google Tasks, Microsoft To Do) in Calendar → Today — not your step plan (`todo_list`).

## Operations
- `todo_view(view)`: `today` (default: planned today, overdue, Vixi's tasks), `upcoming`, `all`, `done`, or `list`+`list_id`; `include_lists:true` adds list ids. Renders a card — reply briefly, overdue first; trust `todo_view` over prompt counts.
- `todo_add`: `planned_for` = today for "today"; timed pings → `schedule/reminders`. Tasks you execute: `assignee:"vixi"`, complete when done.
- `todo_update(id,...)`: rename, `planned_for`/`due_date` (`null` clears), list, `priority` (3 = high).
- `todo_complete(id)` (`done:false` reopens). Match completed items from `todo_view` (ask if unclear; never tick/delete unmentioned). Multi-day overdue: offer today, reschedule, or drop.

## Follow-ups & planning
- Overdue nudges: `automation_create` kind `agent`, trigger `{type:"todo",on:"overdue"}` (`due` for timed), `cooldown_min:720`, `daily_cap:3`, prompt: "A todo is overdue: <title>. Send one short check-in: done, move it, or should Vixi help? Change nothing without the user's answer."
- Daily review: kind `agent`, cron (`0 18 * * *`), list unfinished today items & offer to move. Morning brief time: app Calendar & todos preferences.
- `todo_plan_day(date?)` proposes free-time blocks (unbooked until accepted). Always get ids from `todo_view`; tickets → `accounts/trackers`.
