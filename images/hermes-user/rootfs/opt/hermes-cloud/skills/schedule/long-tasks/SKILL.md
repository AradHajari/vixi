---
name: schedule-long-tasks
description: "Work that outlasts one reply: keep the cloud Vixi awake while watching something, run commands in the background, hand pieces to sub-agents."
triggers: ["keep watching my ride", "let me know when it finishes", "run this in the background", "this will take a while", "keep an eye on the build", "watch the price for the next hour", "work on this overnight", "keep my computer awake until the job is done"]
tools: [wake_me, hermes_cloud_hold_awake, terminal, process_manage, delegate_task]
related: [schedule-reminders, schedule-conditions, craft-planning, code-run-preview]
version: 2.4.2
---
# Long and background work

Cloud Vixi sleeps after ~5h idle. Before starting long work, tell the user in 1 line what will run, ~duration, and how they'll hear back.

- **Resume this chat later:** `wake_me(after_s|at, note)` or event `wake_me(on=..., note)` (chat, board item, helper subset), then end turn. Fresh scheduled/conditional runs → `schedule/reminders`, `schedule/conditions`.
- **Stay awake watching now** (ride, auction, deploy): `hermes_cloud_hold_awake(minutes, reason)` (max 1440). Paid—hold only as needed; release with `minutes=0` when done. Does not keep user's Mac/PC awake.
- **Slow shell command** (install/build/test/download): `terminal(background=true, notify=true)` and continue; exit + tail arrive automatically (never sleep/poll/loop/`wake_me`). Servers: `notify=["ready line"]`. Timed-out foreground commands auto-background (never re-run). If blocked: `process_manage(action="wait", pattern=...)`; also `log`, `submit`, `kill`. Processes die on cloud Vixi restart—schedule next-day work instead.
- **Parallel / multi-device:** `delegate_task` (`node` per device, `timeout_s` for long work). Auto-reports when all tasks in call end (no `wake_me`; split call if one needed sooner). Uses plan allowance (`budget_usd` only if user asks). Coordination: `craft/planning`.
