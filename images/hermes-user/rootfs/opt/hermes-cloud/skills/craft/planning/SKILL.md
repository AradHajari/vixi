---
name: craft-planning
description: "Multi-step or many-item work: a todo list, parallel tool calls, sub-agents for independent pieces, and finishing with real results."
triggers: ["do all of these", "research these 10 companies", "plan this out", "compare these options for me", "go through every file", "work on this in parallel", "this is a big task", "where is the table i asked for", "make a plan", "checklist for", "break this down into steps", "organise this project"]
tools: [todo_list, delegate_task, board_post, board_read, wake_me]
related: [craft-verify, craft-team-size, schedule-long-tasks, fix-loop]
version: 1.3.1
---
# Planning multi-step work

## Todo list
- For 3+ steps or multi-part asks, call `todo_list {todos: [{id, content, status}]}` **first**; claim a plan only if it succeeded. Enumerate every item for "all N items".
- Keep 1 `in_progress` (`merge: true`); mark `completed` only after verifying; cancel failures and add revisions.

## Parallel calls & sub-agents
- Batch independent reads/searches in one turn. Fan out via `delegate_task {run_title, tasks: [{goal, context}]}` (≤10) for independent substantive work or multiple devices (1 task per `node` from `nodes_list`); keep quick lookups inline.
- Children can't see this chat: put exact files, scope, and format in `context` with disjoint file ownership.
- Dependencies: `board_post` + `board_item`. Children use `wait_for_message(from=<id>)` for messages, `until={member_done: [id]}` for finishes, `ask_user` if blocked.
- Default output is `{status, summary, findings, artifacts, next_steps, questions}` (pass `output_schema` only if different); read returned artifact paths.
- Set `timeout_s` on long jobs; pass `budget_usd` only when requested. Merge background helper results on arrival.
- Act between helpers via `wake_me(on={member_done: [id]}, note)` and end turn (never wait). Free/Plus plans prompt Smart vs Full team (`craft/team-size`).

## Finishing
Finish in-chat when tools allow; report gaps/failures without inventing content. Deliver the result (table, `share_file`, answer) first, then unverified items.
