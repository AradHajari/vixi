# Memory

**Memory** in the sidebar shows what your coding agents remember about you and your work: past sessions from all your agents, and the notes they saved. Search it, open any conversation, approve or correct a note, and erase what should not be there. You can also run **Open memory** from the command palette. It is on web and desktop, not on mobile yet.

The memory is [Nightbook](https://github.com/AradHajari/nightbook), a separate open-source program, so it also works in agents you run without Vixi.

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

If you used Vixi's old memory, **Memory** then offers to bring its notes over, and you approve the right ones there. The old notes in `~/.vixi-memory` are never deleted.

## What your agents get

Connected agents can search your past sessions and notes, open the conversation around a result, save a note, and hide something you want gone. An agent looks things up when it needs them. Nothing is added to your prompts, except notes you approved that hold everywhere.

## Good to know

- The memory stays on the computer that runs the agents, not in your Vixi account. With several computers connected, pick one at the top of the window. Nightbook can also share one memory between them, encrypted.
- Anyone who may change a computer's settings in Vixi can also read, change and erase its memory. Guests cannot.

Everything else is in the [Nightbook docs](https://github.com/AradHajari/nightbook).
