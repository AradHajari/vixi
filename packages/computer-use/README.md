# @vixi/computer-use

Background, per-window computer use for coding agents. Agents observe and act inside one app window at a time
without taking your mouse or keyboard focus, so you keep working while they do. Built on
[cua-driver](https://github.com/trycua/cua) (MIT). Works with T3 Code, Vixi, Claude Code, Codex and any MCP client.

## Install

```sh
npx @vixi/computer-use install       # registers the MCP server with T3 Code / Vixi, prints Claude Code and Codex commands
npx @vixi/computer-use fetch-driver  # downloads the pinned cua-driver and checks its sha256
```

On macOS, turn on **CuaDriver** in System Settings → Privacy & Security → Accessibility and Screen & System Audio
Recording. The first tool call tells the agent (and you) what is missing.

## Tools

| Tool                 | What it does                                                          |
| -------------------- | --------------------------------------------------------------------- |
| `computer_list`      | Apps and windows the agent can use                                    |
| `computer_observe`   | Accessibility tree and screenshot of one window                       |
| `computer_act`       | One action or up to 25 steps (click, type, keys, scroll, drag, ...)   |
| `computer_draw`      | One continuous pen stroke from a polyline or Bézier control points    |
| `computer_app`       | Launch, focus, quit or kill an app                                    |
| `computer_clipboard` | Read or write the clipboard                                           |
| `computer_handoff`   | Ask you to do something only you should do (passwords, 2FA, payments) |
| `computer_session`   | Status, release windows, stop                                         |

## Safety

- Password managers, OS authentication prompts, the driver and the agent's own app can never be operated.
- Each app asks once before an agent may use it: allow once, for this session, always, or deny. Terminals, settings,
  mail and similar apps, the clipboard, killing apps and full-screen capture ask every time.
- Agents never type into password fields; they hand off to you. Typing needs a fresh look at the window first.
- Two agents can work in two windows at once; one window belongs to one agent at a time.
- Screen text reaches the agent marked as untrusted data. Every action is logged to `~/.vixi-computer/audit.jsonl`.
- `computer_session stop` (or the daemon's `stop`) cancels in-flight actions and lifts any held mouse button.

## Streaming

Clients of the local daemon (`vixi-computer serve`, a 0600 Unix socket) can subscribe to a live view of one window.
Capture runs only while someone watches, slows down when nothing changes, skips identical frames and waits for
acknowledgements, so an unwatched window costs nothing.

## License

MIT. cua-driver is MIT licensed by its authors; see its LICENSE and THIRD_PARTY_NOTICES.md in the downloaded driver.
