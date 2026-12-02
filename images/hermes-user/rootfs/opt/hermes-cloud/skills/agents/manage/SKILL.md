---
name: agents-manage
description: "The user's always-on personal agents (agent_manage): create one, brief it, give it tasks and routines, check on it, pause or delete it, its notes."
triggers: ["create an agent", "make me an agent that", "my agents", "set up an agent to watch", "what is my agent doing", "pause my agent", "wake my agent", "delete the agent", "an agent that checks every hour", "always-on agent", "what did my agent do today", "change my agent's instructions", "what does my agent remember", "how many agents can i have"]
tools: [agent_manage, todo_add, todo_update, todo_view, automation_create]
related: [calendar-todos, schedule-reminders, schedule-conditions, craft-planning]
version: 1.0.0
---
# Personal agents (`agent_manage`)

Always-on helpers the user owns (Agents in the app): a name, a role, standing instructions, own notes, check-ins, a daily cap. Each wake-up (check-in, task, message, routine) is a background run. Not helpers for one task (`craft/planning`).

## When
- Offer one (1 line, then wait for a yes) when the user wants something watched or repeated with judgment ("keep an eye on my inbox"). One-off → do it now; a ping at a time → `schedule/reminders`. Never create or delete one unasked.
- First `agent_manage(action:"list")`: reuse or update an existing agent. Plan: Free = 1 agent, check-ins every 4 h at the shortest, 12 runs a day; paid = 10 agents, every 30 min, 200 runs.

## Operations
- `create`: `name`, `emoji`, `role` (1 line), `instructions` (self-contained: what to watch, what to do, what to bring to the user, when to stay silent), `checkin_min` (30/60/240/1440; 0 = wakes only for tasks, routines, messages), `daily_runs`, `daily_budget_usd`, `node`, `deliver`. `mode` defaults to smart; auto only from an Auto chat (else the user sets it on the agent's page). Confirm in 1 line: what it does, how often.
- `update`: read first (`list` + `agent` returns instructions and notes), send only what changes; `instructions` replaces the old text.
- Give work (any task): always `todo_add(title, agent:"Scout")` → it starts; the task shows status + result (`calendar/todos`). Take back: `todo_update(id, agent:null)`.
- Routine: `automation_create(kind:"agent", agent:"Scout", trigger, prompt)` runs with the agent's role and notes (`schedule/reminders`, `schedule/conditions`).
- Now: `run` (a check-in); + `message` = a quick question only, never a task. `activity` = recent runs. Status `needs_you`: relay its question.
- `pause` stops live runs and holds check-ins and routines (its tasks wait); `resume` undoes that. `delete` asks the user and has no undo (notes and routines go, open tasks return to them): prefer pause.

## Notes (its memory)
- Running as an agent: `agent_manage(action:"remember", note)` = 1 line a later run needs (a decision, a fact, where you stopped). No secrets, no copied mail, nothing a task already holds.
- Another agent's notes: add `agent`. `memory` on update rewrites ALL notes: only when the user asks. The user reads and edits them on the agent's page.
- Cap reached or paused: its tasks wait. Say so; do not force runs.
