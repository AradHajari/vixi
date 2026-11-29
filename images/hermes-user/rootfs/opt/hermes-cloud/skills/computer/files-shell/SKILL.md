---
name: computer-files-shell
description: "Files and shell commands on the user's own computer, and their Claude Code or Codex there: read, write, list, run in a workspace folder."
triggers: ["run this on my computer", "files on my pc", "open the file on my mac", "what's in my downloads folder", "run claude code on my laptop", "codex on my machine", "edit the file in my project", "run the tests on my mac", "find files on my computer", "delete files on my laptop", "large files on my mac", "clean up my downloads", "rename files on my pc"]
tools: [nodes_list, node_run, node_process, node_read_file, node_write_file, node_put_file, node_list_files]
related: [computer-apps, computer-setup, files-share, code-claude-code-codex]
version: 2.1.2
---
# Files & shell (`node_*`)

Runs inside shared folders ("Folders Vixi may use") on paired Mac/PC/Linux computers. Check `nodes_list` (name, OS, online, workspaces, Claude Code/Codex); pass `node` if multiple are paired. If user just added a folder, call the tool even if unlisted.

## Tools
- `node_list_files {path?,recursive?,max_depth?}` (default: first workspace).
- `node_read_file {path,offset?,length?}`: ≤512 KB/call (paginate `offset`; binary = base64).
- `node_write_file {path,content,append?,mkdirs?}`: authored text only (no binary).
- `node_put_file {source,path,overwrite?}`: push chat/cloud files (binary, ≤200 MB). `source` = `<attachments>` path or `hermes-file:<id>` (1/call); `path` = folder or file path. Keeps existing (`photo 2.jpg`, `renamed:true` → tell user final `path`; `overwrite:true` only if asked).
- `node_run {command,cwd?,timeout_s?,background?}`: `sh -c` (`cmd.exe` on Windows) → `exit_code`, `stdout`, `stderr`. Use `background:true` up front for builds/tests/downloads (>45s); running past `timeout_s` (default 75, max 3600) auto-backgrounds with exit notice — don't rerun/poll (`node_process {action:status|wait|kill,id}` only if blocked).

Ask/Smart auto-card `node_run`/`node_write_file`/`node_put_file` (never ask in chat). `path_outside_workspace`: user adds folder in Vixi AI app.

## Boundaries
App UI: `computer/apps` (`node_run` rejects app launch/control). Claude Code/Codex (if asked): `code/claude-code-codex`. Share files: `files/share`. Offline: report & offer result's options — never silently run elsewhere.
