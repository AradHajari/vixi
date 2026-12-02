---
name: world-directions
description: "Directions and travel time from A to B by car, on foot or by bike, step by step, with a route map; places near the user."
triggers: ["directions to", "how do i get to", "how long does it take to get to", "drive time from", "walking directions", "route to", "how far is it to", "bike route", "travel time to the airport", "which way to", "how do i walk from", "walk from the station to", "how long is the drive from", "drive from toronto to", "bike from", "when should i leave", "coffee near me", "restaurants nearby", "find a pharmacy near", "how long to drive to", "fahre", "llegar", "aller à"]
tools: [maps]
related: [world-weather, shopping-maps, calendar-events, self-memory]
version: 1.1.0
---
# Directions and travel time

`maps` (OpenStreetMap). Chat draws a map card with "Open in Maps": reply briefly (time, distance, gist) and always include `link`.

- **Route:** `maps(action="route", origin, destination, mode)` — `driving` (default), `walking`, `cycling`, `transit` (next trip from published schedules: `legs` with line, direction, stops, times; where no feed exists only the link). No live traffic or delays: say "about" / "scheduled". Cards link to Google and Apple Maps (`link`, `apple_link`).
- **Steps:** `maps(action="directions", origin, destination, mode)` returns `steps` (text + metres); give first few and last (card shows all).
- **Nearby:** `maps(action="nearby", origin, kind, radius_km)` (`cafe`, `restaurant`, `pharmacy`, `gas`, `bar`, `bakery`, `atm`, `park`, `transit`, `hospital`, `ev_charging`, or keyword; "coffee shops" works). Rows carry `open_now` + `hours_today` when OpenStreetMap has hours: mention which are open; hours can be out of date.
- **Origin:** Address/city from memory; if none, omit `origin` (`needs_location` + "Use my location" button) and ask in 1 line—never guess a city. "My location: lat, lon" → `origin="lat,lon", device=true`.
- **Leave/arrive by:** route time + buffer (10 min driving, 5 walking); read event location via `calendar_events`; remind via `schedule/reminders`.
