# Memory

Your agents can share one memory of you: your preferences, projects, people and decisions. Tell one agent something once, and the others know it too, in Vixi and outside it.

- **Open it**: Click **Memory** in the sidebar footer, or run **Open memory** from the command palette. It is on web and desktop, not on mobile yet.
- **Read the map**: The biggest circles are what matters most. Zoom in for the smaller ones and for what each memory says. **Replay how it grew** shows it over time.
- **Watch it live**: While it is open, whatever an agent saves or looks up lights up, with the agent's name.
- **Change it**: Click anything to edit, connect, pin or forget it. The search box finds what an agent would find.

## Connect your agents

The memory is [Vixi Memory](https://github.com/AradHajari/vixi-memory), a separate open-source tool, so it also works in agents you run without Vixi. Run this once on each computer that runs your agents (it needs Node 22.16 or newer):

```sh
npm install -g https://github.com/AradHajari/vixi-memory/releases/latest/download/vixi-memory.tgz
vixi-memory setup
```

`setup` connects Claude Code, Codex, Cursor, Gemini CLI and Windsurf, whichever you have. For any other agent, add an MCP server that runs `vixi-memory mcp`. To start from your past chats, run `vixi-memory learn`. You choose what it keeps.

## Where it is kept

The memory is one file in `~/.vixi-memory` on the computer that runs the agents, not in your Vixi account. With several computers connected, pick one at the top of the window. To give them all the same memory, run `vixi-memory sync` on each ([how sync works](https://github.com/AradHajari/vixi-memory#readme)).

Anyone who may change a computer's settings in Vixi can also read and edit its memory. Guests cannot.
