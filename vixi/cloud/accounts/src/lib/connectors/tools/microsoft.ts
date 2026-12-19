import { clip, connectorFetch } from "../http";
import type { ConnectorDef, ToolDef } from "../types";
import { arr, bool, int, isDateOnly, need, opt, s } from "./util";

const GRAPH = "https://graph.microsoft.com/v1.0/me";

const addresses = (v: unknown) => arr(v).map((address) => ({ emailAddress: { address } }));
const recipients = { type: "array", items: { type: "string" }, description: "Email addresses." } as const;
const MAIL_FIELDS = "id,subject,from,toRecipients,ccRecipients,receivedDateTime,bodyPreview,isRead,conversationId,hasAttachments,webLink";

interface GraphMail {
  id: string;
  subject?: string;
  from?: { emailAddress?: { address?: string; name?: string } };
  toRecipients?: { emailAddress?: { address?: string } }[];
  ccRecipients?: { emailAddress?: { address?: string } }[];
  receivedDateTime?: string;
  bodyPreview?: string;
  body?: { content?: string };
  isRead?: boolean;
  conversationId?: string;
  hasAttachments?: boolean;
  webLink?: string;
}

const who = (r?: { emailAddress?: { address?: string; name?: string } }) =>
  r?.emailAddress?.name && r.emailAddress.address ? `${r.emailAddress.name} <${r.emailAddress.address}>` : r?.emailAddress?.address;

const mail = (m: GraphMail) => ({
  id: m.id,
  subject: m.subject,
  from: who(m.from),
  to: m.toRecipients?.map(who),
  cc: m.ccRecipients?.length ? m.ccRecipients.map(who) : undefined,
  received: m.receivedDateTime,
  preview: m.bodyPreview,
  unread: m.isRead === false,
  conversation_id: m.conversationId,
  has_attachments: m.hasAttachments,
  link: m.webLink,
});

function message(a: Record<string, unknown>) {
  return {
    subject: s(a.subject) ?? "",
    body: { contentType: bool(a.is_html) ? "HTML" : "Text", content: s(a.body) ?? "" },
    toRecipients: addresses(a.to),
    ...(arr(a.cc).length ? { ccRecipients: addresses(a.cc) } : {}),
    ...(arr(a.bcc).length ? { bccRecipients: addresses(a.bcc) } : {}),
  };
}

const composeProps = {
  to: recipients,
  subject: { type: "string" },
  body: { type: "string" },
  cc: recipients,
  bcc: recipients,
  is_html: { type: "boolean", default: false },
} as const;

/** Graph takes a wall-clock time plus a zone: an offset time becomes UTC, a bare date an all-day start. */
export function graphTime(value: string, timeZone: string | undefined): { dateTime: string; timeZone: string } {
  if (isDateOnly(value)) return { dateTime: `${value}T00:00:00`, timeZone: timeZone ?? "UTC" };
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    return { dateTime: new Date(value).toISOString().replace(/\.\d{3}Z$/, ""), timeZone: "UTC" };
  }
  return { dateTime: value, timeZone: timeZone ?? "UTC" };
}

interface GraphEvent {
  id: string;
  subject?: string;
  start?: { dateTime?: string; timeZone?: string };
  end?: { dateTime?: string; timeZone?: string };
  isAllDay?: boolean;
  location?: { displayName?: string };
  attendees?: { emailAddress?: { address?: string }; status?: { response?: string } }[];
  bodyPreview?: string;
  onlineMeeting?: { joinUrl?: string };
  webLink?: string;
  isCancelled?: boolean;
}

const event = (e: GraphEvent) => ({
  id: e.id,
  subject: e.subject,
  start: e.start?.dateTime,
  end: e.end?.dateTime,
  timezone: e.start?.timeZone,
  all_day: e.isAllDay,
  location: e.location?.displayName || undefined,
  attendees: e.attendees?.map((x) => ({ email: x.emailAddress?.address, response: x.status?.response })),
  preview: e.bodyPreview || undefined,
  join_url: e.onlineMeeting?.joinUrl,
  link: e.webLink,
  cancelled: e.isCancelled,
});

const eventProps = {
  subject: { type: "string" },
  start: { type: "string", description: "Date-time (2026-03-01T15:00:00, with an offset or with timezone), or YYYY-MM-DD for all day." },
  end: { type: "string", description: "Same form as start." },
  timezone: { type: "string", description: "Windows or IANA zone for times without an offset; default UTC." },
  body: { type: "string" },
  location: { type: "string" },
  attendees: recipients,
  online_meeting: { type: "boolean", description: "Add a Teams meeting link." },
} as const;

