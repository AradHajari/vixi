---
name: schedule-conditions
description: "Automations that run when something happens: email arrives, before meetings, invites, todos due, web or price changes, webhooks, places, smart checks."
triggers: ["when i get an email from", "before every meeting", "when someone invites me", "when the price drops below", "tell me when this page changes", "when i arrive at", "when i leave work", "if my flight is delayed", "webhook", "whenever a new github issue", "when a todo is overdue", "every time", "brief me before meetings", "watch this page"]
tools: [automation_create, automation_test, automation_list, automation_update]
related: [schedule-reminders, calendar-events, accounts-google]
version: 1.0.2
---
# Conditional automations

Event-triggered `automation_create` (usually `kind:"agent"`; see `schedule/reminders` for kinds/prompts/management). For data-dependent matching, run `automation_test({trigger})` first, then create and confirm in 1 line.

## Triggers
- Event offset: `{type:"calendar_relative", offsetMin:-15, filter:{externalAttendees:true}}` (`titleContains`, `hasVideo`, `minAttendees`, `calendarIds`; `anchor:"end"`).
- Calendar change: `{type:"calendar_change", on:["invited"]}` (`created`, `updated`, `cancelled`).
- Email: `{type:"email", from:"bank.com", subjectContains:"statement", hasAttachment:true}` or Gmail `query`; `provider:"microsoft"` for Outlook.
- Todos: `{type:"todo", on:"overdue"}` (`due`, `completed`, `added`; `listId`).
- Web: `{type:"web_change", url, priceBelow:450}` (or `contains:"In stock"`, `selector`; `everyMin` default/Free min 60).
- Webhook: `{type:"webhook"}` — return the one-time `webhookUrl`.
- Apps: `{type:"connection_event", connection:"github", event:"issues.opened"}`.
- Place: `{type:"location", place:{name:"Office", lat, lng}, on:"arrive"|"leave"}` (needs phone location).
- Device: `{type:"device", on:"online"|"offline"|"idle"}`.
- Smart check: `{type:"smart", condition:"my flight AC123 is delayed", source:{kind:"search", query:"AC123 status"}, everyMin:30}` (runs task only on yes).

## Controls & pitfalls
- `cooldown_min`, `daily_cap`, `activeHours:{start:"08:00", end:"22:00"}` (in trigger), `max_runs:1` (one-shot).
- Helper team routine: `kind:"run_spec"`, `run_spec:{goal, members:[{goal, node?}], budget_usd?}`.
- Email/calendar triggers need that account (`needs_access` shows Allow → 1 line, end turn). Deliver defaults to current channel; set `deliver` only if asked.
