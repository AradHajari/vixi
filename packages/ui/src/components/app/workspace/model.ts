// Pure workspace logic (unit tested in model.test.ts): persistence, panel list rules, browser turns/frames,
// cursor placement in page space. No React, no DOM.
import { browserFrames, describeTool, isBrowserTool, type BrowserFrame, type ToolCall, type ToolCategory } from "@hermes/client";
import type { UiMessage } from "../../../lib/chat";
import type { PanelKind, PanelSpec } from "./types";

/* ---------------- persistence ---------------- */

export const WIDTH_MIN = 340;
export const WIDTH_MAX = 760;
export const WIDTH_DEFAULT = 440;
export const storageKey = (userId: string) => `tavix:workspace:${userId}`;
export const notesKey = (userId: string, scope: string) => `tavix:notes:${userId}:${scope}`;

export interface Persisted {
  v: 1;
  panels: PanelSpec[];
  activeId: string | null;
  open: boolean;
  width: number;
  follow: boolean;
}

export const DEFAULT_STATE: Persisted = { v: 1, panels: [], activeId: null, open: false, width: WIDTH_DEFAULT, follow: true };

export const clampWidth = (w: number, max = WIDTH_MAX) =>
  Math.round(Math.min(Math.max(Number.isFinite(w) ? w : WIDTH_DEFAULT, WIDTH_MIN), Math.max(WIDTH_MIN, max)));

const KINDS: PanelKind[] = ["browser", "activity", "files", "notes", "web", "tool"];

function validPanel(p: unknown): p is PanelSpec {
  if (!p || typeof p !== "object") return false;
  const o = p as Record<string, unknown>;
  return typeof o.id === "string" && typeof o.title === "string" && KINDS.includes(o.kind as PanelKind);
}

/** Pinned panels, and the chat's browser view (QA-158: the live view comes back after a refresh, for the chat it was open on). */
const keepsAcrossReload = (p: PanelSpec) => p.pinned || p.kind === "browser";

/** Reads a stored workspace; anything malformed falls back to defaults. Only pinned panels come back. */
export function parsePersisted(raw: string | null | undefined): Persisted {
  if (!raw) return { ...DEFAULT_STATE };
  let o: Record<string, unknown>;
  try { o = JSON.parse(raw); } catch { return { ...DEFAULT_STATE }; }
  if (!o || typeof o !== "object") return { ...DEFAULT_STATE };
  const panels = (Array.isArray(o.panels) ? o.panels : []).filter(validPanel).filter(keepsAcrossReload).map((p) => (p.kind === "browser" ? p : { ...p, pinned: true }));
  const ids = new Set<string>();
  const uniq = panels.filter((p) => (ids.has(p.id) ? false : (ids.add(p.id), true)));
  const activeId = typeof o.activeId === "string" && ids.has(o.activeId) ? o.activeId : uniq[0]?.id ?? null;
  return {
    v: 1,
    panels: uniq,
    activeId,
    open: o.open === true,
    width: clampWidth(typeof o.width === "number" ? o.width : WIDTH_DEFAULT),
    follow: o.follow !== false,
  };
}

const MAX_SNAPSHOT = 120_000;
/** A tool snapshot small enough for localStorage (big screenshots/results are dropped, the live feed has them). */
export function slimSnapshot(c: ToolCall | undefined): ToolCall | undefined {
  if (!c) return c;
  let size = 0;
  try { size = JSON.stringify(c).length; } catch { return { ...c, result: undefined }; }
  if (size <= MAX_SNAPSHOT) return c;
  const r = c.result;
  const slim: ToolCall = { ...c, result: r ? { ...r, images: r.images?.filter((u) => u.length < 60_000).slice(-1) } : r };
  try { if (JSON.stringify(slim).length <= MAX_SNAPSHOT) return slim; } catch { /* fallthrough */ }
  return { ...c, result: r ? { ok: r.ok, text: r.text?.slice(0, 4000) } : r };
}

