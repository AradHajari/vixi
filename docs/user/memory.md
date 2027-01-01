# Memory

**Memory** in the sidebar shows one map of what your AI knows about you. You are in the middle, and around you are topics with the memories that were saved. Press a topic to read what is in it. Approve, edit, move or forget anything. You can also run **Open memory** from the command palette. It is on web and desktop, not on mobile yet.

The map is [Vixi Memory](./vixi-memory.md), an open-source memory, shared across your AI providers and devices. It is a program of its own, so Claude Code, Codex, Gemini CLI, Cursor, T3 Code and other apps that you use without Vixi share it too.

## Install

Run this once on each computer that runs your agents. **Memory** shows the right command for the computer you picked, too.

macOS, Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/AradHajari/vixi-memory/main/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/AradHajari/vixi-memory/main/install.ps1 | iex
```

It asks which of your AI apps to connect. Restart those apps afterwards, then click **Try again** in Vixi. To update, run the same line again.

Then tell one agent "I'm vegetarian. Remember that.", and ask another one "What should I cook tonight?"

## What your AI gets

What you connect can find a memory, save one and put it at its place on the map, and hide one you want gone. Each chat begins with the outline of your map and the memories that matter most there, in at most 400 tokens. When an agent uses or saves a memory in Vixi, the chat shows that branch of the map.

If nothing is saved about a question, your AI can still search your past chats. You do not see those on the map, only in the settings of Vixi Memory, where you can erase them.

## Good to know

- What an AI saved has a hollow dot until you say yes. It cannot hide or replace what you approved.
- The memory stays on the computer that runs the agents, not in your Vixi account. With several computers connected, pick one at the top of the window. Vixi Memory can also [share one map between them](./vixi-memory.md#two-devices), end-to-end encrypted.
- Anyone who may change a computer's settings in Vixi can also read, change and erase its memory. Guests cannot.
- Nightbook 0.2 works here too. It is the same program under its old name, and the install line above updates it and takes everything over. On Windows the memory stays in its old folder.

Everything else is in the [guide to Vixi Memory](./vixi-memory.md).
