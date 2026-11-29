---
name: code-stacks
description: "Language and stack setup on the cloud computer: Python venv and uv, Node with pnpm or npm, TypeScript, React, Next and Vite, Expo limits, Go, Rust, C and C++."
triggers: ["set up a python venv", "use pnpm", "fix the typescript errors", "next.js app router", "build an expo app", "install go", "install rust", "compile this c++", "which node version", "pip install fails"]
tools: [terminal]
related: [code-run-preview, code-docs, code-ui]
version: 1.0.2
---
# Stacks

Match project config (lockfile, manifest, `.nvmrc`, `.python-version`). Everything installs in user space (no sudo/apt).

## Python
- `uv venv && source .venv/bin/activate`, then `uv sync` or `uv pip install -r requirements.txt`; `uv add pkg`; new project: `uv init <name>`.
- Checks: `python -m pytest -x -q path`, `ruff check`, `python -m compileall -q .`. CLIs: `uv tool install <tool>`. Outside venvs, `python3` and `pip` share one Python.

## Node, TypeScript & mobile
- Lockfile picks manager (`pnpm-lock.yaml`→pnpm, `yarn.lock`→yarn, `package-lock.json`→npm). Fast check: `npx tsc --noEmit -p .`; one-off Node: `npx -y node@20 script.js`.
- Vite: `npm run build && npx vite preview`. Next.js: check major version (13–15 APIs differ, `code/docs`); `next build` catches dev-hidden errors.
- **Expo/RN:** no simulator/device here. Run `npx tsc --noEmit`, jest, `npx expo-doctor`, and inspect `npx expo start --web` in cloud browser; device builds need EAS Build or user's computer (state web-only checks).

## Go, Rust, C/C++
- **Go:** `uname -m` (`x86_64`→`amd64`, `aarch64`→`arm64`), `curl -sL https://go.dev/dl/go<ver>.linux-<arch>.tar.gz | tar -xz -C ~/.local`, add `~/.local/go/bin` to `PATH`.
- **Rust:** `curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal && . ~/.cargo/env` (`cargo check`).
- **C/C++:** `cc`, `gcc`, `g++`, `make` preinstalled (`uv tool install cmake` if needed). Other runtimes: user-space binary or note unsupported.
