// Tool activity model shared by web, mobile and desktop: what a tool call is, how to say what it does, and how to
// fold results from the transcript back onto the calls. Pure (no DOM / React Native imports); unit tested.
import type { SessionMessage } from "./index";
import { hermesFileId, parseAttachments } from "./files";
import { isOutOfBand, stripProtocolMarkers } from "./markers";

export type ToolStatus = "running" | "done" | "failed";

/** One tool call in an assistant turn. Live calls come from tool.* events; results arrive with the transcript. */
export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown> | null;
  /** Hermes' one-line preview ("uname -a && pwd", "Reading tool details · 2 tools"). */
  preview: string | null;
  status: ToolStatus;
  startedAt: number | null;
  endedAt: number | null;
  /** Length of the turn's text when the call started, so text and tool groups render in the order they happened. */
  textOffset: number;
  result?: ToolResult;
  error?: string;
  /** Provider call id (from the transcript), used to match results. */
  callId?: string;
  /** Ended because the user stopped the run (shown as Stopped, not Failed). `status` stays "failed". */
  stopped?: boolean;
  /** A cloud-browser step that reported a failure (a timeout, a redirect, a slow load) but the agent went on and a later step worked: shown as done. */
  recovered?: boolean;
  /** Live progress of the running call (`tool.progress`: an MCP server or a long Vixi tool reporting). */
  progress?: ToolProgress;
}

/** `percent` 0-100 when the tool knows its total (a bar), else null (busy, with the message only). */
export interface ToolProgress { percent: number | null; message: string | null }

/**
 * A `tool.progress` event's progress for a running call, or null when the event is something else: the reasoning
 * bridge's thinking deltas share the event name but carry `delta` and no `tool_call_id` (gateway patch p01).
 */
export function toolProgressOf(raw: unknown): { callId: string; progress: ToolProgress } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const callId = typeof r.tool_call_id === "string" ? r.tool_call_id : "";
  if (!callId || typeof r.delta === "string") return null;
  const pct = typeof r.percent === "number" && Number.isFinite(r.percent) ? Math.round(Math.min(100, Math.max(0, r.percent))) : null;
  const message = typeof r.message === "string" && r.message.trim() ? r.message.trim() : null;
  if (pct === null && !message) return null;
  return { callId, progress: { percent: pct, message } };
}

/** Puts a `tool.progress` onto its running row (matched by provider call id); `null` when no running row matches. */
export function applyToolProgress(calls: ToolCall[], raw: unknown): ToolCall[] | null {
  const p = toolProgressOf(raw);
  if (!p || !calls.some((c) => c.callId === p.callId && c.status === "running")) return null;
  return calls.map((c) => (c.callId === p.callId && c.status === "running"
    ? { ...c, progress: { percent: p.progress.percent ?? c.progress?.percent ?? null, message: p.progress.message ?? c.progress?.message ?? null } }
    : c));
}

export interface ToolResult {
  /** Plain text (stdout, page text, or the raw result when it isn't JSON). */
  text?: string;
  /** Parsed JSON result. */
  json?: unknown;
  /** Images in the result (data: or https: URLs): screenshots, renders. */
  images?: string[];
  /** A screenshot saved on the instance (Hermes' cloud browser: `screenshot_path`), shown via files/resolve. */
  screenshotPath?: string;
  /** A screenshot stored as a file (computer_use: `screenshot_file`), shown via the files API. The bare `f_…` id. */
  screenshotFile?: string;
  ok?: boolean;
  /**
   * The history read sent only a preview of this output (instance sidecar tool_preview.py: about 2 KB): the whole one is
   * `client.toolOutput(sessionId, messageId)`. `bytes` = the whole output's size. Absent on live results and small outputs.
   */
  partial?: ToolOutputRef;
}
/** Where a previewed tool output's whole text lives: the stored tool row (its own `session_id`, its message `id`). */
export interface ToolOutputRef { sessionId: string; messageId: string; bytes: number }

/** The `partial` ref of a stored tool row the instance cut to a preview (`vixi_output.truncated`), else null. */
export function partialOf(m: SessionMessage): ToolOutputRef | null {
  const o = m.vixi_output as { truncated?: unknown; bytes?: unknown } | undefined;
  if (!o || o.truncated !== true || m.id == null || typeof m.session_id !== "string" || !m.session_id) return null;
  return { sessionId: m.session_id, messageId: String(m.id), bytes: typeof o.bytes === "number" ? o.bytes : 0 };
}

export type ToolCategory =
  | "browser" | "terminal" | "code" | "file" | "search" | "web" | "memory" | "message" | "email" | "calendar"
  | "payment" | "files" | "media" | "device" | "plan" | "agent" | "credential" | "schedule" | "home" | "music"
  | "github" | "meta" | "todo" | "automation" | "other";

/** Icon keys every client maps to its own glyphs. */
export type ToolIcon =
  | "globe" | "cursor" | "keyboard" | "scroll" | "camera" | "terminal" | "code" | "file" | "file-edit" | "search"
  | "brain" | "send" | "mail" | "calendar" | "card" | "image" | "laptop" | "list" | "sparkle" | "key" | "clock"
  | "home" | "music" | "github" | "tabs" | "download" | "wrench" | "chat" | "eye" | "undo" | "link";

export interface ToolInfo {
  category: ToolCategory;
  icon: ToolIcon;
  /** Present tense while running ("Opening booking.com"). */
  running: string;
  /** Past tense when done ("Opened booking.com"). */
  done: string;
  /** When the call came back refused or failed: an attempt, not an accomplishment ("Couldn’t open an app on your computer"). Absent: `done`. */
  failed?: string;
  /** Short subject shown beside the label (host, file, command, query). */
  target?: string;
  /** Stored file this step works on (`hermes-file:<id>`): clients show its name from file metadata. */
  fileId?: string;
  /** Plumbing the user doesn't need to see as its own row (tool discovery, a card's own call). */
  quiet?: boolean;
  /** A pure setup lookup (tool and skill discovery, a memory read): never a row of its own, but the thread counts it in one
   *  quiet "N setup steps" line that opens to them. Every `setup` info is also `quiet`. */
  setup?: boolean;
}

export const BROWSER_TOOL_RE = /^(user_)?browser_|^browser\./;
export const isBrowserTool = (name: string) => BROWSER_TOOL_RE.test(name);
/** Hermes reports its own reasoning as pseudo-tools like `_thinking`; those are not user-visible steps. */
export const isInternalTool = (name: string) => name.startsWith("_");

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : undefined);
const clip = (s: string | undefined, n = 48) => (s && s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

export function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try { return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, ""); } catch { return clip(url, 40); }
}
const base = (p: string | undefined) => (p ? p.split(/[\\/]/).filter(Boolean).pop() ?? p : undefined);
/**
 * The file a tool works on: a stored file (`hermes-file:<id>`, maybe behind `MEDIA:`) is its id, never shown as text;
 * a path is its base name.
 */
const STORED_REF = /^(MEDIA:\s*)?hermes-file:/;
function fileRef(p: string | undefined): { id?: string; name?: string } {
  const s = p?.replace(/^MEDIA:\s*/, "");
  if (!s) return {};
  const id = hermesFileId(s);
  return id ? { id } : STORED_REF.test(s) ? {} : { name: base(s) };
}
/** Label + target + fileId for a file step; `fallback` when there is no name to show. */
function vf(running: string, done: string, p: string | undefined, fallback?: string): Pick<ToolInfo, "running" | "done" | "target" | "fileId"> {
  const f = fileRef(p);
  return { ...v(running, done, f.name ?? fallback), ...(f.id ? { fileId: f.id } : {}) };
}
const quoted = (s: string | undefined, n = 40) => (s ? `“${clip(s, n)}”` : undefined);

function v(running: string, done: string, target?: string): Pick<ToolInfo, "running" | "done" | "target"> {
  return { running, done, target };
}