function eventBody(a: Record<string, unknown>) {
  const tz = s(a.timezone);
  const start = s(a.start);
  const end = s(a.end);
  return {
    ...opt("subject", s(a.subject)),
    ...(start ? { start: graphTime(start, tz), ...(isDateOnly(start) ? { isAllDay: true } : {}) } : {}),
    ...(end ? { end: graphTime(end, tz) } : {}),
    ...(s(a.body) ? { body: { contentType: "Text", content: s(a.body) } } : {}),
    ...(s(a.location) ? { location: { displayName: s(a.location) } } : {}),
    ...(a.attendees !== undefined ? { attendees: arr(a.attendees).map((address) => ({ emailAddress: { address }, type: "required" })) } : {}),
    ...(a.online_meeting !== undefined ? { isOnlineMeeting: bool(a.online_meeting) } : {}),
  };
}

const id = (v: unknown) => encodeURIComponent(s(v) ?? "");

const outlookTools: ToolDef[] = [
  {
    slug: "OUTLOOK_SEARCH_EMAILS",
    name: "Search emails",
    description: "Search mail by words, or list a folder's newest messages (inbox by default), optionally unread only.",
    facet: "read",
    keywords: ["inbox", "find", "unread", "messages", "mail"],
    input: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to search for (sender, subject, body)." },
        folder: { type: "string", default: "inbox", description: "inbox, sentitems, drafts, archive, deleteditems or a folder id. Ignored with query." },
        unread_only: { type: "boolean", default: false },
        max_results: { type: "integer", default: 10, description: "1 to 50." },
      },
    },
    async run(ctx, a) {
      const top = int(a.max_results, 10, 1, 50);
      const res = s(a.query)
        ? await ctx.json<{ value?: GraphMail[] }>(`${GRAPH}/messages`, {
            query: { $search: `"${need(a.query).replace(/"/g, "")}"`, $top: top, $select: MAIL_FIELDS },
          })
        : await ctx.json<{ value?: GraphMail[] }>(`${GRAPH}/mailFolders/${id(a.folder ?? "inbox")}/messages`, {
            query: { $top: top, $select: MAIL_FIELDS, $orderby: "receivedDateTime desc", $filter: bool(a.unread_only) ? "isRead eq false" : undefined },
          });
      return { messages: (res.value ?? []).map(mail) };
    },
  },
  {
    slug: "OUTLOOK_GET_EMAIL",
    name: "Read email",
    description: "Read one email in full as text.",
    facet: "read",
    input: { type: "object", properties: { message_id: { type: "string" } }, required: ["message_id"] },
    async run(ctx, a) {
      const m = await ctx.json<GraphMail>(`${GRAPH}/messages/${id(a.message_id)}`, {
        query: { $select: `${MAIL_FIELDS},body` },
        headers: { prefer: 'outlook.body-content-type="text"' },
      });
      return { ...mail(m), body: clip(m.body?.content ?? "", 50_000) };
    },
  },
  {
    slug: "OUTLOOK_SEND_EMAIL",
    name: "Send email",
    description: "Send an email from the connected account (a copy is saved in Sent Items).",
    facet: "write",
    keywords: ["compose", "write", "mail"],
    input: { type: "object", properties: composeProps, required: ["to", "subject", "body"] },
    async run(ctx, a) {
      await ctx.api(`${GRAPH}/sendMail`, { body: { message: message(a), saveToSentItems: true } });
      return { sent: true };
    },
  },
  {
    slug: "OUTLOOK_REPLY_EMAIL",
    name: "Reply to email",
    description: "Reply to a message (to everyone on it with reply_all).",
    facet: "write",
    keywords: ["respond", "answer"],
    input: {
      type: "object",
      properties: { message_id: { type: "string" }, body: { type: "string" }, reply_all: { type: "boolean", default: false } },
      required: ["message_id", "body"],
    },
    async run(ctx, a) {
      await ctx.api(`${GRAPH}/messages/${id(a.message_id)}/${bool(a.reply_all) ? "replyAll" : "reply"}`, { body: { comment: s(a.body) } });
      return { sent: true };
    },
  },
  {
    slug: "OUTLOOK_CREATE_DRAFT",
    name: "Create draft",
    description: "Save an email as a draft without sending it.",
    facet: "write",
    keywords: ["compose", "draft"],
    input: { type: "object", properties: composeProps, required: ["subject", "body"] },
    async run(ctx, a) {
      const m = await ctx.json<GraphMail>(`${GRAPH}/messages`, { body: message(a) });
      return { id: m.id, link: m.webLink };
    },
  },
  {
    slug: "OUTLOOK_MARK_EMAIL",
    name: "Mark read or unread",
    description: "Mark a message read or unread.",
    facet: "write",
    keywords: ["read", "unread"],
    input: { type: "object", properties: { message_id: { type: "string" }, is_read: { type: "boolean" } }, required: ["message_id", "is_read"] },
    async run(ctx, a) {
      const m = await ctx.json<GraphMail>(`${GRAPH}/messages/${id(a.message_id)}`, { method: "PATCH", body: { isRead: bool(a.is_read) } });
      return { id: m.id, unread: m.isRead === false };
    },
  },
  {
    slug: "OUTLOOK_LIST_EVENTS",
    name: "List calendar events",
    description: "List calendar events between two times, recurring ones expanded.",
    facet: "read",
    keywords: ["calendar", "schedule", "agenda", "meetings", "today", "week"],
    input: {
      type: "object",
      properties: {
        start: { type: "string", description: "ISO date-time; defaults to now." },
        end: { type: "string", description: "ISO date-time; defaults to a week after start." },
        timezone: { type: "string", description: "Zone to show times in (IANA or Windows); default UTC." },
        max_results: { type: "integer", default: 50 },
      },
    },
    async run(ctx, a) {
      const start = s(a.start) ? new Date(need(a.start)) : new Date();
      const end = s(a.end) ? new Date(need(a.end)) : new Date(start.getTime() + 7 * 86_400_000);
      const res = await ctx.json<{ value?: GraphEvent[] }>(`${GRAPH}/calendarView`, {
        query: {
          startDateTime: start.toISOString(),
          endDateTime: end.toISOString(),
          $top: int(a.max_results, 50, 1, 200),
          $orderby: "start/dateTime",
          $select: "id,subject,start,end,isAllDay,location,attendees,bodyPreview,onlineMeeting,webLink,isCancelled",
        },
        headers: { prefer: `outlook.timezone="${(s(a.timezone) ?? "UTC").replace(/"/g, "")}"` },
      });
      return { events: (res.value ?? []).map(event) };
    },
  },
  {
    slug: "OUTLOOK_CREATE_EVENT",
    name: "Create calendar event",
    description: "Create a calendar event; attendees get an invitation.",
    facet: "write",
    keywords: ["calendar", "meeting", "schedule", "invite", "book"],
    input: { type: "object", properties: eventProps, required: ["subject", "start", "end"] },
    async run(ctx, a) {
      return event(await ctx.json<GraphEvent>(`${GRAPH}/events`, { body: eventBody(a) }));
    },
  },
  {
    slug: "OUTLOOK_UPDATE_EVENT",
    name: "Update calendar event",
    description: "Change an event; only the fields given change.",
    facet: "write",
    keywords: ["reschedule", "move", "edit"],
    input: { type: "object", properties: { event_id: { type: "string" }, ...eventProps }, required: ["event_id"] },
    async run(ctx, a) {
      return event(await ctx.json<GraphEvent>(`${GRAPH}/events/${id(a.event_id)}`, { method: "PATCH", body: eventBody(a) }));
    },
  },
  {
    slug: "OUTLOOK_DELETE_EVENT",
    name: "Delete calendar event",
    description: "Delete a calendar event.",
    facet: "destructive",
    keywords: ["cancel", "remove"],
    input: { type: "object", properties: { event_id: { type: "string" } }, required: ["event_id"] },
    async run(ctx, a) {
      await ctx.api(`${GRAPH}/events/${id(a.event_id)}`, { method: "DELETE" });
      return { id: s(a.event_id), deleted: true };
    },
  },
];

