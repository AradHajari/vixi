---
name: accounts-notion
description: "Notion pages and databases the user shared with Vixi: search, read page content, append text, add or update database rows."
triggers: ["find my notion page", "add this to notion", "what's in my notion roadmap", "notion database", "save these notes to notion", "update the notion task", "search notion", "notion page", "in notion", "my notion workspace"]
tools: [connected_api]
related: [accounts-overview, accounts-trackers]
version: 2.1.2
---
# Notion (`notion`, `api.notion.com/v1`)

`Notion-Version` header is auto-added. Only pages/databases shared with Vixi are visible (empty search usually means not shared).

## Read
- Search: `POST /search {"query": "roadmap", "page_size": 10}`.
- Page: `GET /pages/{id}`; content `GET /blocks/{id}/children?page_size=100` (paginate via `start_cursor`; blocks with `has_children` need separate calls).
- Database: schema `GET /databases/{id}`; rows `POST /databases/{id}/query {"filter": {...}, "sorts": [...]}`.

## Write (confirm text/row first)
- Append: `PATCH /blocks/{page_id}/children {"children": [{"object":"block","type":"paragraph","paragraph":{"rich_text":[{"text":{"content":"..."}}]}}]}` (also `heading_2`, `bulleted_list_item`, `to_do` with `checked`).
- New row: `POST /pages {"parent":{"database_id":"..."},"properties":{...}}`.
- Update properties: `PATCH /pages/{id} {"properties": {...}}`.

## Pitfalls
- Limits: 2,000 chars/rich_text item, 100 blocks/append — split long content.
- UUIDs work with or without dashes.
- `object_not_found` / `restricted_resource`: not shared (share via page `•••` → Connections).