export function serializePersisted(s: Omit<Persisted, "v">): string {
  const panels = s.panels.filter(keepsAcrossReload).map((p) => (p.snapshot ? { ...p, snapshot: slimSnapshot(p.snapshot) } : p));
  return JSON.stringify({ v: 1, panels, activeId: s.activeId, open: s.open, width: clampWidth(s.width), follow: s.follow });
}

/* ---------------- panels ---------------- */

export const KIND_TITLE: Record<PanelKind, string> = {
  browser: "Browser", activity: "Activity", files: "Files", notes: "Notes", web: "Web page", tool: "Tool",
};
export const SINGLETONS: PanelKind[] = ["browser", "activity", "files", "notes"];

let n = 0;
export const panelUid = (p: string) => `${p}:${Date.now().toString(36)}${(n++).toString(36)}`;

/** Adds (or reuses) a panel. Singletons keep one id per kind; web panels reuse a panel showing the same URL. */
export function upsertPanel(panels: PanelSpec[], kind: PanelKind, opts: { url?: string; title?: string } = {}, sessionId?: string | null): { panels: PanelSpec[]; id: string } {
  if (SINGLETONS.includes(kind)) {
    const ex = panels.find((p) => p.kind === kind);
    if (ex) return { panels, id: ex.id };
    const p: PanelSpec = { id: kind, kind, title: opts.title ?? KIND_TITLE[kind], pinned: false, sessionId: sessionId ?? null };
    return { panels: [...panels, p], id: p.id };
  }
  if (kind === "web") {
    const ex = opts.url ? panels.find((p) => p.kind === "web" && p.url === opts.url) : undefined;
    if (ex) return { panels, id: ex.id };
    const p: PanelSpec = { id: panelUid("web"), kind, title: opts.title ?? (opts.url ? hostLabel(opts.url) : KIND_TITLE.web), pinned: false, url: opts.url, sessionId: sessionId ?? null };
    return { panels: [...panels, p], id: p.id };
  }
  const p: PanelSpec = { id: panelUid(kind), kind, title: opts.title ?? KIND_TITLE[kind], pinned: false, sessionId: sessionId ?? null };
  return { panels: [...panels, p], id: p.id };
}

/** A pinned tool panel for this call (one per call). */
export function pinToolPanel(panels: PanelSpec[], call: ToolCall, sessionId: string | null): { panels: PanelSpec[]; id: string } {
  const id = `tool:${call.id}`;
  if (panels.some((p) => p.id === id)) return { panels: panels.map((p) => (p.id === id ? { ...p, pinned: true, snapshot: call } : p)), id };
  const d = describeTool(call.name, call.args, call.preview);
  const title = d.target ? `${d.done} ${d.target}` : d.done;
  return { panels: [...panels, { id, kind: "tool", title: title.length > 40 ? title.slice(0, 39) + "…" : title, pinned: true, toolCallId: call.id, snapshot: call, sessionId }], id };
}

/** A browser panel restored from storage belongs to one chat: drop it when the chat that loaded is another (null = made before the chat had an id). */
export function dropForeignBrowser(panels: PanelSpec[], sessionId: string | null): PanelSpec[] {
  const r = panels.filter((p) => p.kind !== "browser" || p.pinned || !p.sessionId || p.sessionId === sessionId);
  return r.length === panels.length ? panels : r;
}

/** After a chat switch only pinned panels stay. */
export function prunePanels(panels: PanelSpec[], activeId: string | null): { panels: PanelSpec[]; activeId: string | null } {
  const kept = panels.filter((p) => p.pinned);
  return { panels: kept, activeId: kept.some((p) => p.id === activeId) ? activeId : kept[kept.length - 1]?.id ?? null };
}

/** Closing a panel activates its neighbour (the one to the left, else the right). */
export function closePanel(panels: PanelSpec[], activeId: string | null, id: string): { panels: PanelSpec[]; activeId: string | null } {
  const i = panels.findIndex((p) => p.id === id);
  if (i < 0) return { panels, activeId };
  const next = panels.filter((p) => p.id !== id);
  if (activeId !== id) return { panels: next, activeId };
  return { panels: next, activeId: next[Math.max(0, i - 1)]?.id ?? null };
}

export function hostLabel(url: string): string {
  try { return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, ""); } catch { return url.slice(0, 40); }
}

