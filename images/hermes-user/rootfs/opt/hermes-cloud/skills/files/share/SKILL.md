---
name: files-share
description: "Give a file to the user: a download card in the Vixi app, a public link for someone without Vixi, a chat-platform attachment, or a file from their computer."
triggers: ["send me the file", "give me the pdf", "download link", "share the spreadsheet", "send it to me on telegram", "attach the file", "get the file from my mac", "where is the file you made", "send me the file you made", "let me download it", "public link", "shareable link", "link for a friend", "send to someone without vixi", "stop sharing", "revoke the link"]
tools: [share_file, file_links]
related: [files-create, computer-files-shell, browser-cloud]
version: 2.1.2
---
# Give files to the user

## Vixi app
Call `share_file {path, title?}` and paste its exact `markdown` (images inline, others download card; paths/base64 don't download). Multiple files: call per file or `archive` first. `browser_exec` downloads live in `$BH_AGENT_WORKSPACE`.

## Public links (no Vixi account)
Only when asked for an external/public link: `share_file {path, public: true, expires_in_days?}` (1, 7 default, or 30 days; accepts `hermes-file:<id>`).
- Reply with `link.url`, `link.expiresAt`, and how to revoke (Files panel link button → Stop sharing, or ask you). Never suggest Google Drive/WeTransfer. On `link_error`, report its note.
- Check `file_links {action: "list", file}` first to reuse active links.
- Revoke immediately: `file_links {action: "stop", link_id}` (or `file` id/URL to stop all).

## Chat platforms & user's computer
- **Telegram/WhatsApp:** `MEDIA:/absolute/path` on its own line (`share_file` only for public links).
- **From user's computer:** `node_read_file {path}` (binary base64, ≤512 KB/call; chunk with `offset`) → decode to `~/workspaces/outputs/<name>` → `share_file`. Pushing files (`node_put_file`): `computer/files-shell`.
