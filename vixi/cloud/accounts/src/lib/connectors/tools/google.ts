import { clip } from "../http";
import type { ConnectorDef, ToolContext, ToolDef } from "../types";
import { arr, base64url, bool, int, isDateOnly, mimeHeader, need, opt, s, stripHtml } from "./util";

// ── Gmail ─────────────────────────────────────────────────────────────────────────────────────────

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";

interface GmailHeader {
  name: string;
  value: string;
}
interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailPart[];
}
interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  payload?: GmailPart;
}

const header = (m: GmailMessage, name: string): string | undefined =>
  m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

function walk(part: GmailPart | undefined, out: GmailPart[] = []): GmailPart[] {
  if (!part) return out;
  out.push(part);
  for (const p of part.parts ?? []) walk(p, out);
  return out;
}

const decode = (data?: string): string => (data ? Buffer.from(data, "base64url").toString("utf8") : "");

function messageBody(m: GmailMessage): string {
  const parts = walk(m.payload);
  const plain = parts.find((p) => p.mimeType === "text/plain" && p.body?.data && !p.filename);
  if (plain) return decode(plain.body?.data);
  const html = parts.find((p) => p.mimeType === "text/html" && p.body?.data && !p.filename);
  return html ? stripHtml(decode(html.body?.data)) : "";
}

function summary(m: GmailMessage) {
  return {
    id: m.id,
    thread_id: m.threadId,
    from: header(m, "From"),
    to: header(m, "To"),
    subject: header(m, "Subject"),
    date: header(m, "Date"),
    snippet: m.snippet,
    labels: m.labelIds ?? [],
    unread: (m.labelIds ?? []).includes("UNREAD"),
  };
}

/** An RFC 2822 message, base64url-encoded, as Gmail's `raw` field takes it. */
export function rfc822(args: Record<string, unknown>): string {
  const lines = [
    `To: ${arr(args.to).join(", ")}`,
    ...(arr(args.cc).length ? [`Cc: ${arr(args.cc).join(", ")}`] : []),
    ...(arr(args.bcc).length ? [`Bcc: ${arr(args.bcc).join(", ")}`] : []),
    `Subject: ${mimeHeader(s(args.subject) ?? "")}`,
    ...(s(args.in_reply_to) ? [`In-Reply-To: ${mimeHeader(need(args.in_reply_to))}`, `References: ${mimeHeader(need(args.in_reply_to))}`] : []),
    "MIME-Version: 1.0",
    `Content-Type: ${bool(args.is_html) ? "text/html" : "text/plain"}; charset=UTF-8`,
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(s(args.body) ?? "", "utf8").toString("base64"),
  ];
  return base64url(lines.join("\r\n"));
}

const recipients = { type: "array", items: { type: "string" }, description: "Email addresses." } as const;
const composeProps = {
  to: recipients,
  subject: { type: "string" },
  body: { type: "string", description: "Message text (HTML when is_html is true)." },
  cc: recipients,
  bcc: recipients,
  is_html: { type: "boolean", default: false },
  thread_id: { type: "string", description: "Reply inside this thread." },
  in_reply_to: { type: "string", description: "Message-ID header of the message being answered." },
} as const;

async function gmailGet(ctx: ToolContext, id: string, format: "metadata" | "full"): Promise<GmailMessage> {
  const meta = format === "metadata" ? "&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date" : "";
  return ctx.json<GmailMessage>(`${GMAIL}/messages/${encodeURIComponent(id)}?format=${format}${meta}`);
}

