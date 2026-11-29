---
name: accounts-crm
description: "CRM, scheduling, forms and signatures: Salesforce, HubSpot, Pipedrive, Calendly, Airtable, Typeform, DocuSign. Read records; create or change them on request."
triggers: ["salesforce opportunities", "my open deals", "hubspot contact for", "pipedrive deals", "calendly bookings this week", "airtable base", "typeform responses", "docusign envelope status", "my crm"]
tools: [connected_api]
related: [accounts-overview, accounts-business, accounts-custom-api]
version: 2.1.2
---
# CRM, scheduling & docs (`connected_api`; relative paths)

Confirm payload before writes/signature sends. Airtable starts read-only (`needs_access`).

## CRM
- `salesforce` (`/services/data/v62.0`, company domain): `GET /query?q=SELECT Id,Name,StageName,Amount FROM Opportunity WHERE IsClosed=false`, `/sobjects/{Object}/{id}`, `/sobjects/{Object}/describe`; `POST /sobjects/{Object}`, `PATCH /sobjects/{Object}/{id}`.
- `hubspot`: `GET /crm/v3/objects/contacts?limit=20`, `POST /crm/v3/objects/contacts/search {"filterGroups":[...]}`, `GET /crm/v3/objects/deals`; `POST /crm/v3/objects/contacts {"properties":{...}}` (contacts writable, deals read-only; paginate `after`).
- `pipedrive` (`/api/v1`, company domain): `GET /deals?status=open`, `/persons`, `/activities`; `POST /deals {"title","value","person_id"}`.

## Scheduling
- `calendly`: `GET /users/me` → `uri`; `GET /scheduled_events?user={uri}&status=active&min_start_time=...`, `/event_types?user={uri}`, `/scheduled_events/{uuid}/invitees`.

## Data, forms & signatures
- `airtable`: `GET /meta/bases`, `/meta/bases/{id}/tables`, `/{baseId}/{table}?maxRecords=20&filterByFormula=...` (`offset` paging); `POST` `{"records":[{"fields":{...}}]}`, `PATCH` with `id`.
- `typeform` (read-only): `GET /forms`, `/forms/{id}/responses?page_size=25`.
- `docusign`: `GET /userinfo` → `accounts[].base_uri`, `account_id`; `GET {base_uri}/restapi/v2.1/accounts/{account_id}/envelopes?from_date=...` (if `/userinfo` 401s on live link, use `https://account.docusign.com/oauth/userinfo`).
