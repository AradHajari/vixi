# @hermes/mock-api

In-memory mock of the Hermes control API (`docs/API.md`) and the edge (`/u/api/sessions*` with a realistic SSE chat stream, `/v1/connect` WebSocket with presence + events). For local dev and Playwright only — never deploy.

```sh
pnpm --filter @hermes/mock-api start     # control http://127.0.0.1:4010, edge http://127.0.0.1:4011
pnpm --filter @hermes/mock-api test      # drives it with the real HermesClient
```

Seeded accounts: `admin@hermes.test` / `admin-password` (admin, running), `demo@hermes.test` / `demo-password` (asleep).

| Env | Default | |
|---|---|---|
| `MOCK_API_PORT` / `MOCK_EDGE_PORT` | 4010 / 4011 | |
| `MOCK_HOST` | 127.0.0.1 | |
| `MOCK_PROVISION_MS` | 2500 | signup → `running` |
| `MOCK_WAKE_MS` | 2000 | `waking` → `running` |
| `MOCK_CHUNK_MS` | 35 | delay between `assistant.delta` chunks |
| `MOCK_DEVICE_CODE_POLLS` | 2 | polls before a device-code flow completes |
| `ADMIN_EMAILS` | admin@hermes.test | comma-separated |
| `MOCK_GOOGLE` / `MOCK_APPLE` | off | `1` enables the sign-in features in `/v1/config` |
| `MOCK_LOG` | off | `1` logs requests |

Behaviour notes:
- Chat replies: messages containing `code`/`python` reply with a code block + table (tool `terminal`); `long`/`slow` stream 60 paragraphs (for Stop tests); anything else echoes with tools `web_search`, `memory`. Events: `run.started`, `tool.started`/`tool.completed`, `assistant.delta`…, `run.completed`.
- Connections: OAuth providers other than GitHub are `configured:false` and `start` returns 501 `not_configured`. GitHub's OAuth URL is a mock page that connects and closes itself.
- Edge requests to an asleep instance wake it and set `x-hermes-woke`.
- LMS fakes (`src/lms.ts`) under `/lms`: Google Classroom v1 + Drive v3 + token endpoint, and Canvas `/api/v1` (Link pagination, `update_grades` + progress, rubric, file downloads). Seed: "Period 3 Algebra", 6 students, "Quadratics quiz" with 6 PDF/PNG submissions. Bearer `mock-classroom-token` / `mock-canvas-token`. Point control at them with `LMS_MOCK_URL=http://127.0.0.1:4010/lms`. `POST /lms/_mock/turn-in {provider, courseId, courseworkId}` hands in work for new coursework; `POST /lms/_mock/reset`.

Test hooks (control port, mock only):
- `POST /__mock/credential-request {email, …overrides}` → pushes a `credential_request` event
- `POST /__mock/mandate {email, amount?, merchant?, …}` → pushes a `mandate` event
- `POST /__mock/instance {email, status}` → sets status and pushes presence
- `POST /__mock/pair` → a node pairing code to approve
- `POST /__mock/reset`
