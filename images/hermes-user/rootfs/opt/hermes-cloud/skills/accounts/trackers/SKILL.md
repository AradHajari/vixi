---
name: accounts-trackers
description: "Issue and task trackers: Linear, Jira, Confluence, Todoist, Asana, ClickUp, Monday, Trello. List what is assigned to the user, create, update and close items."
triggers: ["my linear issues", "jira tickets assigned to me", "add a todoist task", "what's on my plate today", "asana tasks due", "clickup task", "monday board", "trello card", "confluence page about", "create a ticket", "jira ticket", "linear issue", "todo app task", "assign the ticket"]
tools: [connected_api]
related: [accounts-overview, accounts-notion, calendar-todos]
version: 2.2.2
---
# Trackers (`connected_api`)

"What's on my plate": merge `todo_view` + connected trackers by due date. Confirm writes (dictated tasks run directly); first write may trigger `needs_access`.

## Linear (`linear`)
GraphQL (`path=""`): `POST "" {"query":"{ viewer { assignedIssues { nodes { identifier title state { name } dueDate } } } }"}`. Create: `issueCreate(input:{teamId,title,description})`; teams: `{ teams { nodes { id name } } }`.

## Jira and Confluence (`atlassian`)
Write `{cloudid}` literally (auto-filled; if multiple sites, retry with `account="<site>"`).
- Jira: `GET /ex/jira/{cloudid}/rest/api/3/search/jql?jql=assignee=currentUser() AND resolution=Unresolved&fields=summary,status,duedate`; `POST /ex/jira/{cloudid}/rest/api/3/issue`.
- Confluence (`/ex/confluence/{cloudid}/wiki/api/v2`): `GET /pages?title=...`; `GET /pages/{id}?body-format=storage`.

## Todoist (`todoist`, `api.todoist.com/api/v1`)
Personal todos: `calendar/todos`. `GET /tasks/filter?query=today`, `/projects`; `POST /tasks {"content","due_string":"tomorrow 9am"}`; `POST /tasks/{id}/close`.

## Asana, ClickUp, Monday, Trello
- `asana` (`app.asana.com/api/1.0`): `GET /workspaces`, `/tasks?assignee=me&workspace={gid}&completed_since=now`; `POST /tasks {"data":{"name","workspace","assignee":"me"}}`.
- `clickup` (`api.clickup.com/api/v2`): `GET /team`, `/team/{id}/space`, `/list/{id}/task`; `POST /list/{id}/task {"name"}`.
- `monday` (GraphQL `path=""`): `POST "" {"query":"{ boards(limit:10){ id name items_page{ items{ name } } } }"}`.
- `trello` (`api.trello.com/1`, key+token sheet): `GET /members/me/boards`, `/boards/{id}/lists`, `/lists/{id}/cards`; `POST /cards?idList=...&name=...`.
