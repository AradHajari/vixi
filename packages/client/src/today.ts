// "Today" (pure, shared by the Expo trust screen and the web Activity page): folds today's tool calls, your approval
// answers and your connected apps into a plain-language summary with the access you can switch off, plus what Vixi
// learned today. Data comes from the chat transcripts, an approval log (phone only) and the connections list; nothing
// here talks to the network. Verbs are English (describeTool); the web translates them per call with describeToolText.
import type { Connection } from "@hermes/protocol";
import { browserAction, describeTool, hostOf, isFailedResult, isInternalTool, type ToolCall, type ToolCategory } from "./activity";
import type { ApprovalChoice, MemNode } from "./index";

export interface TodayChat { sessionId: string; title: string; calls: ToolCall[]; /** Last activity (ms), for ordering. */ lastAt?: number }
/** One answer you gave to an approval prompt (the phone keeps a local log; the web has none and passes []). */
export interface ApprovalAnswer { id: string; ts: number; summary: string; choice: ApprovalChoice }
/** Per chat: how many visible steps Vixi took (internal and quiet plumbing calls are not counted). */
export interface ChatUse { sessionId: string; title: string; steps: number; calls: ToolCall[]; lastAt: number }

export type RevokeKind = "connection" | "vault" | "always";
export interface AppUse {
  /** Stable key: connection id, site host, or a category key. */
  id: string;
  label: string;
  kind: "service" | "site" | "computer" | "tuti";
  count: number;
  /** What it did, in words ("Read email", "Opened 3 pages"). */
  verbs: string[];
  /** Set when this use came through a connected app you can disconnect. */
  connectionId?: string;
  /** Your own signed-in browser (not Vixi's private one). */
  ownBrowser?: boolean;
}
export interface FileUse { name: string; chats: number }
export interface ApprovalUse { id: string; ts: number; summary: string; choice: "approved" | "session" | "always" | "denied" }

export interface TodaySummary {
  since: number;
  apps: AppUse[];
  filesRead: FileUse[];
  filesChanged: FileUse[];
  commands: number;
  payments: number;
  approvals: ApprovalUse[];
  approvedCount: number;
  deniedCount: number;
  /** Approvals you answered "Always": rules that let Vixi act without asking. */
  alwaysCount: number;
  /** Connected apps you can switch off right now (all of them, used today or not). */
  access: Array<{ connectionId: string; name: string; account: string | null; usedToday: boolean }>;
  /** The chats, newest first, with their visible steps. */
  chats: ChatUse[];
  empty: boolean;
}

const READ_NAMES = new Set(["read_file", "file_read", "node_read_file", "vision_analyze", "file_inspect"]);
const WRITE_NAMES = new Set(["write_file", "node_write_file", "node_put_file", "patch", "edit_file", "document_create", "spreadsheet_create", "office_edit", "file_convert"]);
const CATEGORY_APP: Partial<Record<ToolCategory, { id: string; label: string; kind: AppUse["kind"] }>> = {
  email: { id: "email", label: "Email", kind: "service" },
  calendar: { id: "calendar", label: "Calendar", kind: "service" },
  message: { id: "messages", label: "Messages", kind: "service" },
  github: { id: "github", label: "GitHub", kind: "service" },
  music: { id: "music", label: "Music", kind: "service" },
  home: { id: "home", label: "Smart home", kind: "service" },
  payment: { id: "payments", label: "Payments", kind: "service" },
  terminal: { id: "computer", label: "Your computer", kind: "computer" },
  code: { id: "computer", label: "Your computer", kind: "computer" },
  file: { id: "computer", label: "Your computer", kind: "computer" },
  device: { id: "computer", label: "Your computer", kind: "computer" },
  search: { id: "web", label: "The web", kind: "site" },
  memory: { id: "memory", label: "Vixi's memory", kind: "tuti" },
};

const connId = (name: string) => /^mcp_([a-z0-9]+)_/.exec(name)?.[1];
const callPath = (c: ToolCall) => {
  const a = c.args ?? {};
  const p = a.path ?? a.file_path ?? a.file;
  return typeof p === "string" ? p : undefined;
};
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
/**
 * The name a file use is listed under. A stored file (`hermes-file:<id>`, maybe behind `MEDIA:`) is an id, never a name:
 * its display name from the call's args when there is one, else it is not listed.
 */
const fileName = (c: ToolCall, p: string): string | undefined => {
  if (!/^(MEDIA:\s*)?hermes-file:/.test(p)) return baseName(p);
  const a = c.args ?? {};
  const n = [a.filename, a.file_name, a.name].find((x): x is string => typeof x === "string" && !!x.trim());
  return n ? baseName(n.trim()) : undefined;
};
/** A step that did not do what it set out to (failed, cancelled, errored): it read or changed nothing. */
const failed = (c: ToolCall) => c.status === "failed" || (!!c.result && isFailedResult(c.result));

