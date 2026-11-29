---
name: accounts-storage
description: "Dropbox or Box files: list folders, search, download a file to read it, move or delete on request."
triggers: ["file in my dropbox", "search dropbox for", "what's in my dropbox", "box folder", "get the pdf from dropbox", "share a dropbox link", "find the contract in box"]
tools: [connected_api]
related: [accounts-overview, accounts-google, files-read, files-share]
version: 2.2.2
---
# Dropbox (`dropbox`, `api.dropboxapi.com/2`)

All Dropbox calls are `POST` with JSON body. Reads (`dropbox_read`) start on; moves/renames/deletes/saves (`dropbox_save`) trigger `needs_access`.

## Find & read
- List: `POST /files/list_folder {"path": ""}` (root) or `{"path": "/Reports"}`; continue via `POST /files/list_folder/continue {"cursor"}`.
- Search: `POST /files/search_v2 {"query": "invoice", "options": {"max_results": 20}}`.
- Read: `POST /files/get_temporary_link {"path": "/Reports/q3.pdf"}` (4h URL). Download to cloud workspace for `files/read`, or return the link.

## Change
- Move/rename: `POST /files/move_v2 {"from_path","to_path"}`.
- Delete (explicit ask only): `POST /files/delete_v2 {"path"}`.
- Save from public https URL: `POST /files/save_url {"path": "/Reports/q3.pdf", "url": "https://..."}`. Direct binary upload is unsupported here — share via `files/share`.

## Pitfalls
- Paths start with `/`, case-insensitive; root is `""`, not `/`.
- `path/not_found`: not in account (team folders sit under member path).

## Box (`box`, `api.box.com/2.0`)
`GET /folders/0/items` (root), `/folders/{id}/items`, `/search?query=...`, `/files/{id}`. `GET /files/{id}/content` returns text files only; for binary/PDF ask user to attach.
