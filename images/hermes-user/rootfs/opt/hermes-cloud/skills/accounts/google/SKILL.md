---
name: accounts-google
description: "Gmail, Drive, Classroom or YouTube through connected_api: read and send mail, find files. Google Calendar and Tasks: calendar_* / todo_* tools."
triggers: ["check my gmail", "any unread emails", "what's on my calendar tomorrow", "find the doc in my drive", "send an email to", "add a meeting", "google classroom", "my youtube subscriptions", gmail, "google calendar", "google drive", "schedule a meeting on my calendar", "my emails"]
tools: [connected_api]
related: [accounts-overview, calendar-events, calendar-todos, messaging-sending, grade-from-lms]
version: 2.3.2
---
# Google (`google`, `www.googleapis.com`)

Read-only at start; writes trigger `needs_access` (`gmail_send`, `gmail_organize`, `calendar_edit`). `google_classroom` and `youtube` connect separately.

## Gmail
Prefix `https://gmail.googleapis.com/gmail/v1/users/me`:
- `GET /messages?q=is:unread newer_than:2d`, `/messages/{id}?format=full` (base64url parts).
- `POST /messages/send {"raw":"<base64url RFC 822>"}` (`messaging/sending`); draft `POST /drafts {"message":{"raw":...}}`; modify `POST /messages/{id}/modify {"removeLabelIds":["INBOX"]}`.

## Calendar and Tasks
Use `calendar_*` (`calendar/events`) and `todo_*` (`calendar/todos`), not `connected_api` (API only for gaps like `GET /calendar/v3/users/me/settings`).

## Drive (read-only)
- `GET /drive/v3/files?q=name contains 'report'&fields=files(id,name,mimeType,modifiedTime,webViewLink)`
- Export Doc `/drive/v3/files/{id}/export?mimeType=text/plain` (Sheet: `text/csv`), text `/drive/v3/files/{id}?alt=media`. Binary/PDF/image: share `webViewLink` or ask to attach.

## Classroom (`google_classroom`, `classroom.googleapis.com/v1`)
`GET /courses?teacherId=me`, `/courses/{id}/students`, `/courses/{id}/courseWork`, `.../studentSubmissions`. Student Drive files: `https://www.googleapis.com/drive/v3/files/{id}/export?mimeType=text/plain` (`education/teacher/grade-from-lms`).

## YouTube (`youtube`, `www.googleapis.com/youtube/v3`)
`GET /subscriptions?part=snippet&mine=true`, `/playlists?part=snippet&mine=true`, `/search?part=snippet&q=...`.