/** Folds today's chats into the summary. Filtering by time happens upstream; `since` only trims the approval log. */
export function summarizeToday(input: { chats: TodayChat[]; log: ApprovalAnswer[]; connections: Connection[]; since: number }): TodaySummary {
  const { chats, connections, since } = input;
  const apps = new Map<string, AppUse>();
  const read = new Map<string, Set<string>>();
  const changed = new Map<string, Set<string>>();
  let commands = 0, payments = 0;
  const usedConn = new Set<string>();
  const bump = (key: string, base: Omit<AppUse, "count" | "verbs">, verb: string) => {
    const cur = apps.get(key) ?? { ...base, count: 0, verbs: [] };
    cur.count++;
    if (!cur.verbs.includes(verb)) cur.verbs.push(verb);
    apps.set(key, cur);
  };

  const perChat: ChatUse[] = [];
  for (const chat of chats) {
    const visible: ToolCall[] = [];
    perChat.push({ sessionId: chat.sessionId, title: chat.title, steps: 0, calls: visible, lastAt: chat.lastAt ?? 0 });
    for (const c of chat.calls) {
      if (isInternalTool(c.name)) continue;
      const info = describeTool(c.name, c.args, c.preview);
      if (info.quiet) continue;
      visible.push(c);
      const mcp = connId(c.name);
      const conn = mcp ? connections.find((x) => x.id === mcp || x.name.toLowerCase().replace(/\s+/g, "") === mcp) : undefined;
      if (conn) {
        usedConn.add(conn.id);
        bump(`conn:${conn.id}`, { id: conn.id, label: conn.name, kind: "service", connectionId: conn.id }, info.done);
        continue;
      }
      const name = c.name.replace(/^mcp_[a-z0-9]+_/, "");
      if (info.category === "payment") payments++;
      if (info.category === "terminal") commands++;
      const path = callPath(c);
      const file = path && !failed(c) && (READ_NAMES.has(name) || WRITE_NAMES.has(name)) ? fileName(c, path) : undefined;
      if (file) { const m = READ_NAMES.has(name) ? read : changed; (m.get(file) ?? m.set(file, new Set()).get(file)!).add(chat.sessionId); }

      const b = browserAction(name, c.args);
      if (b) {
        const host = hostOf(b.url);
        if (b.where === "user") bump("browser:own", { id: "browser:own", label: "Your own browser", kind: "site", ownBrowser: true }, host ? `Opened ${host}` : info.done);
        else if (host) bump(`site:${host}`, { id: host, label: host, kind: "site" }, "Opened");
        else bump("browser:cloud", { id: "browser:cloud", label: "Vixi's browser", kind: "site" }, info.done);
        continue;
      }
      if (name === "web_extract" || name === "web_fetch") {
        const host = info.target && info.target !== "a page" ? info.target : undefined;
        bump(host ? `site:${host}` : "web", host ? { id: host, label: host, kind: "site" } : { id: "web", label: "The web", kind: "site" }, "Read");
        continue;
      }
      const m = CATEGORY_APP[info.category];
      if (m) bump(m.id, m, info.done);
    }
  }

  const order = (a: AppUse) => (a.kind === "computer" ? 0 : a.ownBrowser ? 1 : a.kind === "service" ? 2 : a.kind === "site" ? 3 : 4);
  const appList = [...apps.values()].sort((a, b) => order(a) - order(b) || b.count - a.count || a.label.localeCompare(b.label));
  const toFiles = (m: Map<string, Set<string>>) => [...m].map(([name, s]) => ({ name, chats: s.size })).sort((a, b) => a.name.localeCompare(b.name));
  const approvals = input.log.filter((e) => e.ts >= since).sort((a, b) => b.ts - a.ts).map<ApprovalUse>((e) => ({
    id: e.id, ts: e.ts, summary: e.summary, choice: e.choice === "deny" ? "denied" : e.choice === "always" ? "always" : e.choice === "session" ? "session" : "approved",
  }));
  const approvedCount = approvals.filter((a) => a.choice !== "denied").length;
  const deniedCount = approvals.length - approvedCount;
  const alwaysCount = approvals.filter((a) => a.choice === "always").length;
  const access = connections.filter((c) => c.state === "connected").map((c) => ({ connectionId: c.id, name: c.name, account: c.account ?? null, usedToday: usedConn.has(c.id) }));
  const filesRead = toFiles(read), filesChanged = toFiles(changed);
  const empty = !appList.length && !approvals.length && !filesRead.length && !filesChanged.length;
  for (const c of perChat) c.steps = c.calls.length;
  perChat.sort((a, b) => b.lastAt - a.lastAt);
  return { since, apps: appList, filesRead, filesChanged, commands, payments, approvals, approvedCount, deniedCount, alwaysCount, access, chats: perChat, empty };
}

/**
 * Facts remembered on `day` (YYYY-MM-DD, the instance's date). `learned` = picked up by Vixi in a chat; `added` = you
 * added them in the app. Imports are neither (they are an old archive, not today's work).
 */
export function memoryToday(tree: MemNode[], day: string): { learned: number; added: number } {
  let learned = 0, added = 0;
  const walk = (nodes: MemNode[]) => {
    for (const n of nodes) {
      for (const f of n.facts ?? []) {
        if (f.date !== day) continue;
        if (f.source === "user") added++;
        else if (f.source !== "import") learned++;
      }
      if (n.children?.length) walk(n.children);
    }
  };
  walk(tree);
  return { learned, added };
}

/** Local calendar date as YYYY-MM-DD (not UTC). */
export function localISODate(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