const gmailTools: ToolDef[] = [
  {
    slug: "GMAIL_SEARCH_EMAILS",
    name: "Search emails",
    description:
      "Search the mailbox with Gmail search syntax (from:, to:, subject:, is:unread, newer_than:7d, label:, has:attachment). Returns sender, subject, date and a snippet; read a message in full with GMAIL_GET_EMAIL.",
    facet: "read",
    keywords: ["inbox", "find", "list", "unread", "messages"],
    input: {
      type: "object",
      properties: {
        query: { type: "string", description: "Gmail search query; empty lists the newest messages." },
        max_results: { type: "integer", default: 10, description: "1 to 25." },
        page_token: { type: "string" },
      },
    },
    async run(ctx, a) {
      const list = await ctx.json<{ messages?: { id: string }[]; nextPageToken?: string; resultSizeEstimate?: number }>(
        `${GMAIL}/messages`,
        { query: { q: s(a.query), maxResults: int(a.max_results, 10, 1, 25), pageToken: s(a.page_token) } },
      );
      const messages = await Promise.all((list.messages ?? []).map((m) => gmailGet(ctx, m.id, "metadata")));
      return { messages: messages.map(summary), next_page_token: list.nextPageToken ?? null };
    },
  },
  {
    slug: "GMAIL_GET_EMAIL",
    name: "Read email",
    description: "Read one email in full: headers, text body and attachment names.",
    facet: "read",
    keywords: ["open", "message", "body"],
    input: { type: "object", properties: { message_id: { type: "string" } }, required: ["message_id"] },
    async run(ctx, a) {
      const m = await gmailGet(ctx, need(a.message_id), "full");
      const attachments = walk(m.payload)
        .filter((p) => p.filename)
        .map((p) => ({ filename: p.filename, mime_type: p.mimeType, size: p.body?.size }));
      return { ...summary(m), cc: header(m, "Cc"), message_id_header: header(m, "Message-ID"), body: clip(messageBody(m), 50_000), attachments };
    },
  },
  {
    slug: "GMAIL_SEND_EMAIL",
    name: "Send email",
    description: "Send an email from the connected account. To reply, pass thread_id and in_reply_to from the original message.",
    facet: "write",
    keywords: ["compose", "reply", "write", "mail"],
    input: { type: "object", properties: composeProps, required: ["to", "subject", "body"] },
    async run(ctx, a) {
      const sent = await ctx.json<{ id: string; threadId: string }>(`${GMAIL}/messages/send`, {
        body: { raw: rfc822(a), ...opt("threadId", s(a.thread_id)) },
      });
      return { id: sent.id, thread_id: sent.threadId, sent: true };
    },
  },
  {
    slug: "GMAIL_CREATE_DRAFT",
    name: "Create draft",
    description: "Save an email as a draft without sending it.",
    facet: "write",
    keywords: ["compose", "draft", "write"],
    input: { type: "object", properties: composeProps, required: ["to", "subject", "body"] },
    async run(ctx, a) {
      const draft = await ctx.json<{ id: string; message?: { id: string } }>(`${GMAIL}/drafts`, {
        body: { message: { raw: rfc822(a), ...opt("threadId", s(a.thread_id)) } },
      });
      return { draft_id: draft.id, message_id: draft.message?.id };
    },
  },
  {
    slug: "GMAIL_LIST_LABELS",
    name: "List labels",
    description: "List the mailbox's labels with their ids (system labels such as INBOX, UNREAD, STARRED, and the user's own).",
    facet: "read",
    keywords: ["folders", "categories"],
    input: { type: "object", properties: {} },
    async run(ctx) {
      const res = await ctx.json<{ labels?: { id: string; name: string; type: string }[] }>(`${GMAIL}/labels`);
      return { labels: (res.labels ?? []).map(({ id, name, type }) => ({ id, name, type })) };
    },
  },
  {
    slug: "GMAIL_MODIFY_LABELS",
    name: "Label, archive or mark read",
    description:
      "Add or remove labels on a message. Archive: remove INBOX. Mark read: remove UNREAD. Star: add STARRED. Use label ids from GMAIL_LIST_LABELS.",
    facet: "write",
    keywords: ["archive", "mark read", "star", "move"],
    input: {
      type: "object",
      properties: {
        message_id: { type: "string" },
        add_label_ids: { type: "array", items: { type: "string" } },
        remove_label_ids: { type: "array", items: { type: "string" } },
      },
      required: ["message_id"],
    },
    async run(ctx, a) {
      const m = await ctx.json<GmailMessage>(`${GMAIL}/messages/${encodeURIComponent(need(a.message_id))}/modify`, {
        body: { addLabelIds: arr(a.add_label_ids), removeLabelIds: arr(a.remove_label_ids) },
      });
      return { id: m.id, labels: m.labelIds ?? [] };
    },
  },
  {
    slug: "GMAIL_TRASH_EMAIL",
    name: "Move email to trash",
    description: "Move a message to the trash (Gmail deletes it for good after 30 days).",
    facet: "destructive",
    keywords: ["delete", "remove"],
    input: { type: "object", properties: { message_id: { type: "string" } }, required: ["message_id"] },
    async run(ctx, a) {
      const m = await ctx.json<GmailMessage>(`${GMAIL}/messages/${encodeURIComponent(need(a.message_id))}/trash`, { method: "POST" });
      return { id: m.id, trashed: true };
    },
  },
];

// ── Google Calendar ───────────────────────────────────────────────────────────────────────────────

const CAL = "https://www.googleapis.com/calendar/v3";

