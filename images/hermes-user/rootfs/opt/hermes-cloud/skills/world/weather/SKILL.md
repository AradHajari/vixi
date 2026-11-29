---
name: world-weather
description: "Weather now and the forecast for any place: temperature (hot, warm, cold), rain, snow, sunny or cloudy, wind, what to wear, trip weather."
triggers: ["what's the weather", "weather today", "will it rain", "do i need an umbrella", "umbrella tomorrow", "which is warmer", "how cold will it be", "weather on", "do i need a jacket", "forecast for the weekend", "how cold is it", "is it going to snow", "weather in", "temperature tomorrow", "best day this week for a picnic", "weather for my trip", "will it be sunny", "how warm is it", "is it hot outside", "clima", "météo", "wetter", "tiempo"]
tools: [weather]
related: [world-directions, calendar-events, self-memory]
version: 1.0.1
---
# Weather

`weather(location?, date?, days?, units?)` returns `current`, `hourly` (24h), `daily` (≤9d), `units`, `source`. Chat shows a weather card: answer in 1-2 sentences (place, condition, temps) without repeating every number.

- **Location:** city + region/country ("Portland, Oregon"), address, postcode, or `lat,lon`. User's weather: city from memory; else omit `location` (time-zone city, `approximate`, "Use my location" button—say "for Toronto (from your time zone)").
- **Shared location:** "My location: 43.65, -79.38" → `weather(location="43.65,-79.38", device=true)`. Offer once to remember city (`self/memory`); never store coordinates.
- **Day:** `date` (`YYYY-MM-DD` from current time) returns `focus`. Beyond 9 days: say too early and give seasonal typicals clearly marked as typical.
- **Advice & units:** Derive jacket/umbrella/sunscreen (`uv` 6+)/best day from numbers (`precip` = amount, not chance unless `precip_prob` present). Auto units (°F US, °C else); honor preference via `units`. Never invent weather; on failure, say weather service didn't answer and offer to retry.
