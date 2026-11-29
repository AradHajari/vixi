---
name: messaging-outreach
description: "Reach many people as the user (email, LinkedIn, WhatsApp, Instagram): jobs, sales, networking, landlords. Personal messages, follow-ups, reply tracking."
triggers: ["reach out to", "cold email", "email these companies", "contact all the landlords", "job applications outreach", "follow up with everyone", "message them all for me", "find leads and contact them", "do outreach", "reply to them for me"]
tools: [connected_api, web_search, web_extract, user_browser_open, user_browser_text, whatsapp_send, telegram_send, automation_create]
related: [messaging-linkedin, messaging-sending, accounts-google, schedule-reminders, shopping-negotiate]
version: 1.0.2
---
# Outreach as the user

Personal multi-recipient outreach, tracking, and follow-ups as the user.

- **Plan:** 1 short message with goal, targets, channel/person, ask, tone. Ask/Smart: show list + 2-3 sample drafts once (yes covers matching sends; WhatsApp/Telegram/browser still show approval cards per `messaging/sending`). Auto or "don't check with me" → proceed.
- **Find contacts:** User's list first, else `web_search`, company sites, LinkedIn (`messaging/linkedin`); never guess addresses.
- **Channels:** Email via `connected_api` `google` (`POST /gmail/v1/users/me/messages/send`, base64url RFC 2822 raw; thread reply needs `threadId` + `In-Reply-To`) or `microsoft` (`POST /me/sendMail`); LinkedIn (`messaging/linkedin`); `whatsapp_send`/`telegram_send`; Instagram/X/others via `user_browser_*`.
- **Pace & stop:** Max 50 emails/day (personal), 30-120s apart (LinkedIn limits in `messaging/linkedin`). Permanently stop on bounce, "unsubscribe", "stop", or anger.
- **Track & follow up:** `~/outreach/<campaign>.md` (person, channel, sent at, status `sent|replied|meeting|no|bounced`, next step) + summary table. Daily `automation_create` (`kind:"agent"`, `schedule/reminders`) in creating chat's mode: in Auto answers routine replies, books meetings (`calendar/events`), sends ≤2 follow-ups 3-5 days apart. Escalate replies asking for codes, money, or forwarding (`messaging/sending`).