// ── OneDrive ──────────────────────────────────────────────────────────────────────────────────────

const ITEM_FIELDS = "id,name,size,webUrl,lastModifiedDateTime,file,folder,parentReference";
const MAX_DOWNLOAD = 2 * 1024 * 1024;

interface DriveItem {
  id: string;
  name: string;
  size?: number;
  webUrl?: string;
  lastModifiedDateTime?: string;
  file?: { mimeType?: string };
  folder?: { childCount?: number };
  parentReference?: { path?: string };
  "@microsoft.graph.downloadUrl"?: string;
}

const item = (i: DriveItem) => ({
  id: i.id,
  name: i.name,
  type: i.folder ? "folder" : (i.file?.mimeType ?? "file"),
  size: i.size,
  modified: i.lastModifiedDateTime,
  path: i.parentReference?.path?.replace(/^\/drive\/root:?/, "") || "/",
  link: i.webUrl,
});

/** `/drive/root:/a/b.txt:` for a path, each segment encoded. */
const byPath = (path: string) =>
  `${GRAPH}/drive/root:/${path
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/")}:`;

const textual = (mime = "") => /^text\/|json|xml|csv|javascript|yaml|markdown/.test(mime);

const oneDriveTools: ToolDef[] = [
  {
    slug: "ONE_DRIVE_SEARCH_FILES",
    name: "Search files",
    description: "Find files and folders by name or content.",
    facet: "read",
    keywords: ["documents", "find", "onedrive"],
    input: { type: "object", properties: { query: { type: "string" }, max_results: { type: "integer", default: 20 } }, required: ["query"] },
    async run(ctx, a) {
      const q = need(a.query).replace(/'/g, "''");
      const res = await ctx.json<{ value?: DriveItem[] }>(`${GRAPH}/drive/root/search(q='${encodeURIComponent(q)}')`, {
        query: { $top: int(a.max_results, 20, 1, 100), $select: ITEM_FIELDS },
      });
      return { items: (res.value ?? []).map(item) };
    },
  },
  {
    slug: "ONE_DRIVE_LIST_FOLDER",
    name: "List folder",
    description: "List a folder by path (root by default).",
    facet: "read",
    input: { type: "object", properties: { path: { type: "string", description: "e.g. Documents/Reports; empty for the root." } } },
    async run(ctx, a) {
      const path = s(a.path)?.replace(/^\/+|\/+$/g, "");
      const res = await ctx.json<{ value?: DriveItem[] }>(path ? `${byPath(path)}/children` : `${GRAPH}/drive/root/children`, {
        query: { $top: 200, $select: ITEM_FIELDS },
      });
      return { items: (res.value ?? []).map(item) };
    },
  },
  {
    slug: "ONE_DRIVE_GET_FILE_CONTENT",
    name: "Read file",
    description: "Read a text file's content by item id or path; other files return their details and link.",
    facet: "read",
    keywords: ["open", "read", "document"],
    input: { type: "object", properties: { item_id: { type: "string" }, path: { type: "string" } } },
    async run(ctx, a) {
      const url = s(a.item_id) ? `${GRAPH}/drive/items/${id(a.item_id)}` : s(a.path) ? byPath(need(a.path)) : undefined;
      if (!url) return { error: "Give item_id or path." };
      const meta = await ctx.json<DriveItem>(url);
      const download = meta["@microsoft.graph.downloadUrl"];
      if (!meta.file || !download || !textual(meta.file.mimeType) || (meta.size ?? 0) > MAX_DOWNLOAD) {
        return { ...item(meta), content: null, note: "This item is not a small text file; open it with the link." };
      }
      // A pre-authenticated download URL: fetched without the account's token.
      const res = await connectorFetch(download, {}, 30_000);
      return { ...item(meta), content: clip(await res.text()) };
    },
  },
  {
    slug: "ONE_DRIVE_UPLOAD_FILE",
    name: "Save text file",
    description: "Create or replace a text file at a path (up to 4 MB).",
    facet: "write",
    keywords: ["save", "write", "create", "upload"],
    input: { type: "object", properties: { path: { type: "string", description: "e.g. Documents/notes.md" }, content: { type: "string" } }, required: ["path", "content"] },
    async run(ctx, a) {
      const saved = await ctx.json<DriveItem>(`${byPath(need(a.path))}/content`, {
        method: "PUT",
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: s(a.content) ?? "",
      });
      return item(saved);
    },
  },
];

export const MICROSOFT_CONNECTORS: ConnectorDef[] = [
  {
    slug: "outlook",
    name: "Outlook",
    description: "Microsoft 365 mail and calendar: search, read and send email; see and schedule events.",
    category: "communication",
    provider: "microsoft",
    scopes: ["Mail.ReadWrite", "Mail.Send", "Calendars.ReadWrite"],
    keywords: ["email", "mail", "inbox", "calendar", "microsoft", "office", "365", "exchange"],
    tools: outlookTools,
  },
  {
    slug: "one_drive",
    name: "OneDrive",
    description: "Find, read and save files in OneDrive.",
    category: "files",
    provider: "microsoft",
    scopes: ["Files.ReadWrite"],
    keywords: ["files", "documents", "microsoft", "office", "365"],
    tools: oneDriveTools,
  },
];
