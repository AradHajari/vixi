---
name: code-docs
description: "Checking docs for code: new or fast-moving libraries, version-specific APIs, errors naming an API. Installed sources and types first, then official docs."
triggers: ["how do I use this library", "what's the api for", "check the docs for", "is this deprecated", "latest version of the package", "which version of next do I have", "that method doesn't exist", "read the documentation for"]
tools: [terminal, search_files, read_file, web_search, web_extract]
related: [code-workflow, code-debugging, browser-research]
version: 1.0.3
---
# Checking docs

Check before calling unfamiliar/fast-moving APIs (Next.js, React, Expo, Tailwind, AI/cloud SDKs, ORMs), unfamiliar major versions, configs, or API errors (`is not a function`, `has no attribute`, `unknown option`, deprecations). Skip for stable basics (stdlib, DOM, SQL).

## Order
1. **Installed version:** `npm ls pkg`, `jq .dependencies package.json`, `pip show pkg`, `go list -m all | rg pkg`.
2. **Installed source & types (truth):** `node_modules/pkg/package.json` (`types`, `exports`), `search_files {pattern: "export (declare )?function name", path: "node_modules/pkg", file_glob: "*.d.ts"}`, `python -c "import inspect, pkg; print(inspect.signature(pkg.fn))"`, or `site-packages/pkg/` (plus bundled README/CHANGELOG).
3. **CLI/registry:** `npx tool --help`, `npm view pkg version`, `pip index versions pkg`.
4. **Official docs:** `web_search` (pkg, version, API) → `web_extract` on the one or two pages answering it (verify version). For 3+ long doc pages, one `delegate_task` call: one helper per page up to 3–4 (batching beyond), each returning at most 800 characters of bullets + URL. A helper reads its own pages here.
5. **Probe:** run a 5-line probe against the installed package if still unsure.

## Adding deps
Check `npm view pkg` / PyPI for latest version and publish date; install current maintained version and note version-specific quirks in the report ("Next 15: `params` is a Promise").
