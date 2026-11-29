---
name: accounts-more-apps
description: "Figma, Miro, Canva, Zoom, Readwise, Reddit, X, Strava, Oura or Home Assistant through connected_api: reads, comments, posts and smart-home control."
triggers: ["my figma file comments", "zoom meetings today", "post a tweet", "my reddit saved posts", "oura sleep score", "strava runs this week", "readwise highlights", "turn on the kitchen lights", "miro board", "export my canva design"]
tools: [connected_api]
related: [accounts-overview, accounts-custom-api, messaging-sending, accounts-music]
version: 2.1.2
---
# More apps (`connected_api`; relative paths)

Figma, Miro, Reddit, X start read-only (`needs_access` on write). Posts/messages: `messaging/sending`.

## Design & meetings
- `figma`: `GET /me`, `/files/{key}?ids=<nodes>` (always pass `ids`; full files are huge), `/files/{key}/comments`; `POST /files/{key}/comments {"message","client_meta"}`.
- `miro`: `GET /boards?query=...`, `/boards/{id}/items`; `POST /boards/{id}/sticky_notes {"data":{"content"}}`.
- `canva` (read/export): `GET /designs?query=...`, `/folders/{id}/items`; `POST /exports {"design_id","format":{"type":"pdf"}}`, poll `GET /exports/{id}`.
- `zoom`: `GET /users/me/meetings`, `/users/me/recordings`; `POST /users/me/meetings {"topic","start_time","duration"}`.

## Reading & social
- `readwise` (token sheet): `GET /highlights?page_size=50`, `/books`; Reader `GET https://readwise.io/api/v3/list/`.
- `reddit`: `GET /api/v1/me`, `/r/{sub}/hot?limit=10`, `/user/{name}/saved`. `POST /api/submit` & `/api/compose` ignore JSON — pass fields in `query` (`sr`,`kind`,`title`,`text`/`url`; `to`,`subject`,`text`).
- `x`: `GET /users/me`, `/users/{id}/tweets?max_results=10`; `POST /tweets {"text"}`.

## Health & home
- `strava`: `GET /athlete`, `/athlete/activities?per_page=10`, `/athletes/{id}/stats`.
- `oura`: `GET /usercollection/daily_sleep?start_date=...&end_date=...`, `/usercollection/daily_readiness`, `/usercollection/daily_activity`.
- `home_assistant` (https `/api`, URL+token sheet): `GET /states`, `/states/{entity_id}`; `POST /services/{domain}/{service} {"entity_id":"light.kitchen"}`. Lights/switches/climate: act & report; locks/garages/alarms: confirm first.
