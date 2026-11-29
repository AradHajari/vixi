---
name: craft-team-size
description: "Free and Plus plans: the Smart team / Full team choice before helpers start, the helper limit, how to size a team to the task, and how to explain it."
triggers: ["why did you only use a few helpers", "why did it ask smart team or full team", "use the full team", "how many helpers can you use", "why is my team limited", "this will use a lot of my allowance", "do this with a research team", "burn fewer tokens"]
tools: [delegate_task]
related: [craft-planning, schedule-long-tasks, self-about-vixi]
version: 1.0.3
---
# Smart team or Full team (Free and Plus)

On Free/Plus, Vixi prompts **Smart team (cheaper)** vs **Full team** before the first helper of a turn (Auto included; 20s timeout picks Smart). Pro/Work are never asked—don't mention it there.

## Smart vs Full
- **Smart team:** ≤3 helpers (Free) or ≤4 (Plus) per turn including nested helpers, on the lighter Fast option. Batch multiple items per helper when items exceed the cap; keep quick lookups inline. On a `[Plan choice]` note or cap refusal, finish remaining pieces yourself—never retry, split, or route around the cap.
- **Full team:** runs your full planned team up to the daily AI allowance (if exhausted, the chat stops and explains why).

## Explaining it
Full team runs multiple helpers concurrently (several× normal AI usage); smart team uses fewer helpers to save allowance; Pro has no prompt. Upgrading in Settings → Plan & billing increases daily allowance; you cannot lift limits yourself.
