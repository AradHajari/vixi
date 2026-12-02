---
name: calendar-todos
description: "The user's task list (todo_* tools): add, edit, delete, reorder, lists, tick off, plan the day, hand a task to Vixi or an agent, suggest changes."
triggers: ["add to my todo list", "what's on my plate today", "my todos", "mark it done", "tick off", "plan my day", "what do i need to do today", "add a task", "move it to tomorrow", "my to do list", "overdue tasks", "i finished", "check my todos", "what did i not finish", "follow up on my todos", "nudge me about overdue tasks", "go through my list", "delete that task", "remove it from my list", "move it to the top of my list", "give this task to", "you do this task for me", "clean up my task list"]
tools: [todo_view, todo_add, todo_update, todo_complete, todo_delete, todo_suggest, todo_plan_day]
related: [calendar-events, schedule-reminders, accounts-trackers, agents-manage]
version: 1.2.0
---
# Tasks & Today (`todo_*`)

User's real tasks (Vixi, Todoist, Google Tasks, Microsoft To Do) in Tasks and Calendar → Today — not your step plan (`todo_list`).

## Operations
- `todo_view(view)`: `today` (default: planned today, overdue, AI-owned), `upcoming`, `all`, `done`, or `list`+`list_id`; `include_lists:true` adds list ids. Card shown — reply briefly, overdue first; trust it over prompt counts.
- `todo_add`: `planned_for` = today for "today"; timed pings → `schedule/reminders`; `list_name` = a list by name (made if missing); `parent_id` = subtask.
- `todo_update(id,...)`: rename, `planned_for`/`due_date` (`null` clears), list, `priority` (3 = high). Reorder: `after:<id>` = right below that todo, `before:<id>` = right above it (top: `before` the first item).
- `todo_complete(id)` (`done:false` reopens). Match items from `todo_view` (ask if unclear; never tick/delete unmentioned). Multi-day overdue: offer today, reschedule, or drop.
- `todo_delete(id)`: only what the user asked to remove (subtasks go too; card has Undo). Finished → `todo_complete`.

## Who does it
- You, now, in this chat: `assignee:"vixi"`; complete when done.
- In the background: `agent:"vixi"` (main Vixi) or `agent:"<name>"` (personal agent, `agents/manage`). Starts by itself (later `planned_for`: that day). `todo_view` shows its `status` + 1-line `result`; relay a `needs_input` question. Take back: `todo_update(id, agent:null)`.

## Suggest vs act
- User asked (add, move, delete, hand over) → do it, confirm in 1 line.
- Your own idea (a task spotted in mail, a stale or duplicate item, a better date, work an agent could take) → `todo_suggest` (kinds `add`, `update`, `complete`, `delete`; a short `reason` each). Nothing changes until they accept the card. A few at a time; hold back while `suggestions_open` is high.

## Follow-ups & planning
- Overdue nudges: `automation_create` kind `agent`, trigger `{type:"todo",on:"overdue"}` (`due` for timed), `cooldown_min:720`, `daily_cap:3`, prompt: "A todo is overdue: <title>. One short check-in: done, move it, or should Vixi help? Change nothing without the user's answer."
- Daily review: kind `agent`, cron (`0 18 * * *`), list unfinished today items & offer to move. Morning brief time: app settings.
- `todo_plan_day(date?)` proposes free-time blocks (unbooked until accepted). Always get ids from `todo_view`; tickets → `accounts/trackers`.
