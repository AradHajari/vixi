<p align="center">
  <a href="https://tavix.dev">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="Vixi AI logo" />
  </a>
</p>

<h1 align="center">Vixi AI</h1>

<p align="center">One open-source workspace for all your coding agents, shared capabilities, and devices.</p>

<p align="center">
  <a href="https://tavix.dev/download"><strong>Download</strong></a> ·
  <a href="https://web.tavix.dev">Web</a> ·
  <a href="https://tavix.dev/docs/">Docs</a> ·
  <a href="https://github.com/AradHajari/vixi/releases">Releases</a>
</p>

Vixi brings your existing AI subscriptions—Claude Code, Codex, OpenCode, Antigravity, Cursor, Kiro, Pi, Muse Code, fx, any ACP agent, and Vixi Hermes—into one fast control plane across desktop, web, and phone.

Instead of locking memory, computer use, browser control, and app connectors inside a single AI provider, Vixi runs a shared capability layer that works across every agent you connect and transfers cleanly when you hand work from one agent to another.

## What Vixi includes

- **Use your own subscriptions.** Connect the coding agents you already pay for alongside Vixi Hermes.
- **Shared capabilities across every agent.** Memory, artifacts, computer use, browser control, and OAuth connectors live in Vixi—not trapped inside one CLI.
- **Desktop, web, and phone.** One control plane across macOS, Windows, Linux, web, iOS, and Android.
- **Multi-device control.** Run agents on your laptop, home desktop, VPS, or Vixi Cloud and approve actions from anywhere.
- **Built-in Git review.** Isolated worktrees per thread, inline diffs, commits, and pull requests in one place.
- **Open source.** Vixi's code is under [MIT + NO CLAUDE (MITNC-1.0)](./LICENSE), and the T3 Code it builds on is under MIT.

## Install

### Desktop app

[Download Vixi](https://tavix.dev/download) for macOS, Windows, or Linux, or get builds from [GitHub Releases](https://github.com/AradHajari/vixi/releases).

### Command line

```bash
curl -fsSL https://tavix.dev/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://tavix.dev/install.ps1 | iex
```

## Architecture

- `apps/server` — Local/remote control plane and WebSocket server
- `apps/web` — React web interface
- `apps/desktop` — Electron desktop app (macOS, Windows, Linux)
- `apps/mobile` & `apps/mobile-nitro` — Native iOS and Android clients
- `apps/marketing` — `tavix.dev` website
- `apps/docs` — Documentation site (`tavix.dev/docs`)
- `packages/vixi-brand` — Canonical Vixi AI brand tokens and identity constants
- `packages/vixi-fabric` — Shared Capability Fabric contracts (profiles, handoffs, device leases)
- `packages/vixi-memory` — Shared scoped memory contracts
- `packages/vixi-provider-hermes` — Vixi Hermes provider integration
- `vixi/` — Vixi brand source assets, `vixi/cloud` hosted services (accounts, OAuth connector broker, LiteLLM proxy, provisioning), and device relay

## Attribution

Vixi AI is an independent open-source project built on the MIT-licensed [T3 Code](https://github.com/pingdotgg/t3code) source code, and is not affiliated with or endorsed by T3 Tools, Inc. See [LICENSE](./LICENSE) and [TRADEMARK.md](./TRADEMARK.md).