function when(value: unknown, timeZone?: string) {
  const v = s(value);
  if (!v) return undefined;
  return isDateOnly(v) ? { date: v } : { dateTime: v, ...opt("timeZone", timeZone) };
}

interface GEvent {
  id: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  attendees?: { email: string; responseStatus?: string }[];
  htmlLink?: string;
  status?: string;
  hangoutLink?: string;
}

const event = (e: GEvent) => ({
  id: e.id,
  summary: e.summary,
  start: e.start?.dateTime ?? e.start?.date,
  end: e.end?.dateTime ?? e.end?.date,
  all_day: Boolean(e.start?.date),
  location: e.location,
  description: e.description ? clip(e.description, 4000) : undefined,
  attendees: e.attendees?.map((x) => ({ email: x.email, response: x.responseStatus })),
  meet_link: e.hangoutLink,
  link: e.htmlLink,
  status: e.status,
});

const calId = (a: Record<string, unknown>) => encodeURIComponent(s(a.calendar_id) ?? "primary");
const eventProps = {
  calendar_id: { type: "string", default: "primary" },
  summary: { type: "string", description: "Title." },
  start: { type: "string", description: "RFC 3339 date-time (2026-03-01T15:00:00-05:00), or YYYY-MM-DD for an all-day event." },
  end: { type: "string", description: "Same form as start. All-day events end on the day after the last day." },
  timezone: { type: "string", description: "IANA zone for date-times without an offset, e.g. America/Toronto." },
  description: { type: "string" },
  location: { type: "string" },
  attendees: recipients,
} as const;

function eventBody(a: Record<string, unknown>) {
  const tz = s(a.timezone);
  return {
    ...opt("summary", s(a.summary)),
    ...opt("description", s(a.description)),
    ...opt("location", s(a.location)),
    ...opt("start", when(a.start, tz)),
    ...opt("end", when(a.end, tz)),
    ...(a.attendees !== undefined ? { attendees: arr(a.attendees).map((email) => ({ email })) } : {}),
  };
}

const calendarTools: ToolDef[] = [
  {
    slug: "GOOGLECALENDAR_LIST_CALENDARS",
    name: "List calendars",
    description: "List the calendars on the account with their ids.",
    facet: "read",
    input: { type: "object", properties: {} },
    async run(ctx) {
      const res = await ctx.json<{ items?: Record<string, unknown>[] }>(`${CAL}/users/me/calendarList`);
      return {
        calendars: (res.items ?? []).map((c) => ({ id: c.id, name: c.summary, primary: c.primary === true, access: c.accessRole, timezone: c.timeZone })),
      };
    },
  },
  {
    slug: "GOOGLECALENDAR_LIST_EVENTS",
    name: "List events",
    description: "List events in a time range (defaults to upcoming events), optionally matching text. Recurring events are expanded.",
    facet: "read",
    keywords: ["schedule", "agenda", "meetings", "today", "week", "upcoming"],
    input: {
      type: "object",
      properties: {
        calendar_id: { type: "string", default: "primary" },
        time_min: { type: "string", description: "RFC 3339; defaults to now." },
        time_max: { type: "string", description: "RFC 3339." },
        query: { type: "string", description: "Free text to match." },
        max_results: { type: "integer", default: 25, description: "1 to 100." },
      },
    },
    async run(ctx, a) {
      const res = await ctx.json<{ items?: GEvent[]; timeZone?: string }>(`${CAL}/calendars/${calId(a)}/events`, {
        query: {
          timeMin: s(a.time_min) ?? new Date().toISOString(),
          timeMax: s(a.time_max),
          q: s(a.query),
          maxResults: int(a.max_results, 25, 1, 100),
          singleEvents: true,
          orderBy: "startTime",
        },
      });
      return { timezone: res.timeZone, events: (res.items ?? []).map(event) };
    },
  },
  {
    slug: "GOOGLECALENDAR_CREATE_EVENT",
    name: "Create event",
    description: "Create an event. Attendees get an invitation.",
    facet: "write",
    keywords: ["schedule", "meeting", "book", "invite"],
    input: { type: "object", properties: eventProps, required: ["summary", "start", "end"] },
    async run(ctx, a) {
      const e = await ctx.json<GEvent>(`${CAL}/calendars/${calId(a)}/events`, {
        query: { sendUpdates: arr(a.attendees).length ? "all" : undefined },
        body: eventBody(a),
      });
      return event(e);
    },
  },
  {
    slug: "GOOGLECALENDAR_UPDATE_EVENT",
    name: "Update event",
    description: "Change an event's title, time, place, description or attendees. Only the fields given change.",
    facet: "write",
    keywords: ["reschedule", "move", "edit"],
    input: { type: "object", properties: { ...eventProps, event_id: { type: "string" } }, required: ["event_id"] },
    async run(ctx, a) {
      const e = await ctx.json<GEvent>(`${CAL}/calendars/${calId(a)}/events/${encodeURIComponent(need(a.event_id))}`, {
        method: "PATCH",
        query: { sendUpdates: "all" },
        body: eventBody(a),
      });
      return event(e);
    },
  },
  {
    slug: "GOOGLECALENDAR_DELETE_EVENT",
    name: "Delete event",
    description: "Delete an event; attendees are told it was cancelled.",
    facet: "destructive",
    keywords: ["cancel", "remove"],
    input: { type: "object", properties: { calendar_id: { type: "string", default: "primary" }, event_id: { type: "string" } }, required: ["event_id"] },
    async run(ctx, a) {
      await ctx.api(`${CAL}/calendars/${calId(a)}/events/${encodeURIComponent(need(a.event_id))}`, {
        method: "DELETE",
        query: { sendUpdates: "all" },
      });
      return { id: s(a.event_id), deleted: true };
    },
  },
  {
    slug: "GOOGLECALENDAR_FIND_BUSY_TIMES",
    name: "Find busy times",
    description: "When the given calendars are busy in a time range; the gaps are free time.",
    facet: "read",
    keywords: ["free", "availability", "slot"],
    input: {
      type: "object",
      properties: {
        time_min: { type: "string" },
        time_max: { type: "string" },
        calendar_ids: { type: "array", items: { type: "string" }, description: "Defaults to the primary calendar." },
        timezone: { type: "string" },
      },
      required: ["time_min", "time_max"],
    },
    async run(ctx, a) {
      const ids = arr(a.calendar_ids).length ? arr(a.calendar_ids) : ["primary"];
      const res = await ctx.json<{ calendars?: Record<string, { busy?: { start: string; end: string }[] }> }>(`${CAL}/freeBusy`, {
        body: { timeMin: s(a.time_min), timeMax: s(a.time_max), ...opt("timeZone", s(a.timezone)), items: ids.map((id) => ({ id })) },
      });
      return { calendars: Object.fromEntries(Object.entries(res.calendars ?? {}).map(([id, c]) => [id, c.busy ?? []])) };
    },
  },
];

