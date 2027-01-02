# Memory

**Memory** in the sidebar shows one map of what your AI knows about you. You are in the middle, and around you are topics with the memories that were saved. Press a topic to read what is in it. Approve, edit, move or forget anything. You can also run **Open memory** from the command palette. It is on web and desktop, not on mobile yet.

The map is [Vixi Memory](./vixi-memory.md), an open-source memory, shared across your AI providers and devices. It is a program of its own, so the desktop apps of ChatGPT and Claude, Codex, Claude Code, Gemini CLI, Cursor, T3 Code and others that you use without Vixi share it too.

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

It asks which of your AI apps to connect. Restart those apps afterwards, then click **Try again** in Vixi. To update, run the same line again on each computer, then restart your AI apps.

Then tell one agent "I'm vegetarian. Remember that.", and ask another one "What should I cook tonight?"

## What your AI gets

What you connect can find a memory, and adds, edits, moves and tidies what it knows by itself, each memory where it fits. Each chat begins with the outline of your map and the memories that matter most there, in at most 400 tokens. With the descriptions of the tools that is about 1,300. When Claude or Codex uses or changes a memory in Vixi, the chat shows that branch of the map. Ask "Show me my memory" for the whole map. With other agents, it opens in the browser of the computer that runs them.

It finds what matters, also if you don't name it: ask "What should I cook tonight?", and your AI learns that you are vegetarian. What no AI may ever miss, such as an allergy, belongs in **Me › Must know**. What you approved there, or said in your own words, comes with every answer, up to 12 memories.

If nothing is saved about a question, your AI can still search your past chats. You do not see those on the map, only in the settings of Vixi Memory, where you can erase them.

## Good to know

- Every change that an AI makes has two buttons: **Undo** takes it back, and **View map** shows the map before and after. No AI can change what you approved in **Must know**.
- The memory stays on the computer that runs the agents, not in your Vixi account. With several computers connected, pick one at the top of the window. Vixi Memory can also [share one map between them](./vixi-memory.md#two-computers), end-to-end encrypted.
- When an AI app looks something up, it gets 16 memories or more, and most of them may not matter for it. What is in **Must know** comes too. All of it goes to its provider, like the rest of your chat.
- Anyone who may change a computer's settings in Vixi can also read, change and erase its memory. Guests cannot.
- Nightbook 0.2 works here too. It is the same program under its old name, and the install line above updates it and takes everything over. On Windows the memory stays in its old folder.

Everything else is in the [guide to Vixi Memory](./vixi-memory.md).
