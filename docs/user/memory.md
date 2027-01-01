# Memory

**Memory** in the sidebar shows one map of what your coding agents know about you. You are in the middle, and around you are topics with the memories your agents saved. Press a topic to read what is in it. Approve, edit, move or forget anything. You can also run **Open memory** from the command palette. It is on web and desktop, not on mobile yet.

The map is [Nightbook](./nightbook.md), a separate open-source program, so it also works in agents you run without Vixi.

## Install

Run this once on each computer that runs your agents. **Memory** shows the right command for the computer you picked, too.

macOS, Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/AradHajari/nightbook/main/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/AradHajari/nightbook/main/install.ps1 | iex
```

It asks which of your agents to connect. Restart those agents afterwards, then click **Try again** in Vixi.

## What your agents get

Connected agents can find a memory, save one and put it at its place on the map, and hide one you want gone. Each chat begins with the outline of your map and the memories that matter most there, in at most 400 tokens. When an agent uses or saves a memory in Vixi, the chat shows that branch of the map.

If nothing is saved about a question, an agent can still search your past sessions. You do not see those on the map, only in Nightbook's settings, where you can erase them.

## Good to know

- What an agent saved has a hollow dot until you say yes. An agent cannot hide or replace what you approved.
- The memory stays on the computer that runs the agents, not in your Vixi account. With several computers connected, pick one at the top of the window. Nightbook can also [share one map between them](./nightbook.md#two-computers), end-to-end encrypted.
- Anyone who may change a computer's settings in Vixi can also read, change and erase its memory. Guests cannot.

Everything else is in the [Nightbook guide](./nightbook.md).