// ── Google Drive ──────────────────────────────────────────────────────────────────────────────────

const DRIVE = "https://www.googleapis.com/drive/v3";
const FILE_FIELDS = "id,name,mimeType,modifiedTime,size,webViewLink,parents";
const quote = (v: string) => `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

const EXPORTS: Record<string, string> = {
  "application/vnd.google-apps.document": "text/plain",
  "application/vnd.google-apps.spreadsheet": "text/csv",
  "application/vnd.google-apps.presentation": "text/plain",
};
const MAX_DOWNLOAD = 2 * 1024 * 1024;
const textual = (mime: string) => /^text\/|json|xml|csv|javascript|yaml|markdown/.test(mime);

const driveTools: ToolDef[] = [
  {
    slug: "GOOGLEDRIVE_SEARCH_FILES",
    name: "Search files",
    description: "Find files by text inside them, by name, or by type. Returns ids, names, types and links.",
    facet: "read",
    keywords: ["documents", "docs", "sheets", "find"],
    input: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to find in the file's content or name." },
        name_contains: { type: "string" },
        mime_type: { type: "string", description: "e.g. application/vnd.google-apps.document, application/pdf." },
        max_results: { type: "integer", default: 20, description: "1 to 100." },
      },
    },
    async run(ctx, a) {
      const q = ["trashed = false"];
      if (s(a.query)) q.push(`fullText contains ${quote(need(a.query))}`);
      if (s(a.name_contains)) q.push(`name contains ${quote(need(a.name_contains))}`);
      if (s(a.mime_type)) q.push(`mimeType = ${quote(need(a.mime_type))}`);
      const res = await ctx.json<{ files?: unknown[] }>(`${DRIVE}/files`, {
        query: { q: q.join(" and "), pageSize: int(a.max_results, 20, 1, 100), fields: `files(${FILE_FIELDS})`, orderBy: s(a.query) ? undefined : "modifiedTime desc" },
      });
      return { files: res.files ?? [] };
    },
  },
  {
    slug: "GOOGLEDRIVE_LIST_FOLDER",
    name: "List folder",
    description: "List what is in a folder (root by default).",
    facet: "read",
    input: { type: "object", properties: { folder_id: { type: "string", default: "root" }, max_results: { type: "integer", default: 50 } } },
    async run(ctx, a) {
      const res = await ctx.json<{ files?: unknown[] }>(`${DRIVE}/files`, {
        query: {
          q: `${quote(s(a.folder_id) ?? "root")} in parents and trashed = false`,
          pageSize: int(a.max_results, 50, 1, 200),
          fields: `files(${FILE_FIELDS})`,
          orderBy: "folder,name",
        },
      });
      return { files: res.files ?? [] };
    },
  },
  {
    slug: "GOOGLEDRIVE_GET_FILE_CONTENT",
    name: "Read file",
    description: "Read a file's text: Google Docs and Slides as plain text, Sheets as CSV, and text files as they are. Other files return their details only.",
    facet: "read",
    keywords: ["open", "read", "document", "spreadsheet"],
    input: { type: "object", properties: { file_id: { type: "string" } }, required: ["file_id"] },
    async run(ctx, a) {
      const id = encodeURIComponent(need(a.file_id));
      const meta = await ctx.json<{ id: string; name: string; mimeType: string; size?: string; webViewLink?: string }>(`${DRIVE}/files/${id}`, {
        query: { fields: FILE_FIELDS },
      });
      const exportAs = EXPORTS[meta.mimeType];
      if (exportAs) {
        const res = await ctx.api(`${DRIVE}/files/${id}/export`, { query: { mimeType: exportAs } });
        return { ...meta, content: clip(await res.text()) };
      }
      if (textual(meta.mimeType) && Number(meta.size ?? 0) <= MAX_DOWNLOAD) {
        const res = await ctx.api(`${DRIVE}/files/${id}`, { query: { alt: "media" } });
        return { ...meta, content: clip(await res.text()) };
      }
      return { ...meta, content: null, note: "This file is not text; open it with the link." };
    },
  },
  {
    slug: "GOOGLEDRIVE_CREATE_FILE",
    name: "Create file",
    description: "Create a text file in Drive, or a Google Doc from the text when as_google_doc is true.",
    facet: "write",
    keywords: ["new", "write", "save", "upload", "document"],
    input: {
      type: "object",
      properties: {
        name: { type: "string" },
        content: { type: "string" },
        mime_type: { type: "string", default: "text/plain" },
        folder_id: { type: "string" },
        as_google_doc: { type: "boolean", default: false },
      },
      required: ["name", "content"],
    },
    async run(ctx, a) {
      const boundary = `vixi${Math.random().toString(36).slice(2)}`;
      const metadata = {
        name: s(a.name),
        ...(bool(a.as_google_doc) ? { mimeType: "application/vnd.google-apps.document" } : { mimeType: s(a.mime_type) ?? "text/plain" }),
        ...(s(a.folder_id) ? { parents: [s(a.folder_id)] } : {}),
      };
      const body = [
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        JSON.stringify(metadata),
        `--${boundary}`,
        `Content-Type: ${s(a.mime_type) ?? "text/plain"}; charset=UTF-8`,
        "",
        s(a.content) ?? "",
        `--${boundary}--`,
        "",
      ].join("\r\n");
      return ctx.json("https://www.googleapis.com/upload/drive/v3/files", {
        query: { uploadType: "multipart", fields: FILE_FIELDS },
        headers: { "content-type": `multipart/related; boundary=${boundary}` },
        body,
      });
    },
  },
];

export const GOOGLE_CONNECTORS: ConnectorDef[] = [
  {
    slug: "gmail",
    name: "Gmail",
    description: "Search, read, send and organise email.",
    category: "communication",
    provider: "google",
    scopes: ["https://www.googleapis.com/auth/gmail.modify"],
    keywords: ["email", "mail", "inbox", "google"],
    tools: gmailTools,
  },
  {
    slug: "googlecalendar",
    name: "Google Calendar",
    description: "See, create and change calendar events.",
    category: "productivity",
    provider: "google",
    // Full calendar access: the planner also creates and shares calendars (vixi/CONTRACT.md "Connector tokens").
    scopes: ["https://www.googleapis.com/auth/calendar"],
    keywords: ["calendar", "events", "meetings", "schedule", "google"],
    tools: calendarTools,
  },
  {
    slug: "googledrive",
    name: "Google Drive",
    description: "Find and read files in Drive, and create new ones.",
    category: "files",
    provider: "google",
    scopes: ["https://www.googleapis.com/auth/drive.readonly", "https://www.googleapis.com/auth/drive.file"],
    keywords: ["drive", "files", "docs", "sheets", "slides", "google"],
    tools: driveTools,
  },
];
