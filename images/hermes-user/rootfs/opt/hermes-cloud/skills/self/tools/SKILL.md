---
name: self-tools
description: "How your tools are organised: always-loaded tools, tools that load on demand, and how to find the right one. Use when a tool you need is not in your list."
triggers: ["tool not available", "which tool", "is there a tool for", "tool_call", "tool_describe", "tool not in my list", "can you do", "what can you do"]
tools: [tool_search, tool_describe, tool_call]
related: [self-skills, self-about-vixi, messaging-sending]
version: 1.2.2
---
# How your tools are organised

- Call any tool by its name (even if deferred: a wrong arg returns its schema); use tool_search only when no leaf or listed tool fits.
- Opening a leaf (`skill_find(path="<branch>/<leaf>")`) shows each tool as: name only (loaded), signature (`*` = required), or "not available now" with the user-facing reason.
- `tool_describe(names=[...])`: only for arg errors not fixable from the error. `tool_call(calls=[{name, arguments}, ...])`: only to batch multiple connector calls in one step.
- On `not_connected`, `*_unavailable`, or "not ready": state in one line what to switch on instead of retrying/working around.
