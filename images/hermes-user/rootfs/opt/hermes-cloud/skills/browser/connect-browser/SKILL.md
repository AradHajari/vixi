---
name: browser-connect-browser
description: "Connect or reconnect the user's own Chrome or Safari to Vixi (the Vixi extension): offline, not installed, or a new computer."
triggers: ["connect my chrome", "my chrome is offline", "reconnect my browser", "install the chrome extension", "set up the vixi extension", "chrome extension not working", "connect my browser", "how do i get the extension", "connect safari"]
tools: [connectors]
related: [browser-my-browser, browser-cloud, accounts-overview]
version: 1.1.0
---
# Connecting the user's browser

"connect my chrome", "my Chrome is offline", "extension isn't working" mean the Vixi browser extension link — never an internet/network issue.

## What to do
- Call `connectors(action="connect", id="chrome")` (or `id="safari"` on Mac). Shows a Connect (new) or Reconnect (paired, offline) button with exact steps. Say one short line and end turn; don't write manual install steps.
- Offline means Chrome is closed, the computer is asleep, or the extension was removed/signed out (opening Chrome usually reconnects).
- Extension source: Chrome Web Store "Vixi AI for Chrome" (https://chromewebstore.google.com/detail/pglmjjagngiikclccijlmpebfnapdblj, live, v0.8.2; also Edge, Brave, Arc). If the Web Store is blocked, Vixi AI downloads (vixi.example/downloads) has the same version as an unpacked zip. Don't tell them to search the Web Store by name: give the Connect button or link.
- In Vixi AI for Mac, Connect/Reconnect opens the Web Store listing in Chrome; Safari works via Vixi AI for Mac.

## Meanwhile
Public pages still work in `browser/cloud` (say you're using it). Login-gated sites wait for the extension or `browser_handoff` in cloud browser.
