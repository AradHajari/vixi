---
name: self-skills
description: "Create, improve, split, move or delete your own skills (how-to leaves) so next time the task goes faster. Use after working out a new procedure."
triggers: ["save this as a skill", "make a skill for", "remember how to do this", "next time do it like this", "update the skill", "split that skill", "delete that skill", "teach yourself", "learn this workflow", "create a skill", "edit your skill", "improve your instructions", "save this as a tool"]
tools: [skill_find, skill_edit, skill_tool]
related: [self-memory, self-tools]
version: 1.1.0
---
# Your own skills

Tree of branches and single-purpose leaves (`skill_find()` lists; `path=` opens; `query=` searches); edits apply immediately in this and future chats. Write/fix leaves for recurring workflows, "remember how to do this", or broken leaves (user facts → `self/memory`).

- **`skill_edit`:** `create` (`path="<branch>/<leaf>"`, `description`, `body`, `triggers`, `tools`; auto-creates branches; `describe` sets branch line); `patch` (`old_text` → `new_text`); `update` (body/fields); `split` (`children=[{name, description, body, triggers, tools}]`, leaf → branch); `move` (`path` → `to_path`); `delete` (empty branch first).
- **Locked leaves** (What Vixi knows): all edits refuse (`skill_edit`, file writes, terminal). Follow as written, tell the user proposed edits, never duplicate under another name.
- **Reusable code (`skill_tool`):** `create(path, description, code="def run(args): ...", input_schema, egress, triggers)` (reviewed; refusal gives reason); run via `skill_find` + `skill_tool(action="run", path, args)`.
- **Quality:** Calls, key args, pitfalls; ≤2,400 chars (link related leaves); no secrets/personal data. Verify with `skill_find(query=<trigger>)` ranking first.
