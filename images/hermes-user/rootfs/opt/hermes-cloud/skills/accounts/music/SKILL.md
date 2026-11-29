---
name: accounts-music
description: "Control the user's Spotify: find a device, play a song, album or playlist, pause, skip, queue, volume, what's playing."
triggers: ["play some music", "play a lofi playlist", "play jazz on spotify", "pause spotify", "skip this song", "what's playing", "queue this track", "turn the music down", spotify, "put on a song", "play my playlist"]
tools: [connected_api]
related: [accounts-overview, computer-apps]
version: 2.1.2
---
# Spotify (`spotify`, `api.spotify.com/v1`)

Needs Spotify Premium + an open Spotify app. Reversible actions — run directly and report what is playing.

## Recipe
1. Search: `GET /search?q=blue+train&type=track,playlist,album&limit=5` (URIs: `spotify:track:...`).
2. Play: `PUT /me/player/play` with `{"uris": ["spotify:track:..."]}` (tracks), `{"context_uri": "spotify:playlist:..."}` (album/playlist), or empty body (resume). Omit `device_id` and don't pre-fetch devices: uses active device or auto-picks a sole open device. If multiple devices exist, the result lists them — retry with `query={"device_id": ...}` (never invent ids).
3. Controls: pause `PUT /me/player/pause`, next `POST /me/player/next`, prev `POST /me/player/previous`, volume `PUT /me/player/volume?volume_percent=40`, queue `POST /me/player/queue?uri=spotify:track:...`.
4. Status: `GET /me/player/currently-playing`; devices if needed: `GET /me/player/devices`.

## Pitfalls
- `403` "Premium required" or `404` no device open: tell user what to fix; don't retry unchanged.
- Saved playlists/library aren't in granted scopes: search by name or ask for playlist URL (id is in URL).