/** Normalises what the user typed in the web panel into an https URL (or null). */
export function normalizeUrl(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (/^javascript:|^data:|^file:/i.test(s)) return null;
  const withScheme = /^https?:\/\//i.test(s) ? s : /^[a-z]+:/i.test(s) ? null : `https://${s}`;
  if (!withScheme) return null;
  try {
    const u = new URL(withScheme);
    if (!/\./.test(u.hostname) && u.hostname !== "localhost") return null;
    return u.toString();
  } catch { return null; }
}

/* ---------------- feed helpers ---------------- */

export interface Turn { id: string; index: number; prompt: string; calls: ToolCall[]; message: UiMessage }

/** Assistant turns with tool calls, oldest first, each with the user prompt before it. */
export function turnsOf(messages: UiMessage[]): Turn[] {
  const out: Turn[] = [];
  let prompt = "";
  let i = 0;
  for (const m of messages) {
    if (m.role === "user") { prompt = m.content; continue; }
    i++;
    if (m.tools.length) out.push({ id: m.id, index: i, prompt, calls: m.tools, message: m });
  }
  return out;
}

export function findCall(messages: UiMessage[], id: string | null | undefined): ToolCall | undefined {
  if (!id) return undefined;
  for (const m of messages) for (const c of m.tools) if (c.id === id || (c.callId && c.callId === id)) return c;
  return undefined;
}

export const isBrowserRunning = (messages: UiMessage[]) =>
  messages.some((m) => m.status === "streaming" && m.tools.some((c) => c.status === "running" && isBrowserTool(c.name)));

export interface BrowserTurn { id: string; index: number; prompt: string; frames: BrowserFrame[]; streaming: boolean }

/** Turns that used a browser, each folded into replayable frames. */
export function browserTurns(messages: UiMessage[]): BrowserTurn[] {
  return turnsOf(messages)
    .map((t) => ({ id: t.id, index: t.index, prompt: t.prompt, frames: browserFrames(t.calls), streaming: t.message.status === "streaming" }))
    .filter((t) => t.frames.length > 0);
}

/** Which turn to show: the one holding the focused call, else the chosen one, else the latest. */
export function pickTurn(turns: BrowserTurn[], opts: { focusedCallId?: string | null; turnId?: string | null }): BrowserTurn | undefined {
  if (opts.focusedCallId) {
    const t = turns.find((x) => x.frames.some((f) => f.callId === opts.focusedCallId));
    if (t) return t;
  }
  if (opts.turnId) {
    const t = turns.find((x) => x.id === opts.turnId);
    if (t) return t;
  }
  return turns[turns.length - 1];
}

/** Frame index to show: an explicit selection (clamped), else the newest (live). */
export function frameIndex(frames: BrowserFrame[], selected: number | null): number {
  if (!frames.length) return -1;
  if (selected === null) return frames.length - 1;
  return Math.min(Math.max(0, selected), frames.length - 1);
}

/* ---------------- cursor ---------------- */

export const PAGE_W = 1280;
export const PAGE_H = 800;

export interface Point { x: number; y: number; exact: boolean }
/** Page-space coordinates (1280×800 by default) → fractions of the viewport, clamped to [0, 1]. */
export function scalePoint(x: number, y: number, w = PAGE_W, h = PAGE_H): { x: number; y: number } {
  const c = (v: number) => Math.min(1, Math.max(0, v));
  return { x: c(x / w), y: c(y / h) };
}

/** Where the target chip for a ref-based action sits (fractions of the viewport). */
export const CHIP_POINT = { x: 0.5, y: 0.44 };
/** A stable spot per element ref (the real position is unknown), so the cursor visibly moves between elements. */
export function chipPoint(key?: string): { x: number; y: number } {
  if (!key) return CHIP_POINT;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619) >>> 0;
  return { x: 0.34 + ((h % 1000) / 1000) * 0.32, y: 0.4 + (((h >>> 10) % 1000) / 1000) * 0.22 };
}
const POINTER: BrowserFrame["action"]["kind"][] = ["click", "select", "type", "press"];

