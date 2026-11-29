# Vixi

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)
[![Clients: Apache-2.0](https://img.shields.io/badge/clients-Apache--2.0-green)](LICENSE-APACHE)
[![Docker](https://img.shields.io/badge/docker-amd64%20%7C%20arm64-2496ED?logo=docker&logoColor=white)](#quickstart)

Vixi is an AI agent that does work for you. Each user gets a private sandbox with a shell, a browser and document tools,
protected by a tested per-workspace nftables firewall (with optional gVisor on Linux). You can talk to it from the web,
desktop, mobile and browser extension apps, and it asks before it does anything risky. Run it on your own server with
your own model keys or Ollama, or use [Vixi Cloud](https://tavix.dev).

**[Documentation](https://tavix.dev/docs)** · **[Self-hosting guide](https://tavix.dev/docs/self-hosting)** · **[Architecture](https://tavix.dev/docs/architecture)** · **[Benchmarks](https://tavix.dev/docs/benchmarks)** · **[Downloads](https://tavix.dev/downloads)**

## Quickstart

You need Docker with Compose 2.24 or newer (on Windows, use WSL 2) and about 15 GB of free disk space.

```sh
curl -fsSL https://raw.githubusercontent.com/AradHajari/vixi/v0.1.0/deploy/install.sh | bash
```

The installer asks for a domain and a model key (both optional), creates unique secrets, starts Vixi and prints a one-time
link to create the owner account. Setting it up takes about a minute; the first image download takes longer. Without a
domain, Vixi is available only on that computer, at http://localhost:8080. To read the script before you run it:

```sh
git clone --branch v0.1.0 --depth 1 https://github.com/AradHajari/vixi && cd vixi/deploy && less install.sh && ./install.sh
```

Then use `./vixi-ctl.sh status`, `logs`, `backup`, `upgrade` and `doctor` (which also probes live sandbox isolation).

## Connecting your apps

Every client discovers your server through `https://<your-domain>/.well-known/vixi.json`:

- **Web app:** open your server's address directly in any browser.
- **Desktop & mobile apps:** choose **Self-hosted server** on the sign-in screen and enter your server address.
- **Browser extension:** open extension **Options → Server → Custom server**.
- **Your own computer (`vixi-node`):** run `vixi-node login --server https://<your-domain>`.

## Architecture

```mermaid
flowchart LR
  apps["Web, desktop, mobile, browser extension"] --> caddy["Caddy (HTTPS)"]
  caddy --> web["Web app"]
  caddy --> control["Control: accounts, chats, approvals"]
  caddy --> edge["Edge: live streams, tunnels"]
  control --> pg[("Postgres + pgvector")]
  control --> redis[("Redis")]
  edge --> redis
  control --> proxy["Docker policy proxy"]
  proxy --> docker["Docker"]
  docker --> box["One sandbox per user"]
  box --> gateway["Sandbox gateway"]
  gateway --> control
  gateway --> edge
  gateway --> models["Model proxy"]
  gateway --> files["Document tools"]
  models --> providers["OpenAI, Anthropic, Gemini, OpenRouter, Ollama"]
```

## Vixi Cloud or self-hosted

| | Vixi Cloud | Self-hosted |
|---|---|---|
| Servers, updates and backups | We run them | You run them (`vixi-ctl.sh`) |
| Models | Included in your plan | Your own keys, or a local Ollama server |
| Billing | Subscription | None; you pay your model provider and your server |
| Your data | On our servers | On your server (messages still go to the model provider you choose) |
| Sandboxes | Managed | Docker with a per-workspace nftables firewall verified before every start; optional gVisor on Linux |
| Company sign-in (SAML, SCIM) | Available | Not included |

Read [the security model](deploy/docs/SECURITY-MODEL.md) before you open a server to other people. See also
[gVisor](deploy/docs/GVISOR.md), [backups](deploy/docs/BACKUP.md) and [Coolify and Dokploy](deploy/templates/README.md).
Railway cannot run the sandboxes ([why](deploy/templates/railway/README.md)).

## Repository

| Folder | What it is |
|---|---|
| `services/` | control (API), edge (streams and tunnels), model-proxy (LiteLLM configuration) |
| `apps/` | shell (web app), desktop, macos, mobile, browser-extension; shared strings and icons in app-assets |
| `packages/` | protocol, client, ui and test servers |
| `python/` | hermes_cloud (agent plugins), hermes_files (document tools), hermes_node (your own computer) |
| `images/`, `deploy/` | container images and the self-host kit |

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to build and test. Report vulnerabilities as [SECURITY.md](SECURITY.md)
describes, never in a public issue.

## License

| Part | License |
|---|---|
| `services/`, `python/hermes_cloud`, `python/hermes_files`, `images/`, and everything not listed below | [AGPL-3.0](LICENSE) |
| `packages/`, `apps/` (code), `python/hermes_node` | [Apache-2.0](LICENSE-APACHE) |

The names and artwork are not covered by these licenses: see [TRADEMARKS.md](TRADEMARKS.md). Third-party software is
listed in [NOTICE](NOTICE) and [THIRD_PARTY.md](THIRD_PARTY.md).
