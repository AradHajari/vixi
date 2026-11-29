---
name: accounts-custom-api
description: "The user has an API key for a service Vixi has no connector for: save it as a custom API (base URL, header, secret), test it, call it with connected_api."
triggers: ["I have an api key for", "connect my own api", "use our internal api", "custom api", "call this endpoint with my token", "there's no connector for", "add an api"]
tools: [connectors, connected_api]
related: [accounts-overview, browser-sign-in]
version: 2.1.2
---
# Custom API (`connection="custom_api"`)

For https APIs without a connector when the user has an API key/token. Keys stay in the vault; never ask for them in chat.

## Set up
1. Confirm the https base URL and auth header format (`Authorization: Bearer {secret}` or `X-API-Key: {secret}`).
2. Call `connectors(action="connect", id="custom_api", reason=...)` (shows 4-field sheet: name, base URL, header template, key). Give the user the base URL and header template to enter, end turn, resume on `[connection custom_api] …`.
3. Test with one safe `GET`: `connected_api(connection="custom_api", path="<path>")`. On 401/403, no Reconnect button appears — re-call `connectors(action="connect", id="custom_api")`.
4. Also file `connectors(action="request", id="<service>", reason=...)`.

## Calling & pitfalls
- `path`: relative to saved base URL or full URL on the same host (other hosts rejected).
- Multiple saved APIs: pass `account="<name>"` (omitted uses newest; wrong name lists saved names).
- Header template must contain `{secret}` once; base URL must have no query string.
- Username/password Basic auth is unsupported (websites use `browser/sign-in`).
- 404 on every path usually means the base URL includes or omits a version segment like `/v1`.
