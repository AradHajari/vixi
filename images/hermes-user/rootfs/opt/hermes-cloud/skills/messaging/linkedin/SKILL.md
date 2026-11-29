---
name: messaging-linkedin
description: "LinkedIn as the user: find people, send connection requests with a note, message connections, follow up, answer replies, post. Through their signed-in browser."
triggers: ["connect with him on linkedin", "send a linkedin message", "message recruiters on linkedin", "add hiring managers on linkedin", "linkedin connection request", "reply to my linkedin messages", "post this on linkedin", "find people at", linkedin, "grow my network"]
tools: [user_browser_open, user_browser_text, user_browser_snapshot, user_browser_click, user_browser_type, user_browser_press, browser_exec, automation_create]
related: [messaging-outreach, messaging-sending, browser-my-browser, schedule-reminders, browser-sign-in]
version: 1.0.2
---
# LinkedIn as the user

No personal API: use user's signed-in browser (`user_browser_*`, background tabs; `browser/my-browser`), fallback `browser_exec` + saved login (`browser/sign-in`).

- **Find:** `https://www.linkedin.com/search/results/people/?keywords=<role company city>` (`&network=["S"]` for 2nd-degree); read profiles with `user_browser_text`.
- **Connect:** Connect (or under More) → Add a note (≤300 chars: 1 profile detail + why connecting, no pitch).
- **Message:** Message on profile or `/messaging/` (3-5 short sentences, 1 clear ask). Connect first if not connected (InMail needs Premium).
- **Hard safety limits:** Max ~20 invites & 40 new messages/day, 30-90s apart. Stop for the day on warnings, CAPTCHA, or "invitation limit". Never send identical text to many people; read only needed profiles. Stop on decline, "stop", or 2 unanswered follow-ups.
- **Track & follow up:** Log in `~/outreach/<campaign>.md` (name, URL, sent, status, next step). Twice-daily `automation_create` (`kind:"agent"`, `schedule/reminders`) checks `/messaging/` + `/mynetwork/invitation-manager/sent/`, answers routine replies in user's voice (if Auto), escalates important ones. Approval per `messaging/sending` (include planned notes in plan once).