/** What a tool call does, in plain words, from its name and arguments. */
/** Source code rather than words: an identifier followed straight by "(" ("new_tab(", "print(page_info())"). */
export function looksLikeCode(s: string): boolean {
  return /\b[a-z_][a-z0-9_]*\(/i.test(s);
}

/** The host a simple `curl`/`wget` command reads (no output file, upload or custom method), else undefined. */
export function fetchedHost(cmd: string): string | undefined {
  const first = cmd.trim().split(/\s*(?:&&|;|\|)\s*/)[0] ?? "";
  if (!/^(curl|wget)\s/.test(first) || /\s(-[a-zA-Z]*[oOdTFX]\b|--(output|data\S*|upload-file|form|request)\b)/.test(first)) return undefined;
  const url = /https?:\/\/[^\s'"]+/.exec(first)?.[0];
  return hostOf(url);
}

export function describeTool(name: string, args?: Record<string, unknown> | null, rawPreview?: string | null): ToolInfo {
  const a = args ?? {};
  // Placeholder previews ("terminal(…)") say nothing the label doesn't.
  const preview = rawPreview && /^[\w.]+\((…|\.\.\.)?\)$/.test(rawPreview.trim()) ? null : rawPreview;
  const n = name.replace(/^mcp_[a-z0-9]+_/, "");
  const b = browserAction(n, a);
  // Scripts start with a comment saying what they do ("# Opening example.com"): the label when there's no preview
  // (stored history keeps the code, not the preview).
  // A preview that is the code itself ("ensure_real_tab() new_tab(...)") is not a label: use the comment, else the action.
  const said = b?.script ? (preview && !looksLikeCode(preview) ? preview : /^\s*#\s*(.+)$/m.exec(String(a.code ?? ""))?.[1]) : undefined;
  if (b?.script && said) {
    const d = describeBrowser(b);
    const label = said.trim().replace(/[.…]+$/, "");
    return { ...d, running: label, done: pastTense(label), target: undefined };
  }
  if (b) return describeBrowser(b);
  const cmd = str(a.command) ?? str(a.cmd) ?? (n === "node_run" || n === "terminal" ? str(preview) : undefined);
  const path = str(a.path) ?? str(a.file_path) ?? str(a.file);
  const url = str(a.url);
  const query = str(a.query) ?? str(a.q) ?? str(a.search);
  const to = str(a.to) ?? str(a.chat) ?? str(a.contact) ?? str(a.recipient) ?? str(a.channel);
  switch (n) {
    case "terminal": case "node_run": case "process": {
      // A plain page fetch (curl/wget with a URL, nothing saved) reads as reading that page, not as a shell command.
      const fetched = cmd ? fetchedHost(cmd) : undefined;
      if (fetched) return { category: "terminal", icon: "globe", ...v("Reading", "Read", fetched) };
      return { category: "terminal", icon: "terminal", ...v("Running a command", "Ran a command", clip(cmd ?? str(preview), 60)), ...(str(a.node) ? {} : {}) };
    }
    case "execute_code": case "code_execution":
      return { category: "code", icon: "code", ...v("Running code", "Ran code", clip(str(a.language) ?? undefined)) };
    case "read_file": case "file_read": case "node_read_file":
      return { category: "file", icon: "file", ...vf("Reading", "Read", path, "a file") };
    case "node_put_file":
      return { category: "file", icon: "laptop", ...vf("Sending to your computer", "Sent to your computer", path, "a file") };
    case "write_file": case "node_write_file":
      return { category: "file", icon: "file-edit", ...vf("Writing", "Wrote", path, "a file") };
    case "patch": case "edit_file":
      return { category: "file", icon: "file-edit", ...vf("Editing", "Edited", path, "a file") };
    case "search_files": case "node_list_files": case "list_files":
      return { category: "file", icon: "search", ...(str(a.pattern) || !STORED_REF.test(path ?? "")
        ? v("Looking through files", "Looked through files", clip(str(a.pattern) ?? path))
        : vf("Looking through files", "Looked through files", path)) };
    case "web_search":
      return { category: "search", icon: "search", ...v("Searching the web", "Searched the web", quoted(query)) };
    case "web_extract": case "web_fetch":
      return { category: "web", icon: "globe", ...v("Reading", "Read", hostOf(url ?? (Array.isArray(a.urls) ? str(a.urls[0]) : undefined)) ?? "a page") };
    case "memory":
      return { category: "memory", icon: "brain", ...(str(a.action) === "add" || str(a.action) === "replace" ? v("Saving to memory", "Saved to memory") : v("Checking memory", "Checked memory")) };
    case "session_search":
      return { category: "memory", icon: "brain", ...v("Searching past chats", "Searched past chats", quoted(query)) };
    // Calendar, Todos and Automations (docs/TIME.md §5.4): the chat shows a card for each (chat/time).
    case "calendar_list_calendars": return { category: "calendar", icon: "calendar", ...v("Checking your calendars", "Checked your calendars") };
    case "calendar_events": return { category: "calendar", icon: "calendar", ...v("Checking your calendar", "Checked your calendar", quoted(str(a.query))) };
    case "calendar_find_time": return { category: "calendar", icon: "calendar", ...v("Finding a time", "Found times", clip(str(a.title))) };
    case "calendar_create_event": return { category: "calendar", icon: "calendar", ...v("Adding an event", "Added an event", clip(str(a.title))) };
    case "calendar_update_event": return { category: "calendar", icon: "calendar", ...v("Updating an event", "Updated an event", clip(str(a.title) ?? str((a.patch as Record<string, unknown> | undefined)?.title))) };
    case "calendar_delete_event": return { category: "calendar", icon: "calendar", ...v("Deleting an event", "Deleted an event", clip(str(a.title))) };
    case "calendar_respond": return { category: "calendar", icon: "calendar", ...v("Replying to an invite", "Replied to an invite", clip(str(a.title))) };
    case "todo_add": return { category: "todo", icon: "list", ...v("Adding a todo", "Added a todo", clip(str(a.title))) };
    case "todo_update": return { category: "todo", icon: "list", ...v("Updating a todo", "Updated a todo", clip(str(a.title))) };
    case "todo_complete": return { category: "todo", icon: "list", ...v("Checking off a todo", "Checked off a todo", clip(str(a.title))) };
    case "todo_delete": return { category: "todo", icon: "list", ...v("Deleting a todo", "Deleted a todo", clip(str(a.title))) };
    case "todo_suggest": return { category: "todo", icon: "list", ...v("Suggesting todo changes", "Suggested todo changes") };
    case "todo_plan_day": return { category: "todo", icon: "calendar", ...v("Planning your day", "Planned your day") };
    case "automation_create": return { category: "automation", icon: "clock", ...v("Setting up an automation", "Set up an automation", clip(str(a.name))) };
    case "automation_list": return { category: "automation", icon: "clock", ...v("Checking your automations", "Checked your automations") };
    case "automation_update": return { category: "automation", icon: "clock", ...v("Updating an automation", "Updated an automation", clip(str(a.name))) };
    case "automation_pause": return { category: "automation", icon: "clock", ...v("Pausing an automation", "Paused an automation", clip(str(a.name))) };
    case "automation_resume": return { category: "automation", icon: "clock", ...v("Resuming an automation", "Resumed an automation", clip(str(a.name))) };
    case "automation_delete": return { category: "automation", icon: "clock", ...v("Deleting an automation", "Deleted an automation", clip(str(a.name))) };
    case "automation_run_now": return { category: "automation", icon: "sparkle", ...v("Running an automation", "Ran an automation", clip(str(a.name))) };
    case "automation_cancel": return { category: "automation", icon: "clock", ...v("Stopping an automation run", "Stopped an automation run", clip(str(a.name))) };
    case "automation_test": return { category: "automation", icon: "clock", ...v("Testing a trigger", "Tested a trigger") };
    case "todo_view": return { category: "todo", icon: "list", ...v("Checking your todos", "Checked your todos") };
    // Personal agents (docs/AGENTS.md §5): one tool, the wording follows its action.
    case "agent_manage": {
      const who = clip(str(a.agent) ?? str(a.name));
      switch (str(a.action)) {
        case "create": return { category: "agent", icon: "sparkle", ...v("Creating an agent", "Created an agent", clip(str(a.name))) };
        case "update": return { category: "agent", icon: "sparkle", ...v("Updating an agent", "Updated an agent", who) };
        case "pause": return { category: "agent", icon: "sparkle", ...v("Pausing an agent", "Paused an agent", who) };
        case "resume": return { category: "agent", icon: "sparkle", ...v("Resuming an agent", "Resumed an agent", who) };
        case "delete": return { category: "agent", icon: "sparkle", ...v("Deleting an agent", "Deleted an agent", who) };
        case "run": return { category: "agent", icon: "sparkle", ...v("Waking an agent", "Woke an agent", who) };
        case "remember": return { category: "memory", icon: "brain", ...v("Saving to memory", "Saved to memory") };
        default: return { category: "agent", icon: "sparkle", ...v("Checking your agents", "Checked your agents", who) };
      }
    }
    // Workspaces (docs/handoffs/workspaces-contract.md B): groups of chats about one ongoing task.
    case "workspace_view": return { category: "memory", icon: "list", ...v("Checking the workspace", "Checked the workspace") };
    case "workspace_update": return { category: "memory", icon: "brain", ...v("Updating the workspace notes", "Updated the workspace notes") };
    case "workspace_create": return { category: "memory", icon: "list", ...v("Creating a workspace", "Created a workspace", clip(str(a.name))) };
    case "workspace_assign": return { category: "memory", icon: "list", ...(a.workspace_id == null ? v("Removing this chat from its workspace", "Removed this chat from its workspace") : v("Adding this chat to a workspace", "Added this chat to a workspace")) };
    case "todo": case "todo_list":   // upstream's plan tool: the plan card shows it
      return { category: "plan", icon: "list", ...v("Planning", "Made a plan"), quiet: true };
    case "ui_show": case "ui_update":
      // Live cards: clients draw the card itself in place of the ui_show call; neither is a tool row.
      return { category: "plan", icon: "sparkle", ...v("Showing a card", "Showed a card", clip(str(a.spec && typeof a.spec === "object" ? (a.spec as Record<string, unknown>).title : undefined))), quiet: true };
    // Weather and maps (python hermes_plugin/weather.py, maps.py; cards: ui components/integrations).
    case "weather":
      return { category: "web", icon: "globe", ...v("Checking the weather", "Checked the weather", clip(str(a.location) ?? undefined)) };
    case "maps": {
      const act = str(a.action);
      if (act === "route" || act === "directions") return { category: "web", icon: "globe", ...v("Getting directions", "Got directions", clip(str(a.destination) ?? undefined)) };
      if (act === "nearby") return { category: "web", icon: "globe", ...v("Finding places nearby", "Found places nearby", clip(str(a.kind) ?? undefined)) };
      if (act === "distances") return { category: "web", icon: "globe", ...v("Measuring distances", "Measured distances") };
      return { category: "web", icon: "globe", ...v("Finding on the map", "Found on the map", clip(str(a.query) ?? undefined)) };
    }
    case "clarify":
      return { category: "plan", icon: "chat", ...v("Asking you", "Asked you") };
    case "mixture_of_agents":
      return { category: "agent", icon: "sparkle", ...v("Working on a subtask", "Finished a subtask", clip(str(a.goal) ?? str(a.task))) };
    // An external coding agent (Claude Code, Codex, Cursor) working on the person's computer: named in plain words, never the tool's name.
    case "code_delegate": {
      const ag = (str(a.agent) ?? "").toLowerCase();
      const why = clip(str(a.why) ?? str(a.task));
      return { category: "agent", icon: "sparkle", ...(ag.includes("codex") ? v("Asking Codex", "Asked Codex", why) : ag.includes("claude") || !ag ? v("Asking Claude Code", "Asked Claude Code", why) : v("Asking a coding agent", "Asked a coding agent", why)) };
    }
    // A swarm run: the Run card shows it where there is one (ui swarm/run-card.tsx); this is the row/status-line wording.
    case "delegate_task": case "run_start":
      return { category: "agent", icon: "sparkle", ...v("Working with helpers", "Worked with helpers", clip(str(a.run_title) ?? str(a.goal) ?? str(a.task))) };
    // Swarm coordination (docs/SWARM.md §3): what a helper's live step says on the Run card.
    case "board_read":
      return { category: "agent", icon: "list", ...v("Checking the board", "Checked the board") };
    case "board_post":
      return { category: "agent", icon: "list", ...v("Updating the board", "Updated the board") };
    case "claim":
      return { category: "agent", icon: "list", ...v("Taking a task", "Took a task", clip(str(a.id))) };
    case "handoff":
      return { category: "agent", icon: "send", ...v("Handing off a task", "Handed off a task", clip(str(a.id))) };
    case "send_to":
      return { category: "agent", icon: "send", ...v("Messaging a helper", "Messaged a helper") };
    case "wait_for_message":
      return { category: "agent", icon: "clock", ...v("Waiting for a message", "Got a message") };
    case "ask_user":
      return { category: "agent", icon: "chat", ...v("Asking you", "Asked you") };
    case "sessions_list":
      return { category: "agent", icon: "chat", ...v("Checking your chats", "Checked your chats") };
    case "session_send":
      return { category: "agent", icon: "send", ...v("Writing in another chat", "Wrote in another chat") };
    case "session_watch":
      return { category: "agent", icon: "clock", ...v("Watching another chat", "Watched another chat") };
    case "run_save_workflow":
      return { category: "agent", icon: "list", ...v("Saving as a workflow", "Saved as a workflow", clip(str(a.name))) };
    case "vision_analyze": case "file_inspect": {
      // A stored file may be a PDF or a document, not only a picture: "a file" until the client has its name.
      // `image_url` can also be a path: upstream hands the model "[Image attached at: /opt/data/…]" as the image's handle.
      const img = str(a.image_url);
      const ref = path ?? (img && !/^(https?|data|blob):/i.test(img) ? img : undefined);
      if (ref) return { category: "files", icon: "eye", ...vf("Looking at", "Looked at", ref, STORED_REF.test(ref) ? "a file" : "an image") };
      // A data: or blob: URL has no name worth showing: only a web address names its host.
      return { category: "files", icon: "eye", ...v("Looking at", "Looked at", (img && /^https?:/i.test(img) ? hostOf(img) : undefined) ?? "an image") };
    }
    case "image_generate":
      return { category: "media", icon: "image", ...v("Creating an image", "Created an image") };
    case "text_to_speech":
      return { category: "media", icon: "music", ...v("Recording audio", "Recorded audio") };
    case "file_convert":
      return { category: "files", icon: "file", ...vf("Converting", "Converted", path) };
    case "office_edit":
      return { category: "files", icon: "file-edit", ...vf("Editing", "Edited", path) };
    case "document_create": case "spreadsheet_create":
      return { category: "files", icon: "file-edit", ...v("Creating a document", "Created a document", str(a.title) ?? str(a.format)) };
    case "share_file":
      return a.public === true
        ? { category: "files", icon: "link", ...vf("Making a public link", "Made a public link", path) }
        : { category: "files", icon: "download", ...vf("Sharing a file", "Shared a file", path) };
    case "file_links":
      return a.action === "stop"
        ? { category: "files", icon: "link", ...v("Stopping a public link", "Stopped a public link") }
        : { category: "files", icon: "link", ...v("Checking public links", "Checked public links") };
    case "archive":
      return { category: "files", icon: "file", ...vf("Working on an archive", "Archive ready", path) };
    case "request_payment":
      // Accurate in every mode: in an Auto chat Vixi may approve it within the user's limits, without asking.
      return { category: "payment", icon: "card", ...v("Requesting a payment", "Requested a payment", str(a.merchant) ?? str(a.merchant_name)) };
    case "complete_payment":
      return { category: "payment", icon: "card", ...v("Recording the order", "Recorded the order") };
    case "capture_payment":
      return { category: "payment", icon: "card", ...v("Paying", "Paid", str(a.merchant)) };
    case "payment_status":
      return { category: "payment", icon: "card", ...v("Checking a payment", "Checked a payment") };
    case "cancel_payment":
      return { category: "payment", icon: "card", ...v("Cancelling a payment", "Cancelled a payment") };
    case "refund_payment":
      return { category: "payment", icon: "undo", ...v("Refunding", "Refunded") };
    case "request_credential": case "password":
      return { category: "credential", icon: "key", ...v("Asking for a login", "Asked for a login", hostOf(str(a.site) ?? url) ?? str(a.service)) };
    case "send_message": case "whatsapp_send": case "telegram_send": case "slack_send":
      return { category: "message", icon: "send", ...v("Sending a message", "Sent a message", to ? `to ${clip(to, 32)}` : platformOf(n)) };
    case "whatsapp_read": case "telegram_read": case "whatsapp_chats": case "telegram_chats": case "whatsapp_find_contact": case "telegram_find_contact":
      return { category: "message", icon: "chat", ...v(`Reading ${platformOf(n)}`, `Read ${platformOf(n)}`, to) };
    case "computer_use": {
      const act = (str(a.action) ?? "").toLowerCase();
      const inner = (a.args && typeof a.args === "object" ? a.args : {}) as Record<string, unknown>;
      const app = clip(str(inner.app) ?? str(inner.bundle_id) ?? str(inner.name), 32);
      const look = /^(list_apps|list_windows|get_window_state|get_accessibility_tree|zoom|verify_state|check_permissions|get_session|get_screen_size|screenshot)/.test(act);
      // A refused or failed call (ok: false, e.g. no_computer_use) did not do it: `failed` says it was tried (QA #65).
      if (look) return { category: "device", icon: "laptop", ...v("Looking at your computer", "Looked at your computer", app), failed: "Couldn’t look at your computer" };
      if (/^(launch|open)/.test(act)) return { category: "device", icon: "laptop", ...v("Opening an app on your computer", "Opened an app on your computer", app), failed: "Couldn’t open an app on your computer" };
      if (/^(type|press|hotkey|key)/.test(act)) return { category: "device", icon: "laptop", ...v("Typing on your computer", "Typed on your computer", app), failed: "Couldn’t type on your computer" };
      if (/click|drag|scroll|move/.test(act)) return { category: "device", icon: "laptop", ...v("Clicking on your computer", "Clicked on your computer", app), failed: "Couldn’t click on your computer" };
      return { category: "device", icon: "laptop", ...v("Using your computer", "Used your computer", app), failed: "Couldn’t use your computer" };
    }
    case "nodes_list":
      return { category: "device", icon: "laptop", ...v("Checking your computers", "Checked your computers") };
    case "cronjob": case "schedule":
      return { category: "schedule", icon: "clock", ...v("Scheduling", "Scheduled", clip(str(a.name) ?? str(a.schedule))) };
    case "cronjob_manage": {
      const act = (str(a.action) ?? "create").toLowerCase();
      const what = clip(str(a.name) ?? str(a.schedule));
      if (act === "list") return { category: "schedule", icon: "clock", ...v("Checking your reminders", "Checked your reminders") };
      if (/^(remove|delete|cancel)/.test(act)) return { category: "schedule", icon: "clock", ...v("Removing a reminder", "Removed a reminder", what) };
      if (/^(pause|resume|update|edit)/.test(act)) return { category: "schedule", icon: "clock", ...v("Updating a reminder", "Updated a reminder", what) };
      return { category: "schedule", icon: "clock", ...v("Setting a reminder", "Set a reminder", what) };
    }
    case "connected_api":
      return describeConnected(a);
    case "connectors": {
      // connect: the Connect card is what the user sees, so the row stays quiet.
      const act = str(a.action) ?? "list";
      if (act === "connect") return { category: "meta", icon: "key", ...v("Showing a Connect button", "Asked you to connect", clip(str(a.id))), quiet: true };
      if (act === "request") return { category: "meta", icon: "key", ...v("Requesting a connector", "Requested a connector", clip(str(a.id))) };
      return { category: "meta", icon: "key", ...v("Checking your connections", "Checked your connections") };
    }
    // Tool loading and skill lookups are plumbing; a tool_call wrapper is unwrapped by expandCall, and one that can't be
    // (no parseable inner call) stays quiet rather than showing "Tool call".
    case "tool_describe": case "tool_search": case "tool_call":
      return { category: "meta", icon: "wrench", ...v("Getting tools ready", "Got tools ready"), quiet: true, setup: true };
    case "skills_list": case "skill_view": case "skill_find":
      return { category: "meta", icon: "wrench", ...v("Looking up a skill", "Looked up a skill", clip(str(a.name) ?? str(a.path)?.split("/").pop())), quiet: true, setup: true };
    // Reading the memory tree is a lookup before the answer, not something the person asked for.
    case "memory_tree":
      return { category: "memory", icon: "brain", ...v("Checking memory", "Checked memory", quoted(query)), quiet: true, setup: true };
    case "media_search":
      return { category: "search", icon: "search", ...v("Searching for media", "Searched for media", quoted(query)) };
    case "media_get":
      return { category: "files", icon: "download", ...v("Getting media", "Got media", clip(str(a.title) ?? str(a.name))) };
    case "media_status": case "media_list":
      return { category: "files", icon: "download", ...v("Checking a download", "Checked a download") };
    case "media_cancel":
      return { category: "files", icon: "download", ...v("Canceling a download", "Canceled a download") };
  }
  if (/^ha_/.test(n)) return { category: "home", icon: "home", ...v("Controlling your home", "Controlled your home", str(a.entity_id)) };
  if (/^spotify/.test(n)) return { category: "music", icon: "music", ...v("Using Spotify", "Used Spotify") };
  if (/^(github|gh)_/.test(n)) return { category: "github", icon: "github", ...v("Using GitHub", "Used GitHub", str(a.repo)) };
  if (/gmail|email|mail/.test(n)) return { category: "email", icon: "mail", ...v("Working in your email", "Worked in your email", to) };
  if (/calendar/.test(n)) return { category: "calendar", icon: "calendar", ...v("Checking your calendar", "Checked your calendar") };
  const label = n.replace(/[_.]/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return { category: "other", icon: "wrench", running: label, done: label, target: clip(str(preview) ?? undefined) };
}

function platformOf(n: string) {
  return n.startsWith("whatsapp") ? "WhatsApp" : n.startsWith("telegram") ? "Telegram" : n.startsWith("slack") ? "Slack" : "a chat";
}

const SERVICE_NAMES: Record<string, string> = {
  google: "Google", gmail: "Gmail", calendar: "Calendar", drive: "Drive", slack: "Slack", github: "GitHub", spotify: "Spotify",
  notion: "Notion", linear: "Linear", microsoft: "Microsoft", duffel: "Duffel",
};
function describeConnected(a: Record<string, unknown>): ToolInfo {
  const service = (str(a.service) ?? str(a.provider) ?? str(a.connection) ?? "").toLowerCase();
  const name = SERVICE_NAMES[service] ?? (service ? service[0]!.toUpperCase() + service.slice(1) : "a connected app");
  const method = (str(a.method) ?? "GET").toUpperCase();
  const path = str(a.path) ?? str(a.url) ?? "";
  if (/gmail|mail/.test(service + path)) return { category: "email", icon: "mail", ...(method === "GET" ? v("Reading your email", "Read your email") : v("Working in your email", "Updated your email")) };
  if (/calendar/.test(service + path)) return { category: "calendar", icon: "calendar", ...(method === "GET" ? v("Checking your calendar", "Checked your calendar") : v("Updating your calendar", "Updated your calendar")) };
  if (service === "github") return { category: "github", icon: "github", ...v("Using GitHub", "Used GitHub", clip(path, 40)) };
  if (service === "spotify") return { category: "music", icon: "music", ...v("Using Spotify", "Used Spotify") };
  return { category: "other", icon: "globe", ...v(`Using ${name}`, `Used ${name}`) };
}

/* ---------------- browser ---------------- */

export type BrowserActionKind =
  | "open" | "navigate" | "back" | "forward" | "reload" | "click" | "type" | "press" | "select" | "scroll" | "snapshot"
  | "read" | "screenshot" | "wait" | "tabs" | "activate" | "close" | "evaluate" | "vision" | "images" | "console" | "other";

export interface BrowserAction {
  kind: BrowserActionKind;
  /** "user": the user's own signed-in Chrome/Safari (user_browser_*); "cloud": Vixi's own browser (browser_*). */
  where: "user" | "cloud";
  /** Named browser (node name, "chrome", "safari") for the user's own browsers. */
  browser?: string;
  url?: string;
  tab?: string;
  ref?: string;
  selector?: string;
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  direction?: string;
  value?: string;
  submit?: boolean;
  /** A browser_exec script (its preview is the best label). */
  script?: boolean;
}

const BROWSER_KINDS: Record<string, BrowserActionKind> = {
  open: "open", navigate: "navigate", back: "back", forward: "forward", reload: "reload", click: "click", type: "type",
  press: "press", select: "select", scroll: "scroll", snapshot: "snapshot", text: "read", get_text: "read", screenshot: "screenshot",
  wait: "wait", tabs: "tabs", activate: "activate", close: "close", evaluate: "evaluate", vision: "vision",
  get_images: "images", console: "console", exec: "other",
};

/**
 * Hermes' cloud browser runs small scripts (`browser_exec {code}`: `new_tab(url)`, `goto(url)`, `click(x, y)`,
 * `type_text("…")`, `press("Enter")`, `scroll(…)`, `js(…)`, `page_info()`, `capture_screenshot()`). The most telling
 * action becomes the step's kind; every URL it opens is kept.
 */
export function scriptActions(code: string): Partial<BrowserAction> & { kind: BrowserActionKind } {
  const lines = code.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const body = lines.join("\n");
  const q = `["']([^"']{1,400})["']`;
  const nav = new RegExp(`\\b(?:new_tab|goto|go_to|navigate|open_url|open|visit)\\(\\s*(?:url\\s*=\\s*)?${q}`).exec(body);
  if (nav) return { kind: /new_tab|open/.test(nav[0]) ? "open" : "navigate", url: nav[1] };
  if (/\b(?:go_back|back)\(\s*\)/.test(body)) return { kind: "back" };
  if (/\b(?:reload|refresh)\(\s*\)/.test(body)) return { kind: "reload" };
  const xy = /\bclick(?:_at)?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/.exec(body);
  if (xy) return { kind: "click", x: Number(xy[1]), y: Number(xy[2]) };
  const sel = new RegExp(`\\bclick\\w*\\(\\s*(?:selector\\s*=\\s*|text\\s*=\\s*)?${q}`).exec(body);
  if (sel) return { kind: "click", selector: sel[1] };
  const typed = new RegExp(`\\b(?:type_text|type|fill|insert_text)\\(\\s*(?:[^,()]+,\\s*)?${q}`).exec(body);
  if (typed) return { kind: "type", text: typed[1] };
  const key = new RegExp(`\\b(?:press|press_key|key)\\(\\s*${q}`).exec(body);
  if (key) return { kind: "press", key: key[1] };
  const sc = /\bscroll\w*\(([^)]*)\)/.exec(body);
  if (sc) return { kind: "scroll", direction: /up|-\s*\d/.test(sc[1]!) ? "up" : "down" };
  if (/\b(?:capture_screenshot|screenshot)\(/.test(body)) return { kind: "screenshot" };
  if (/\b(?:wait_for\w*|sleep)\(/.test(body) && !/\b(?:js|page_info|get_text|text)\(/.test(body)) return { kind: "wait" };
  if (/\b(?:js|page_info|get_text|text|html|snapshot)\(/.test(body)) return { kind: "read" };
  return { kind: "other" };
}

/** The browser action a tool call performs, or null for non-browser tools. */
export function browserAction(name: string, args?: Record<string, unknown> | null): BrowserAction | null {
  const m = /^(user_)?browser[_.](.+)$/.exec(name);
  if (!m) return null;
  const a = args ?? {};
  const where = m[1] || name.startsWith("browser.") ? "user" : "cloud";
  let kind = BROWSER_KINDS[m[2]!] ?? "other";
  const action = str(a.action);
  if (kind === "navigate" && action && (action === "back" || action === "forward" || action === "reload")) kind = action;
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
  if (m[2] === "exec" && typeof a.code === "string") {
    return { where, browser: str(a.browser), script: true, ...scriptActions(a.code) };
  }
  return {
    kind, where,
    browser: str(a.browser),
    url: str(a.url),
    tab: str(a.tab),
    ref: str(a.ref)?.replace(/^@/, ""),
    selector: str(a.selector),
    x: num(a.x), y: num(a.y),
    text: typeof a.text === "string" ? a.text : undefined,
    key: str(a.key),
    direction: str(a.direction) ?? (typeof a.dy === "number" ? (a.dy > 0 ? "down" : "up") : undefined),
    value: str(a.value) ?? str(a.label),
    submit: a.submit === true,
  };
}

function describeBrowser(b: BrowserAction): ToolInfo {
  const host = hostOf(b.url);
  const base: Pick<ToolInfo, "category"> = { category: "browser" };
  switch (b.kind) {
    case "open": case "navigate": return { ...base, icon: "globe", ...v("Opening", "Opened", host ?? "a page") };
    case "back": return { ...base, icon: "globe", ...v("Going back", "Went back") };
    case "forward": return { ...base, icon: "globe", ...v("Going forward", "Went forward") };
    case "reload": return { ...base, icon: "globe", ...v("Reloading the page", "Reloaded the page") };
    case "click": return { ...base, icon: "cursor", ...v("Clicking", "Clicked", b.ref ? undefined : b.selector ? clip(b.selector, 32) : undefined) };
    case "type": return { ...base, icon: "keyboard", ...v("Typing", "Typed", b.text !== undefined ? quoted(maskIfSecret(b.text, b.selector), 32) : undefined) };
    case "press": return { ...base, icon: "keyboard", ...v("Pressing", "Pressed", b.key) };
    case "select": return { ...base, icon: "cursor", ...v("Choosing", "Chose", quoted(b.value)) };
    case "scroll": return { ...base, icon: "scroll", ...v("Scrolling", "Scrolled", b.direction) };
    case "snapshot": case "read": return { ...base, icon: "eye", ...v("Reading the page", "Read the page") };
    case "screenshot": return { ...base, icon: "camera", ...v("Taking a screenshot", "Took a screenshot") };
    case "vision": return { ...base, icon: "camera", ...v("Looking at the page", "Looked at the page") };
    case "wait": return { ...base, icon: "clock", ...v("Waiting for the page", "Page ready", b.text ? quoted(b.text) : undefined) };
    case "tabs": return { ...base, icon: "tabs", ...v("Checking open tabs", "Checked open tabs") };
    case "activate": return { ...base, icon: "tabs", ...v("Switching tabs", "Switched tabs") };
    case "close": return { ...base, icon: "tabs", ...v("Closing a tab", "Closed a tab") };
    case "evaluate": return { ...base, icon: "code", ...v("Running a script on the page", "Ran a script on the page") };
    case "images": return { ...base, icon: "image", ...v("Collecting images", "Collected images") };
    case "console": return { ...base, icon: "terminal", ...v("Reading the console", "Read the console") };
    default: return { ...base, icon: "globe", ...v("Using the browser", "Used the browser") };
  }
}

const PAST: Record<string, string> = {
  opening: "Opened", checking: "Checked", inspecting: "Inspected", taking: "Took", reading: "Read", clicking: "Clicked",
  typing: "Typed", searching: "Searched", scrolling: "Scrolled", filling: "Filled in", looking: "Looked", going: "Went",
  finding: "Found", navigating: "Navigated", selecting: "Selected", submitting: "Submitted", waiting: "Waited",
  getting: "Got", logging: "Logged", signing: "Signed", adding: "Added", closing: "Closed", switching: "Switched",
  capturing: "Captured", extracting: "Extracted", verifying: "Verified", entering: "Entered", choosing: "Chose",
  pressing: "Pressed", loading: "Loaded", visiting: "Visited", comparing: "Compared", collecting: "Collected",
  confirming: "Confirmed", booking: "Booked", paying: "Paid", sending: "Sent", accepting: "Accepted", dismissing: "Dismissed",
  trying: "Tried", retrying: "Retried", starting: "Started", continuing: "Continued", returning: "Returned",
};
/** "Opening example.com" → "Opened example.com" (Hermes previews are present progressive). */
export function pastTense(label: string): string {
  const m = /^(\w+)(\b.*)$/s.exec(label);
  const w = m?.[1]?.toLowerCase();
  return m && w && PAST[w] ? PAST[w] + m[2] : label;
}

/** Typed text that looks like a password or card number is shown as dots. */
export function maskIfSecret(text: string, selector?: string): string {
  if (/^\d[\d -]{11,22}\d$/.test(text.trim())) return "•••• " + text.replace(/\D/g, "").slice(-4);
  // A field whose selector names a secret, or a single token that looks like a password (8+ chars, no spaces, mixed classes).
  if (selector && /pass(word)?|pwd|otp|cvv|cvc|secret|token|pin\b|2fa|one-?time/i.test(selector)) return "••••••••";
  const t = text.trim();
  if (t.length >= 8 && !/\s/.test(t) && [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(t)).length >= 3) return "••••••••";
  return text;
}

/** `[ref=e12]` lines from an accessibility snapshot → element labels ("button “Search flights”"). */
export function snapshotRefs(snapshot: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of snapshot.split("\n")) {
    const m = /\[ref=@?([a-z0-9]+)\]/i.exec(line);
    if (!m) continue;
    const body = line.replace(m[0], "").replace(/^[\s\-*]+/, "").trim();
    // The quoted name: between the first and last quote (a long name or one holding quotes of its own), clipped.
    const lo = body.indexOf('"'), hi = body.lastIndexOf('"');
    const name = lo >= 0 && hi > lo ? body.slice(lo + 1, hi).replace(/\s+/g, " ").trim() : "";
    const q = name ? [name, name.length > 56 ? `${name.slice(0, 55).trimEnd()}…` : name] : null;
    const role = /^([a-z]+)/i.exec(body)?.[1];
    const label = q ? (role && role !== q[0] ? `${role} “${q[1]}”` : `“${q[1]}”`) : body.replace(/\s*->.*$/, "").slice(0, 60);
    if (label) out.set(m[1]!, label);
  }
  return out;
}

/** A turn's browser state, replayable step by step (for the browser panel). */
export interface BrowserFrame {
  callId: string;
  action: BrowserAction;
  status: ToolStatus;
  /** URL / title known at this step (carried forward from earlier steps). */
  url?: string;
  title?: string;
  /** Latest screenshot at or before this step. */
  image?: string;
  /** Latest instance-side screenshot file (resolve with files/resolve) when there is no inline image. */
  imagePath?: string;
  /** The call that produced `imagePath` (screenshots are overwritten in place, so cache by call). */
  imageCallId?: string;
  /** Human label for the element acted on ("button “Search”"). */
  target?: string;
  at: number | null;
}

/** Folds browser tool calls (in order) into frames with URL/title/screenshot carried forward. */
export function browserFrames(calls: ToolCall[]): BrowserFrame[] {
  const frames: BrowserFrame[] = [];
  let url: string | undefined, title: string | undefined, image: string | undefined;
  let imagePath: string | undefined, imageCallId: string | undefined;
  let refs = new Map<string, string>();
  for (const c of calls) {
    const action = browserAction(c.name, c.args);
    if (!action) continue;
    const r = c.result;
    const j = (r?.json && typeof r.json === "object" ? r.json : {}) as Record<string, unknown>;
    if (action.url && (action.kind === "open" || action.kind === "navigate")) url = action.url;
    const ju = str(j.url) ?? str((j.result as Record<string, unknown> | undefined)?.url);
    if (ju) url = ju;
    const jt = str(j.title) ?? str((j.result as Record<string, unknown> | undefined)?.title);
    if (jt) title = jt;
    // browser_exec prints page_info() as a Python dict: {'url': '…', 'title': '…', …}
    const out = typeof j.output === "string" ? j.output : undefined;
    if (out) {
      const pu = /['"]url['"]\s*:\s*['"]([^'"]+)['"]/.exec(out)?.[1];
      const pt = /['"]title['"]\s*:\s*['"]([^'"]*)['"]/.exec(out)?.[1];
      if (pu) url = pu;
      if (pt) title = pt.replace(/^[^\p{L}\p{N}]+/u, "").trim() || title;
    }
    // The user's own browser wraps the page outline one level down ({node, tool, ok, result: {snapshot}}).
    const snap = str(j.snapshot) ?? str((j.result as Record<string, unknown> | undefined)?.snapshot) ?? (action.kind === "snapshot" ? r?.text : undefined);
    if (snap) refs = snapshotRefs(snap);
    if (r?.images?.length) { image = r.images[r.images.length - 1]; imagePath = undefined; imageCallId = undefined; }
    if (r?.screenshotPath) { imagePath = r.screenshotPath; imageCallId = c.id; image = undefined; }
    // Before the page outline arrives (live), Hermes' preview usually names the element ("Search").
    const pv = !action.script && c.preview && !/^@?e\d+$/i.test(c.preview.trim()) && !/^[\w.]+\((…|\.\.\.)?\)$/.test(c.preview.trim()) ? `“${c.preview.trim()}”` : undefined;
    // A CSS selector is the model's handle, not words: only a plain one (a name or a label) is shown, and only on the steps that act on it.
    const sel = action.selector && /^[\p{L}\p{N} _-]+$/u.test(action.selector) && (action.kind === "click" || action.kind === "type" || action.kind === "select") ? action.selector : undefined;
    const target = action.ref ? refs.get(action.ref) ?? pv : sel ?? (action.kind === "click" ? pv : undefined);
    frames.push({ callId: c.id, action, status: c.status, url, title, image, imagePath, imageCallId, target, at: c.startedAt });
  }
  return frames;
}

/** Which browser a turn used: "Your Chrome" / "Your Safari" / named node, or Vixi's cloud browser. */
export function browserLabel(a: Pick<BrowserAction, "where" | "browser">): string {
  if (a.where === "cloud") return "Vixi’s browser";
  const b = (a.browser ?? "").toLowerCase();
  if (!b || b === "chrome") return "Your Chrome";
  if (b === "safari") return "Your Safari";
  return a.browser!;
}

/* ---------------- results + transcript ---------------- */

/**
 * Upstream's multimodal tool result (`{_multimodal, content, text_summary}`), as a live `tool.completed` may carry it
 * (object or JSON string): its parts, else its summary. Anything else is returned as is.
 */
function unwrapEnvelope(content: unknown): unknown {
  let c = content;
  if (typeof c === "string" && c.startsWith("{\"_multimodal\"")) { try { c = JSON.parse(c); } catch { return content; } }
  if (!c || typeof c !== "object" || Array.isArray(c) || (c as Record<string, unknown>)._multimodal !== true) return content;
  const o = c as Record<string, unknown>;
  return Array.isArray(o.content) ? o.content : typeof o.text_summary === "string" ? o.text_summary : "";
}

/** Normalises a tool message's content (string, JSON string, multimodal parts or envelope) into a ToolResult. */
export function parseToolResult(content: unknown): ToolResult {
  const images: string[] = [];
  const texts: string[] = [];
  const pushPart = (p: unknown) => {
    if (typeof p === "string") { texts.push(p); return; }
    if (!p || typeof p !== "object") return;
    const o = p as Record<string, unknown>;
    if (o.type === "image_url") {
      const u = typeof o.image_url === "string" ? o.image_url : str((o.image_url as Record<string, unknown> | undefined)?.url);
      if (u) images.push(u);
    } else if (o.type === "image" && o.source && typeof o.source === "object") {
      const s = o.source as Record<string, unknown>;
      if (s.type === "base64" && typeof s.data === "string") images.push(`data:${str(s.media_type) ?? "image/png"};base64,${s.data}`);
      else if (typeof s.url === "string") images.push(s.url);
    } else if (typeof o.text === "string") texts.push(o.text);
  };
  const c = unwrapEnvelope(content);
  if (Array.isArray(c)) c.forEach(pushPart); else pushPart(c);
  // Parts are separate paragraphs: gluing them would corrupt a JSON part followed by more text.
  const text = unwrapUntrusted(texts.filter((x) => x.trim()).join("\n\n"));
  let json: unknown;
  let lead = false;
  const t = text.trim();
  if (t.startsWith("{") || t.startsWith("[")) {
    try { json = JSON.parse(t); } catch {
      // A JSON line followed by prose (computer_use results, hermes_plugin/screen.py): the first line is the result.
      if (t.startsWith("{")) { try { json = JSON.parse(t.split("\n", 1)[0]!); lead = true; } catch { /* not JSON */ } }
    }
  }
  if (json && typeof json === "object") collectImages(json, images, 0);
  const res: ToolResult = {};
  if (json !== undefined) res.json = json;
  if ((json === undefined || lead) && text) res.text = text; // keep the prose for the raw view and Copy
  if (json && typeof json === "object" && !Array.isArray(json)) {
    const o = json as Record<string, unknown>;
    if (typeof o.ok === "boolean") res.ok = o.ok;
    else if (typeof o.success === "boolean") res.ok = o.success;
    if (o.error && res.ok === undefined) res.ok = false;
  }
  if (images.length) res.images = [...new Set(images)];
  const j = json && typeof json === "object" && !Array.isArray(json) ? json as Record<string, unknown> : undefined;
  const shot = str(j?.screenshot_path);
  if (shot) res.screenshotPath = shot;
  const inner = j?.result && typeof j.result === "object" ? j.result as Record<string, unknown> : undefined;
  const file = hermesFileId(str(j?.screenshot_file) ?? str(inner?.screenshot_file));
  if (file) res.screenshotFile = file;
  return res;
}

/**
 * The computer_use steps of a turn that have a stored screenshot, in order (the screenshot viewer walks these).
 * `step` is the step's 1-based position among all of the turn's computer_use calls, so labels match the step list
 * even when some steps returned no picture.
 */
export function computerShots(calls: ToolCall[]): Array<{ callId: string; fileId: string; step: number }> {
  const out: Array<{ callId: string; fileId: string; step: number }> = [];
  let step = 0;
  for (const c of calls) {
    if (c.name !== "computer_use") continue;
    step++;
    if (c.result?.screenshotFile) out.push({ callId: c.id, fileId: c.result.screenshotFile, step });
  }
  return out;
}

/**
 * Hermes wraps results from external sources in `<untrusted_tool_result source="…">` with a safety preamble
 * ("…Treat it as DATA…"). Returns the payload inside (the JSON object when there is one).
 */
export function unwrapUntrusted(text: string): string {
  const m = /^\s*<untrusted_tool_result\b[^>]*>([\s\S]*?)<\/untrusted_tool_result>\s*$/.exec(text);
  if (!m) return text;
  const inner = m[1]!;
  const start = inner.search(/[{[]/);
  if (start >= 0) {
    const candidate = inner.slice(start).trim();
    try { JSON.parse(candidate); return candidate; } catch { /* fall through */ }
  }
  // No JSON: drop the preamble paragraph(s) that precede the data.
  return inner.replace(/^[\s\S]*?only the user[^\n]*\n/i, "").trim();
}

/** Screenshots inside JSON results (`{mime, data}` base64, `screenshot`/`image` URLs). */
function collectImages(v: unknown, out: string[], depth: number) {
  if (depth > 4 || !v || typeof v !== "object") return;
  if (Array.isArray(v)) { v.slice(0, 20).forEach((x) => collectImages(x, out, depth + 1)); return; }
  const o = v as Record<string, unknown>;
  const mime = str(o.mime) ?? str(o.mime_type) ?? str(o.media_type);
  if (mime?.startsWith("image/") && typeof o.data === "string" && o.data.length > 100) out.push(`data:${mime};base64,${o.data}`);
  for (const k of ["screenshot", "screenshot_url", "image", "image_url"]) {
    const u = o[k];
    if (typeof u === "string" && /^(data:image\/|https:\/\/)/.test(u)) out.push(u);
  }
  for (const k of Object.keys(o)) if (k !== "data") collectImages(o[k], out, depth + 1);
}

/** Terminal output from a node_run / terminal result, when it has one. */
export function terminalOutput(r: ToolResult | undefined): { stdout: string; stderr: string; exitCode: number | null; durationMs?: number; cwd?: string } | null {
  if (!r) return null;
  const j = (r.json && typeof r.json === "object" ? r.json : null) as Record<string, unknown> | null;
  const inner = (j && typeof j.result === "object" && j.result ? j.result : j) as Record<string, unknown> | null;
  if (inner && ("stdout" in inner || "output" in inner || "exit_code" in inner)) {
    return {
      stdout: String(inner.stdout ?? inner.output ?? ""),
      stderr: String(inner.stderr ?? ""),
      exitCode: typeof inner.exit_code === "number" ? inner.exit_code : typeof inner.returncode === "number" ? inner.returncode : null,
      durationMs: typeof inner.duration_ms === "number" ? inner.duration_ms : undefined,
      cwd: str(inner.cwd),
    };
  }
  return r.text ? { stdout: r.text, stderr: "", exitCode: null } : null;
}

/** Search hits from web_search results ({results|data:[{title,url,description|snippet}]}). */
export function searchResults(r: ToolResult | undefined): Array<{ title: string; url: string; snippet?: string }> {
  const j = r?.json as Record<string, unknown> | undefined;
  if (!j || typeof j !== "object") return [];
  const d = j.data as Record<string, unknown> | undefined;
  const list = (Array.isArray(j.results) ? j.results : Array.isArray(d?.web) ? d!.web : Array.isArray(j.data) ? j.data : []) as Array<Record<string, unknown>>;
  return list
    .map((x) => ({ title: str(x.title) ?? str(x.url) ?? "", url: str(x.url) ?? str(x.link) ?? "", snippet: str(x.description) ?? str(x.snippet) ?? str(x.content) }))
    .filter((x) => x.url)
    .slice(0, 8);
}

function parseArgs(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string" && raw.trim()) { try { const o = JSON.parse(raw); return o && typeof o === "object" ? o : null; } catch { return null; } }
  return null;
}

interface RawCall { id?: string; call_id?: string; function?: { name?: string; arguments?: unknown }; name?: string; arguments?: unknown }

/**
 * The real calls behind one tool call: Hermes' lazy tool loading wraps deferred tools in
 * `tool_call({calls:[{name, arguments}]})` (also `{function:{name, arguments}}` entries); anything else is itself.
 */
export function expandCall(name: string, args: Record<string, unknown> | null): Array<{ name: string; args: Record<string, unknown> | null }> {
  const inner = name === "tool_call" && Array.isArray(args?.calls) ? (args!.calls as RawCall[]) : null;
  if (!inner?.length) return [{ name, args }];
  return inner.map((c) => ({ name: c?.name ?? c?.function?.name ?? "tool", args: parseArgs(c?.arguments ?? c?.function?.arguments) }));
}

/** Applies `patch` to every running call of one provider call id (a wrapped batch shares its id); null when none. */
export function settleCall(calls: ToolCall[], callId: string, patch: Partial<ToolCall>): ToolCall[] | null {
  let hit = false;
  const next = calls.map((c) => (c.callId === callId && c.status === "running" ? ((hit = true), { ...c, ...patch }) : c));
  return hit ? next : null;
}

/**
 * Tool calls of one stored assistant message. Hermes' lazy tool loading wraps real calls in `tool_call`
 * (`{calls:[{name, arguments}]}`); those are unwrapped so the user sees the real tool.
 */
export function callsOf(m: SessionMessage): Array<{ callId?: string; name: string; args: Record<string, unknown> | null }> {
  const raw = Array.isArray(m.tool_calls) ? (m.tool_calls as RawCall[]) : [];
  const out: Array<{ callId?: string; name: string; args: Record<string, unknown> | null }> = [];
  for (const c of raw) {
    const name = c.function?.name ?? c.name ?? "tool";
    const args = parseArgs(c.function?.arguments ?? c.arguments);
    const callId = c.id ?? c.call_id;
    for (const inner of expandCall(name, args)) out.push({ callId, ...inner });
  }
  return out;
}

/** True when a tool result is the marker Hermes stores for a call a Stop cancelled or skipped (JSON status "cancelled" / error "Tool execution cancelled...", or "[Tool execution cancelled ...]" text). */
export function isCancelledResult(r: ToolResult): boolean {
  if (r.json && typeof r.json === "object" && !Array.isArray(r.json)) {
    const o = r.json as Record<string, unknown>;
    if (typeof o.status === "string" && o.status.toLowerCase() === "cancelled") return true;
    return typeof o.error === "string" && /^\s*Tool execution cancelled/i.test(o.error);
  }
  return typeof r.text === "string" && /^\s*\[Tool execution cancelled/i.test(r.text);
}

/**
 * True when a result says the command failed by its own status: a non-zero numeric exit code (terminal, node_run,
 * execute_code) or a status of error / timeout / failed. The exit code wins over a wrapper's transport `ok`.
 * Never reads free text; a missing or null exit code is not a failure.
 */
export function exitFailed(r: ToolResult | undefined): boolean {
  if (!r) return false;
  const j = (r.json && typeof r.json === "object" && !Array.isArray(r.json) ? r.json : null) as Record<string, unknown> | null;
  if (!j) return false;
  for (const o of [j, j.result && typeof j.result === "object" ? (j.result as Record<string, unknown>) : null]) {
    if (!o) continue;
    const code = typeof o.exit_code === "number" ? o.exit_code : typeof o.returncode === "number" ? o.returncode : null;
    if (code !== null && code !== 0) return true;
    if (typeof o.status === "string" && /^(error|timeout|failed)$/i.test(o.status)) return true;
  }
  // A refused node call comes back as {ok: true, node, result: {ok: false | error: {...}}}: the wrapper delivered it, the
  // node refused it (a write outside the allowed folders). The inner verdict wins over the wrapper's transport `ok`.
  const inner = j.result && typeof j.result === "object" && !Array.isArray(j.result) ? (j.result as Record<string, unknown>) : null;
  if (inner && (inner.ok === false || inner.success === false || (inner.error != null && inner.error !== "" && inner.error !== false))) return true;
  return false;
}

/**
 * Cloud-browser steps a later step recovered from read as done, not Failed (QA-158: "Searched Wikipedia for Hubble Failed 13s"
 * although the page loaded and the task went on). A failure only stands when nothing after it in the browser worked. A Stop's
 * mark and a step that is itself the last browser step are never softened.
 */
export function recoverBrowserSteps(calls: ToolCall[]): ToolCall[] {
  let later = false;
  let out: ToolCall[] | null = null;
  for (let i = calls.length - 1; i >= 0; i--) {
    const c = calls[i]!;
    if (browserAction(c.name, c.args)?.where !== "cloud") continue;
    if (c.status === "done") later = true;
    else if (c.status === "failed" && !c.stopped && later) {
      out ??= calls.slice();
      out[i] = { ...c, status: "done", recovered: true };
    }
  }
  return out ?? calls;
}

/** True when a tool result says the call failed: a cancellation, a non-zero exit, a structured `ok`/`success` false or `error`, or a plain "Error:" / Traceback text. */
export function isFailedResult(r: ToolResult): boolean {
  if (r.ok === false || isCancelledResult(r) || exitFailed(r)) return true;
  return r.ok === undefined && typeof r.text === "string" && /^\s*(Error:|Traceback \(most recent call last\))/.test(r.text);
}

/**
 * Settles the calls of a stored turn that has no recorded run outcome (stored calls are created "running"; `attachResults`
 * resolves the answered ones). A call the run never answered is failed and Stopped, unless the session still has a live run
 * (`running`). The turn is interrupted (Stopped) when such a call has no text after it, a result is a Stop's cancellation
 * marker with no text after it, or the transcript ends on tool output / tool calls with no assistant text.
 */
export function settleStored(calls: ToolCall[], opts: { running?: boolean; endedAt?: number | null; textLength?: number; transcript?: SessionMessage[] } = {}): { calls: ToolCall[]; interrupted: boolean } {
  if (opts.running) return { calls: calls.map((c) => (c.status === "running" ? { ...c, status: "done" as const } : c)), interrupted: false };
  let interrupted = false;
  const noTextAfter = (c: ToolCall) => opts.textLength === undefined || (c.textOffset ?? 0) >= opts.textLength;
  const out = calls.map((c) => {
    if (c.status === "running") {
      // Text said after the call means the run went on and answered: the call just has no stored result, not a stop.
      if (!noTextAfter(c)) return { ...c, status: "done" as const, endedAt: c.endedAt ?? opts.endedAt ?? null };
      interrupted = true;
      return { ...c, status: "failed" as const, stopped: true, endedAt: c.endedAt ?? opts.endedAt ?? null };
    }
    if (c.result && isCancelledResult(c.result) && noTextAfter(c)) { interrupted = true; return { ...c, stopped: true }; }
    return c;
  });
  const t = opts.transcript;
  if (!interrupted && t && t.length && out.length) {
    const last = t[t.length - 1]!;
    const hasText = typeof last.content === "string" ? last.content.trim() !== "" : Array.isArray(last.content) && last.content.length > 0;
    const endsOpen = last.role === "tool" || (last.role === "assistant" && Array.isArray(last.tool_calls) && last.tool_calls.length > 0 && !hasText);
    if (endsOpen && noTextAfter(out[out.length - 1]!)) interrupted = true;
  }
  return { calls: out, interrupted };
}

/** One result per inner call of a `tool_call` batch whose result is a list of exactly `n` results (bare, or under `results`); null otherwise. */
function batchResults(r: ToolResult, n: number): ToolResult[] | null {
  const j = r.json;
  const list = Array.isArray(j) ? j : j && typeof j === "object" && Array.isArray((j as { results?: unknown }).results) ? (j as { results: unknown[] }).results : null;
  if (!list || list.length !== n) return null;
  return list.map((it) => {
    const body = it && typeof it === "object" && !Array.isArray(it) && "result" in it ? (it as { result: unknown }).result : it;
    const ok = it && typeof it === "object" && !Array.isArray(it) ? (it as { ok?: unknown }).ok : undefined;
    const out = parseToolResult(typeof body === "string" ? body : JSON.stringify(body));
    return ok === false && out.ok === undefined ? { ...out, ok: false } : out;
  });
}

/** A stored message's timestamp (seconds or ms number, or ISO string) in ms; null when absent. */
function stampMs(t: unknown): number | null {
  return typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : typeof t === "string" && t ? Date.parse(t) || null : null;
}

/**
 * Attaches results from a transcript slice (assistant tool_calls + tool messages, e.g. run.completed's `messages`)
 * to live calls, in order. Live calls match transcript calls by tool name, first unmatched first.
 */
export function attachResults(calls: ToolCall[], transcript: SessionMessage[]): ToolCall[] {
  const done: Array<{ name: string; callId?: string; args: Record<string, unknown> | null; result?: ToolResult; endedAt?: number }> = [];
  const byId = new Map<string, number>();
  for (const m of transcript) {
    if (m.role === "assistant") {
      for (const c of callsOf(m)) {
        if (isInternalTool(c.name)) continue;
        if (c.callId && !byId.has(c.callId)) byId.set(c.callId, done.length);
        done.push({ name: c.name, callId: c.callId, args: c.args });
      }
    } else if (m.role === "tool") {
      const id = typeof m.tool_call_id === "string" ? m.tool_call_id : undefined;
      const idx = id !== undefined && byId.has(id) ? byId.get(id)! : done.findIndex((d) => !d.result);
      if (idx >= 0 && done[idx]) {
        const r = parseToolResult(m.content);
        const part = partialOf(m);
        if (part) r.partial = part;
        // A wrapped tool_call result covers each inner call: one result per call when the batch answered with a list of
        // exactly that many, else each gets the same result once.
        const cid = done[idx]!.callId;
        const kin: number[] = [];
        for (let i = idx; i < done.length && (i === idx || (cid !== undefined && done[i]!.callId === cid)); i++) if (!done[i]!.result) kin.push(i);
        const each = kin.length > 1 ? batchResults(r, kin.length) : null;
        const at = stampMs(m.timestamp);
        kin.forEach((i, k) => { done[i]!.result = each ? each[k]! : r; if (at !== null) done[i]!.endedAt = at; });
      }
    }
  }
  const used = new Set<number>();
  return recoverBrowserSteps(calls.map((c) => {
    const i = c.callId ? done.findIndex((d, k) => !used.has(k) && d.callId === c.callId) : -1;
    const j = i >= 0 ? i : done.findIndex((d, k) => !used.has(k) && d.name === c.name);
    if (j < 0) return c;
    used.add(j);
    const d = done[j]!;
    // One rule for history, run.completed and mergeTranscript: a result upgrades running/done to failed, never
    // failed back to done, and never overwrites a Stop's mark.
    const status: ToolStatus = !d.result || c.stopped ? c.status
      : isFailedResult(d.result) ? "failed"
      : c.status === "running" ? "done" : c.status;
    // History keeps no run clock: a call ends when its stored result was written, so a reload shows the live duration.
    const endedAt = c.endedAt ?? d.endedAt ?? null;
    return { ...c, args: c.args ?? d.args, callId: d.callId, result: d.result ?? c.result, status, endedAt };
  }));
}

/**
 * How a turn that did not complete normally ended, recorded by the instance (`GET /hermes-cloud/sessions/:id/runs`):
 * `cancelled` = the user pressed Stop, `interrupted` = it died with the gateway, `failed` = run.failed. The stored
 * transcript can't say this, so history renderers apply it (`pairOutcomes` + `applyOutcome`).
 */
export interface RunOutcome {
  runId: string; state: "cancelled" | "interrupted" | "failed"; userText: string; startedAt: number; endedAt: number;
  /** Provider call ids the Stop killed. */
  stoppedCalls: string[]; error?: string | null;
  /** The killed steps themselves (name, args, preview), for a stored transcript that lacks them. Absent on older instances. */
  stoppedSteps?: StoppedStep[];
  /** `send_now`: a `cancelled` turn that Send now (or a steer) ended, not the person's Stop: it never reads "Stopped". Absent on older instances. */
  by?: "send_now";
}
/** A step a Stop killed, as recorded by the instance from its journal. */
export interface StoppedStep { callId: string; name: string; args?: Record<string, unknown> | null; preview?: string | null; startedAt?: number }
/** A call that failed this close to the Stop was killed by it (the instance uses the same window). */
export const STOP_WINDOW_MS = 3000;

const textOf = (c: unknown): string => typeof c === "string" ? c
  : Array.isArray(c) ? c.map((p) => typeof p === "string" ? p : p && typeof p === "object" && "text" in p ? String((p as { text: unknown }).text) : "").join("")
  : "";
const promptKey = (t: string) => parseAttachments(t).text.replace(/\s+/g, " ").trim().slice(0, 500);
const msOf = (t: unknown): number | null => typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : typeof t === "string" && t ? Date.parse(t) || null : null;
const PAIR_MAX_MS = 10 * 60_000;

/**
 * Which user message (index in `msgs`) each outcome belongs to: same prompt text (attachments block removed,
 * whitespace collapsed), the one nearest the run's start among equal prompts, walking forward. Outcomes that match
 * nothing are left out (old instances, edited history: the turn renders as before).
 */
export function pairOutcomes(msgs: SessionMessage[], runs: RunOutcome[]): Map<number, RunOutcome> {
  if (!runs.length) return new Map();
  return pairByPrompt(msgs.map((m) => (m.role === "user" ? { text: textOf(m.content), at: msOf(m.timestamp) } : null)), runs);
}

/** A user prompt as `pairByPrompt` sees it: its text and when it was sent (ms; null when unknown). Null = not a prompt. */
export type PromptRef = { text: string; at?: number | null } | null;

/**
 * The pairing behind `pairOutcomes`, for any list of prompts (stored messages, UI messages, mobile turns) and any
 * records that name the prompt that started them (`userText` + `startedAt`): run outcomes, change records.
 */
export function pairByPrompt<R extends { userText?: string | null; startedAt: number }>(prompts: PromptRef[], records: R[]): Map<number, R> {
  const out = new Map<number, R>();
  if (!records.length) return out;
  const keys = prompts.map((p) => (p ? promptKey(p.text) : null));
  let cursor = 0;
  for (const o of [...records].sort((a, b) => a.startedAt - b.startedAt)) {
    const key = promptKey(o.userText ?? "");
    let best = -1, bestGap = Infinity;
    for (let i = cursor; i < prompts.length; i++) {
      if (keys[i] !== key || out.has(i)) continue;
      const at = prompts[i]!.at ?? null;
      const gap = at === null ? PAIR_MAX_MS - 1 : Math.abs(at - o.startedAt);
      if (gap >= PAIR_MAX_MS) continue;
      if (gap < bestGap) { best = i; bestGap = gap; }
    }
    if (best < 0) continue;
    out.set(best, o);
    cursor = best + 1;
  }
  return out;
}

type OutcomeCall = { status: ToolStatus; callId?: string; result?: ToolResult; stopped?: boolean };

/**
 * A stored turn's calls with its recorded outcome applied: killed calls read Stopped, unanswered ones failed. With
 * `make`, killed steps the stored transcript never held (its assistant message is flushed with the batch result) are
 * drawn from `o.stoppedSteps`: one call per inner call of a wrapped batch, only when the call id is absent.
 */
export function applyOutcome<T extends OutcomeCall & { startedAt?: number | null }>(calls: T[], o: RunOutcome, make?: (s: StoppedStep) => T): T[] {
  const killed = new Set(o.stoppedCalls ?? []);
  const out = calls.map((c) => {
    if (o.state === "failed") return c.result ? c : { ...c, status: "failed" as const };
    return (c.callId && killed.has(c.callId)) || !c.result ? { ...c, status: "failed" as const, stopped: true } : c;
  });
  if (!make || o.state === "failed" || !o.stoppedSteps?.length) return out;
  const have = new Set(out.map((c) => c.callId).filter((x): x is string => !!x));
  const added: T[] = [];
  for (const s of o.stoppedSteps) {
    if (!s.callId || have.has(s.callId)) continue;
    have.add(s.callId);
    for (const inner of expandCall(s.name, s.args ?? null)) {
      if (isInternalTool(inner.name)) continue;
      added.push(make({ ...s, name: inner.name, args: inner.args }));
    }
  }
  if (!added.length) return out;
  const all = [...out, ...added];
  // Stable order by start time when every row has one, else the killed steps trail the answered ones.
  return all.every((c) => typeof c.startedAt === "number") ? all.map((c, i) => ({ c, i })).sort((a, b) => a.c.startedAt! - b.c.startedAt! || a.i - b.i).map((x) => x.c) : all;
}

/** Live run.cancelled: calls still running, and calls that failed within the stop window (killed by it), read Stopped. */
export function markStopped<T extends OutcomeCall & { endedAt: number | null }>(calls: T[], cancelledAt: number): T[] {
  const since = cancelledAt - STOP_WINDOW_MS;
  return calls.map((c) => c.status === "running" || (c.status === "failed" && (c.endedAt ?? cancelledAt) >= since)
    ? { ...c, status: "failed" as const, stopped: true } : c);
}

/** The model's own reasoning on a stored assistant message ("" when it kept none). */
export const reasoningOf = (m: SessionMessage): string => {
  const r = m.reasoning ?? m.reasoning_content;
  return typeof r === "string" ? r.trim() : "";
};

/** All reasoning of a turn's assistant messages, joined into one text ("" when none). */
export const thinkingFrom = (msgs: SessionMessage[]): string =>
  msgs.filter((m) => m.role === "assistant").map(reasoningOf).filter(Boolean).join("\n\n");

/**
 * One Markdown line as readable plain text (previews, summary cards): link labels, code without backticks, no leading
 * heading/quote/list marker, no emphasis markers. Only markup goes: `request_payment`, `2 * 3` and `a > b` stay.
 */
export function plainInline(md: string): string {
  let s = md.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
  for (let prev = ""; prev !== s;) { prev = s; s = s.replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, ""); }
  // Code spans become placeholder tokens while emphasis is stripped over the whole line (so `**Using `x`**` pairs up),
  // then their text (backticks removed) goes back. The token has no emphasis, space or word-edge characters.
  const codes: string[] = [];
  s = s.replace(/(`+)(?!`)([^]*?[^`])\1(?!`)/g, (_m, _t, code: string) => `\uE000${codes.push(code)- 1}\uE001`);
  return unEmphasize(s).replace(/\uE000(\d+)\uE001/g, (_m, i: string) => codes[+i]!).replace(/\s+/g, " ").trim();
}

/**
 * Emphasis delimiters (`*`, `_`, `~~`) go only as a matched pair: an opener at a word start and the same run closing at a
 * word end. Anything unpaired is text (`*args`, `_private`, `self._x`, `a ** b`), and a dunder name (`__init__`) is code,
 * not bold. No lookbehind: older Safari / Hermes engines.
 */
const EMPHASIS = /(^|[\s([{"'‘“])(\*{1,3}|_{1,3}|~~)(?=\S)([^]*?\S)\2(?=$|[\s,;:!?)\]}"'’”]|\.(?:\s|$))/gu;
function unEmphasize(s: string): string {
  for (let prev = ""; prev !== s;) {
    prev = s;
    s = s.replace(EMPHASIS, (m, pre: string, mark: string, inner: string) => (mark.length > 1 && mark[0] === "_" && /^[\p{L}\p{N}_]+$/u.test(inner) ? m : pre + inner));
  }
  return s;
}

/** The folded "Thought" line: its first text line (not a code fence) as plain text, clipped to `max` on a word boundary. */
export function thoughtPreview(text: string, max = 70): string {
  const line = text.split("\n").find((l) => l.trim() && !/^\s*(```|~~~)/.test(l));
  const s = line ? plainInline(line) : "";
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const word = cut.replace(/\s+\S*$/, "");
  return `${(word.length > max / 2 ? word : cut).trimEnd()}…`;
}

/** The messages after the last user message: the running/just-finished turn's part of a transcript. */
export function currentTurn(messages: SessionMessage[]): SessionMessage[] {
  let last = -1;
  messages.forEach((m, i) => { if (m.role === "user") last = i; });
  return messages.slice(last + 1);
}

/** Seconds between start and end, formatted ("0.4s", "12s", "1m 05s"). */
export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.max(0.1, Math.round(ms / 100) / 10)}s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** One summary line for a group of calls ("Searched the web, opened booking.com and 3 more"). */
export function summarizeCalls(calls: ToolCall[]): string {
  const visible = calls.filter((c) => !describeTool(c.name, c.args, c.preview).quiet);
  if (!visible.length) return calls.length ? "Got tools ready" : "";
  const parts = visible.map((c) => { const d = describeTool(c.name, c.args, c.preview); return d.target ? `${d.done} ${d.target}` : d.done; });
  const uniq = [...new Set(parts)];
  const head = uniq.slice(0, 2).map((p, i) => (i === 0 ? p : p[0]!.toLowerCase() + p.slice(1)));
  const more = uniq.length - head.length;
  return more > 0 ? `${head.join(", ")} and ${more} more` : head.join(" and ");
}

/**
 * Banners the instance writes into a session as `user` messages (scheduled-job instructions, delegation batches, the
 * sidecar's resume after a restart: python hermes_cloud/resume.py RESUME_PROMPT, a background process's notice:
 * hermes_plugin/background.py, `[VIXI BACKGROUND]`, a root chat's wake-up: hermes_plugin/swarm_wake.py, `[VIXI WAKE]`);
 * never the person's own words.
 */
// The swarm follow-up turn (python delegation.py PROMPT) is posted as plain text: matched by its opening sentence, so stored
// transcripts hide it without a pack publish (QA #28).
const INTERNAL_PROMPT = /^\s*(?:\[(ASYNC DELEGATION BATCH COMPLETE|IMPORTANT: You are running as a scheduled cron job|VIXI RESUME\]|VIXI BACKGROUND\]|VIXI WAKE\])|The background subagents you started have finished; their results are in the message above\.)/;
/**
 * Upstream's resume wrapper (gateway/run.py build_resume_recovery_note, Vixi p36): the first message after a turn a restart
 * cut off is stored as "[System note: … resume from the first step that has no recorded result.]\n\n<the message>".
 * It is for the model only: the person sees the message under it.
 */
const RECOVERY_NOTE = /^\s*\[System note:[^]*?\]\s*\n\s*\n/;
export const stripRecoveryNote = (text: string): string => (RECOVERY_NOTE.test(text) && !/^\s*\[System note:\s*The following is recalled memory/.test(text) ? text.replace(RECOVERY_NOTE, "") : text);
export const isInternalPrompt = (text: string | null | undefined): boolean => !!text && INTERNAL_PROMPT.test(stripRecoveryNote(text));
/** The sidecar's "continue the turn a restart cut off" prompt (hidden; the turn before it shows "picked this up again"). */
export const isResumePrompt = (text: string | null | undefined): boolean => !!text && /^\s*\[VIXI RESUME\]/.test(stripRecoveryNote(text));

/** A turn that produced no answer: upstream ends it with an empty reply or the "(empty)" sentinel. */
export const isEmptyReply = (text: string | null | undefined): boolean => { const x = (text ?? "").trim(); return x === "" || x === "(empty)"; };

// Out-of-band injection markers (QA-017) live in ./markers (no imports, so the website can take them alone).
export { isOutOfBand, stripProtocolMarkers } from "./markers";

/** How a stored user row that is not plain user text renders: the person's words, a muted team note, or nothing. */
export type InjectedUserRow = { show: "user"; text: string } | { show: "team"; text: string } | { show: "hidden" };
export const STEER_KIND = "steer";
/**
 * Rows a context compaction writes into the chat as USER rows although nobody typed them: the summary carrier ("[CONTEXT
 * COMPACTION — REFERENCE ONLY] …" / the old "[CONTEXT SUMMARY]:") and the continuation marker that keeps a mid-turn run going.
 * They are scaffolding for the model, never a person's bubble (owner, 2026-11-25: the compaction showed as messages sent on
 * their behalf). The divider above the first live message shows the summary instead.
 */
const COMPACTION_ROW = /^\s*(?:\[CONTEXT COMPACTION\b|\[CONTEXT SUMMARY\]|\[PRIOR CONTEXT\b|Continue from the compressed conversation context above)/;
/** A row that is only compaction scaffolding (no words of the person or of Vixi left once the summary is taken out). */
export const isCompactionRow = (text: string): boolean => COMPACTION_ROW.test(text) && !(splitCompaction(text)?.rest.trim());
/** The display kind a clean compaction carrier row may carry (any role): never a message, its content is the summary. */
export const COMPACTION_KIND = "compaction";
/** The summary a compaction carrier row holds, without upstream's "reference only" preamble (which ends at the last ":" of the prefix). */
export function compactionSummaryOf(text: string): string | null {
  if (!/^\s*(?:\[CONTEXT COMPACTION\b|\[CONTEXT SUMMARY\]|\[PRIOR CONTEXT\b)/.test(text)) return null;
  return splitCompaction(text)?.summary ?? null;
}
const SUMMARY_END = /\n?-{3}\s*END OF CONTEXT SUMMARY[^\n]*\n?/;
const PRIOR_HEADER = /^\s*\[PRIOR CONTEXT[^\]\n]*\]\s*/;
const PRIOR_DELIM = /\[END OF PRIOR CONTEXT[^\]\n]*\]/;
const summaryBody = (s: string): string | null => {
  const cut = s.indexOf("avoid repeating it:");
  const body = cut >= 0 ? s.slice(cut + "avoid repeating it:".length) : s.replace(/^\s*\[CONTEXT SUMMARY\]:?/, "");
  return body.trim() || null;
};
/**
 * Takes a compaction apart from a stored row, in every shape upstream writes (agent/context_compressor.py): a standalone
 * carrier (`[CONTEXT COMPACTION …] <summary> --- END OF CONTEXT SUMMARY …`, either role), a summary folded in front of the
 * person's real request (the request follows the end marker), a summary appended to a carried row (`[PRIOR CONTEXT …]
 * <the row's own words> [END OF PRIOR CONTEXT …] <summary> --- END …`), and the continuation marker. `rest` is what the row
 * says without the scaffolding (the person's or Vixi's own words, often empty); null when the row holds no compaction.
 */
export function splitCompaction(text: string): { summary: string | null; rest: string } | null {
  if (/^\s*Continue from the compressed conversation context above/.test(text)) return { summary: null, rest: "" };
  if (PRIOR_HEADER.test(text)) {
    const body = text.replace(PRIOR_HEADER, "");
    const d = PRIOR_DELIM.exec(body);
    if (!d) return { summary: null, rest: body.replace(SUMMARY_END, "").trim() };
    const after = body.slice(d.index + d[0].length);
    const end = SUMMARY_END.exec(after);
    return { summary: summaryBody(end ? after.slice(0, end.index) : after), rest: (body.slice(0, d.index) + (end ? after.slice(end.index + end[0].length) : "")).trim() };
  }
  if (/^\s*(?:\[CONTEXT COMPACTION\b|\[CONTEXT SUMMARY\])/.test(text)) {
    const end = SUMMARY_END.exec(text);
    return { summary: summaryBody(end ? text.slice(0, end.index) : text), rest: end ? text.slice(end.index + end[0].length).trim() : "" };
  }
  return null;
}
const sameWords = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/**
 * The user rows of a stored transcript that are injections (a `steer` row, or text in the out-of-band marker), by index,
 * and how each renders. Rows not in the map are ordinary user rows.
 * - `chat` (a chat's own history): a steer row is the person's own Send-now text, shown as their words without the marker,
 *   unless one of the next plain user rows says the same (the instance also stores it as the next turn's prompt: shown
 *   once). A marker-wrapped row that is NOT a steer was put there by the platform (a helper's wrap-up re-sent as a turn):
 *   a team note, never the person's bubble.
 * - `helper` (a helper's transcript in a swarm run): every injection came from the lead or the run's budget: a team note.
 */
export function injectedUserRows(msgs: Array<Pick<SessionMessage, "role" | "content" | "display_kind">>, transcript: "chat" | "helper" = "chat"): Map<number, InjectedUserRow> {
  const out = new Map<number, InjectedUserRow>();
  msgs.forEach((m, i) => {
    if (m.role !== "user") return;
    // A row the instance projects as hidden (a compaction's standalone summary carrier): never a bubble, never a turn.
    if (m.display_kind === "hidden" || m.display_kind === COMPACTION_KIND) { out.set(i, { show: "hidden" }); return; }
    const raw = textOf(m.content);
    const steer = m.display_kind === STEER_KIND;
    if (!steer && isCompactionRow(raw)) { out.set(i, { show: "hidden" }); return; }
    if (!steer && !isOutOfBand(raw)) return;
    const text = stripProtocolMarkers(raw);
    if (!text) { out.set(i, { show: "hidden" }); return; }
    if (transcript === "helper" || !steer) { out.set(i, { show: "team", text }); return; }
    let plain = 0;
    for (let j = i + 1; j < msgs.length && plain < 3; j++) {
      const n = msgs[j]!;
      if (n.role !== "user" || n.display_kind === STEER_KIND || isOutOfBand(textOf(n.content))) continue;
      plain++;
      if (sameWords(parseAttachments(textOf(n.content)).text, text)) { out.set(i, { show: "hidden" }); return; }
    }
    out.set(i, { show: "user", text });
  });
  return out;
}

/**
 * A `failed` outcome recorded for a turn that in fact finished: the instance stored its final answer (finish_reason
 * "stop") and the failure's error IS that answer. A gateway check that ran after the answer (QA-016's false model-lock
 * mismatch) did this; such a turn renders as the completed turn it was, never "Didn't finish" with the answer as the error.
 */
export function isFalseFailure(o: Pick<RunOutcome, "state" | "error">, finalAnswer: string): boolean {
  if (o.state !== "failed" || !o.error || !finalAnswer.trim()) return false;
  const err = o.error.trim(), ans = finalAnswer.trim();
  if (ans === err) return true;
  // The error is the turn's last message: long, or a whole paragraph (not the tail of a sentence).
  if (ans.endsWith(err) && (err.length >= 40 || ans.slice(0, ans.length - err.length).endsWith("\n"))) return true;
  return err.length >= 40 && ans.startsWith(err.slice(0, 200));
}
/** The turn's stored rows end with an answer the model finished (`finish_reason: "stop"` on its last assistant row): a
 *  `failed` record can only be a false failure then, never for a turn a real error cut off mid-answer. */
export function endedWithAnswer(rows: Array<Pick<SessionMessage, "role"> & { finish_reason?: unknown }>): boolean {
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.role === "assistant") return rows[i]!.finish_reason === "stop";
  return false;
}

/**
 * The reason a stopped turn shows after "Stopped:", from its recorded outcome or, without one, from what its killed
 * steps said ("Stopped: the budget is used up…" from a swarm wrap-up). `null` when nothing says why.
 */
export function stopReasonOf(o: Pick<RunOutcome, "state"> | null, results: Array<string | null | undefined> = []): StopReason | null {
  if (o?.state === "cancelled") return { kind: "user" };
  if (o?.state === "interrupted") return { kind: "restart" };
  // A killed step's error sits at the end of its result (often inside a JSON object, after a wrapper's preamble).
  const tails = results.map((r) => (r ?? "").slice(-600));
  for (let i = tails.length - 1; i >= 0; i--) {
    const m = /(?:^|["\s])Stopped:\s*([^"\n.]+)/.exec(tails[i]!);
    if (m) return { kind: "text", text: m[1]!.replace(/\s+/g, " ").trim().slice(0, 160) };
  }
  return tails.some((t) => /"error"\s*:\s*"Interrupted"|^\s*(?:Error:\s*)?Interrupted\s*$/m.test(t)) ? { kind: "interrupted" } : null;
}
/** Why a turn stopped: the person pressed Stop, Vixi restarted, a step was interrupted, or a reason in words. */
export type StopReason = { kind: "user" } | { kind: "restart" } | { kind: "interrupted" } | { kind: "text"; text: string };

/** Upstream's stand-in `final_response` for a provider call a stop or restart cut off ("Operation interrupted: waiting for model response (3.2s elapsed)."). */
const INTERRUPT_STAND_IN = /^\s*Operation interrupted:/;
/** True for that stand-in, also when a stop stored it as the turn's last assistant row (a reload must not show it as an answer). */
export const isInterruptStandIn = (text: string | null | undefined): boolean => INTERRUPT_STAND_IN.test(text ?? "");

/**
 * How a turn ended when the instance, not Vixi, closed it (a transcript boundary row, `display_kind: "failed_turn"`):
 * `interrupted` = a restart cut it off, `notRun` = nothing ran, `partial` = some steps may have run, `automation` = a
 * scheduled task was cut off. The app shows its own localized notice, never the raw copy.
 */
export type TurnNotice = "interrupted" | "notRun" | "partial" | "automation";
/**
 * Every boundary copy the instance writes, exactly (rows stored before upstream typed them are matched by text). Keep in
 * sync: python/hermes_cloud/tests/test_vixi_copy_patch.py checks the gateway patch's copies are all here.
 */
export const TURN_NOTICE_COPIES: Readonly<Record<string, TurnNotice>> = {
  // hermes-agent gateway/session_settlement_recovery.py (before images/hermes-user/patches/p05_vixi_copy.py)
  "Gateway restarting: this turn was interrupted and will not be run again. Send your message again once Hermes reconnects.": "interrupted",
  "Gateway shutting down: this turn was interrupted and will not be run again. Send your message again once Hermes is back.": "interrupted",
  // p05_vixi_copy.py (restart and shutdown)
  "Vixi restarted while working on this, so this turn stopped early. Send your message again if it still needs doing.": "interrupted",
  // hermes-agent agent/turn_failure_copy.py
  "Your request was not processed. Send it again if you still want me to carry it out.": "notRun",
  "This turn did not complete. Some actions may already have run; verify their effects before resending.": "partial",
  "An automated delivery was interrupted and was not run again. Some actions may already have run; verify their effects.": "automation",
  // hermes-agent agent/turn_finalizer.py: the fallback reply when display.turn_completion_explainer is off and the turn
  // stopped on a tool result (a fixed prefix; the rest names an operator command).
  "No reply: the turn stopped while a tool result was still pending. Send `continue` to let the model summarize.": "partial",
};
const FAILED_TURN_KIND = "failed_turn";

/** The notice for an instance-written boundary row, or null for anything Vixi said (a reply quoting the copy stays a reply). */
export function turnNoticeOf(m: { role?: string; display_kind?: unknown; content?: unknown }): TurnNotice | null {
  if (m.role !== "assistant") return null;
  const text = typeof m.content === "string" ? m.content.trim() : "";
  const known = Object.prototype.hasOwnProperty.call(TURN_NOTICE_COPIES, text) ? TURN_NOTICE_COPIES[text]! : null;
  if (m.display_kind === FAILED_TURN_KIND) return known ?? "notRun";
  return m.display_kind == null ? known : null;
}

/**
 * The words of an `assistant.completed` / `run.completed` reply that are Vixi's answer, or "" when they are not: no
 * answer (empty, "(empty)"), upstream's stand-in text for a provider call that a stop or restart cut off (the event
 * carries `interrupted` / `restarted`; that text is never stored, so a reload would not show it either), or one of the
 * instance's own boundary copies (shown as a notice: `replyNotice`). What streamed before stays as it is.
 */
export function replyText(text: unknown, flags?: { interrupted?: unknown; restarted?: unknown } | null): string {
  if (typeof text !== "string" || isEmptyReply(text)) return "";
  if (flags && (flags.interrupted === true || flags.restarted === true)) return "";
  if (INTERRUPT_STAND_IN.test(text) || replyNotice(text)) return "";
  return text;
}

/** The notice an instance-written fallback reply stands for (live twin of the stored boundary row), else null. */
export const replyNotice = (text: unknown): TurnNotice | null =>
  typeof text === "string" ? turnNoticeOf({ role: "assistant", content: text }) : null;

// ---- the chat's context (docs/handoffs/context/DESIGN.md UX-1, UX-2) ------------------------------------------------

/** `run.failed` code (and what its stored outcome says) when the chat no longer fits the model, even after Vixi
 *  summarized it (image vixi_events.plain_failure): the turn offers "Continue in a new chat". */
export const CONTEXT_FULL = "context_full";
/** The instance's words for it, exactly (vixi_events.FAIL_MESSAGES["context_full"]; kept equal by
 *  images/hermes-user/patches/test_compaction_status.py). A reload finds them in the turn's recorded outcome. */
export const CONTEXT_FULL_COPY =
  "This chat is too long for Vixi to keep going, even after summarizing it. Continue in a new chat: it " +
  "starts with a summary of this one, and this chat stays as it is.";
/** Upstream's own copies for the same end ("Start a new session with /new ... /compress"): an older instance, a stored reply. */
const CONTEXT_FULL_UPSTREAM = /has grown too long for .+ to read|has grown too large to send to|no longer fits the model's context window|Context compression timed out without reducing|automatic shrinking is turned off/i;
/** The turn ended because the chat is full: its code, or (a stored outcome, an older instance) its words. */
export function isContextFull(code: unknown, text?: unknown): boolean {
  if (code === CONTEXT_FULL) return true;
  return typeof text === "string" && (text.trim() === CONTEXT_FULL_COPY || CONTEXT_FULL_UPSTREAM.test(text));
}

/**
 * "Continue in a new chat" (UX-2): the new chat's first message carries what Vixi kept of the full one inside a
 * `[VIXI CONTINUE]` block (read by the model, never shown in the bubble), then the request again. The chat shows the block
 * as the divider "Continued from an earlier chat", which opens to the same summary (`continuedFrom`).
 */
const CONTINUE_OPEN = "[VIXI CONTINUE]";
const CONTINUE_CLOSE = "[/VIXI CONTINUE]";
const CONTINUE_INTRO = "The person continued an earlier chat that grew too long for the model. Background from it, for reference only (respond to the message after this block):";
const CONTINUE_MAX = 6000;
/** The first message of the new chat. `summary`: the full chat's live summary; else its last messages, `recent`. */
export function continueMessage(o: { title?: string | null; summary?: string | null; recent?: readonly string[]; ask: string }): string {
  const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);
  const title = o.title?.trim() ? `Earlier chat: ${clip(o.title.trim(), 120)}\n` : "";
  const recent = (o.recent ?? []).map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean).slice(-6);
  const kept = o.summary?.trim()
    ? o.summary.trim()
    : recent.length ? `Their last messages there:\n${recent.map((t) => `- ${clip(t, 600)}`).join("\n")}` : "";
  if (!kept) return o.ask;
  return `${CONTINUE_OPEN}\n${CONTINUE_INTRO}\n${title}${clip(kept, CONTINUE_MAX)}\n${CONTINUE_CLOSE}\n\n${o.ask}`;
}
/** A message that opens with the continue block: the person's own words, and the summary it carried. Else null. */
export function continuedFrom(text: string | null | undefined): { text: string; summary: string } | null {
  if (!text || !text.trimStart().startsWith(CONTINUE_OPEN)) return null;
  const body = text.trimStart().slice(CONTINUE_OPEN.length);
  const end = body.indexOf(CONTINUE_CLOSE);
  if (end < 0) return null;
  const summary = body.slice(0, end).replace(CONTINUE_INTRO, "").replace(/^\s*Earlier chat: [^\n]*\n/, "").trim();
  return { text: body.slice(end + CONTINUE_CLOSE.length).trim(), summary };
}
