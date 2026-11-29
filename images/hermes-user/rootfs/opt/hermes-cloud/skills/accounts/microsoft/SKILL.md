---
name: accounts-microsoft
description: "Outlook mail (Microsoft 365) through Microsoft Graph: read, send and reply as the user. Outlook calendar and To Do: calendar_* / todo_* tools."
triggers: ["check my outlook", "outlook calendar this week", "send from my work email", "reply to that outlook email", "microsoft 365", "teams meeting in my calendar", "outlook unread"]
tools: [connected_api]
related: [accounts-overview, messaging-sending, browser-my-browser, calendar-events, calendar-todos]
version: 2.3.2
---
# Microsoft (`microsoft`, `graph.microsoft.com/v1.0`)

Starts read-only (`mail_read`, `calendar_read`). Writes trigger `needs_access`: `mail_send` (send/reply), `mail_organize` (drafts/move/flag/delete), `calendar_edit`.

## Mail
- Unread: `GET /me/messages?$top=20&$orderby=receivedDateTime desc&$filter=isRead eq false&$select=subject,from,receivedDateTime,bodyPreview`.
- Message: `GET /me/messages/{id}` (`body.content` is HTML). Search: `GET /me/messages?$search="invoice"`.
- Send: `POST /me/sendMail {"message":{"subject","body":{"contentType":"Text","content"},"toRecipients":[{"emailAddress":{"address"}}]}}` (`messaging/sending`).
- Reply: `POST /me/messages/{id}/reply {"comment": "..."}`. Draft: `POST /me/messages` (same message object).

## Calendar and To Do
Use `calendar_*` (`calendar/events`) and `todo_*` (`calendar/todos`), not raw Graph calls.

## Limits & pitfalls
- Only mail & calendar scopes are granted: OneDrive, Teams chats, and mailbox settings fail with 403/`not_supported` (reconnecting won't fix). For OneDrive files, ask user to attach/share or open in `browser/my-browser`.
- OData filters are case-sensitive; `$search` cannot combine with `$filter` or `$orderby`.
- Work accounts may need admin consent — tell the user who can approve.