/**
 * Cursor position for every frame. Clicks with x/y go exactly there; ref-based clicks/typing point at the label
 * chip; other steps keep the previous position. `null` until the first pointer step.
 */
export function cursorPoints(frames: BrowserFrame[], w = PAGE_W, h = PAGE_H): Array<Point | null> {
  let last: Point | null = null;
  const byRef = new Map<string, Point>();
  return frames.map((f) => {
    const a = f.action;
    if (a.kind === "open" || a.kind === "navigate" || a.kind === "back" || a.kind === "forward" || a.kind === "reload") {
      // A new page: keep the cursor where it was, but positions remembered for refs are stale.
      byRef.clear();
      return last;
    }
    if (!POINTER.includes(a.kind)) return last;
    if (a.x !== undefined && a.y !== undefined) {
      const s = scalePoint(a.x, a.y, w, h);
      last = { ...s, exact: true };
      if (a.ref) byRef.set(a.ref, last);
      return last;
    }
    if (a.ref && byRef.has(a.ref)) { last = byRef.get(a.ref)!; return last; }
    if (a.kind === "press") return last;
    last = { ...chipPoint(a.ref ?? a.selector), exact: false };
    if (a.ref) byRef.set(a.ref, last);
    return last;
  });
}

/* ---------------- activity ---------------- */

export const CATEGORY_LABEL: Partial<Record<ToolCategory, string>> = {
  browser: "Browser", terminal: "Terminal", code: "Code", file: "Files", files: "Files", search: "Search", web: "Web",
  memory: "Memory", message: "Messages", email: "Email", calendar: "Calendar", payment: "Payments", media: "Media",
  device: "Devices", plan: "Plans", agent: "Subtasks", credential: "Logins", schedule: "Schedules", home: "Home",
  music: "Music", github: "GitHub", other: "Other",
};
/** Filter chip group a category belongs to (file + files share one chip). */
export const filterOf = (c: ToolCategory): string => (c === "files" ? "file" : c === "meta" ? "other" : c);

/** Categories present in these calls, in first-seen order. */
export function categoriesOf(calls: ToolCall[]): string[] {
  const seen: string[] = [];
  for (const c of calls) {
    const d = describeTool(c.name, c.args, c.preview);
    if (d.quiet) continue;
    const f = filterOf(d.category);
    if (!seen.includes(f)) seen.push(f);
  }
  return seen;
}

/** "data:image/png;base64,… (34 KB)" for long data URLs in JSON viewers. */
export function abbreviate(s: string, max = 600): string {
  const m = /^data:([a-z]+\/[a-z0-9.+-]+)[;,]/i.exec(s);
  if (m && s.length > 120) return `${m[1]} · ${formatBytes(Math.round(s.length * 0.75))}`;
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

export function formatBytes(b: number): string {
  if (!Number.isFinite(b) || b < 0) return "";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(b < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(b / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export function wordCount(s: string): number {
  const t = s.trim();
  return t ? t.split(/\s+/).length : 0;
}

/** "+2.4s" after the first step, for timeline rows. */
export function relTime(at: number | null, start: number | null): string {
  if (at == null || start == null) return "";
  const d = Math.max(0, at - start);
  if (d < 100) return "0s";
  if (d < 60_000) return `+${(d / 1000).toFixed(d < 10_000 ? 1 : 0)}s`;
  return `+${Math.floor(d / 60_000)}m ${String(Math.round((d % 60_000) / 1000)).padStart(2, "0")}s`;
}

/** Sites that refuse to be shown inside other pages (X-Frame-Options / frame-ancestors). Best effort. */
const NO_EMBED = /(^|\.)(google\.[a-z.]+|youtube\.com|github\.com|x\.com|twitter\.com|facebook\.com|instagram\.com|linkedin\.com|amazon\.[a-z.]+|apple\.com|microsoft\.com|reddit\.com|stripe\.com|notion\.so|slack\.com|netflix\.com|openai\.com|chatgpt\.com|whatsapp\.com|paypal\.com|bankofamerica\.com)$/i;
export const refusesEmbed = (url: string) => NO_EMBED.test(hostLabel(url));
