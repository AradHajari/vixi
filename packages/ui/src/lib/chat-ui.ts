// Pure helpers for the chat page UI (unit tested in chat-ui.test.ts): chat list grouping, the smooth text reveal
// pacing, and small formatting bits used by the thread.
import { formatDuration, terminalOutput, type ToolCall } from "@hermes/client";
import { describeToolText as describeTool, toolLabelText } from "./tool-text";
import { isInternalSessionTitle } from "@hermes/protocol";
import { uiLocale, uiText } from "./ui-text";
import { chatPreviewText } from "./format";
import type { UiMessage } from "./chat";

/* ---------------- chats sidebar ---------------- */

/**
 * The sidebar's chat list on pages other than the chat. While the instance runs: the merged instance + control list (the
 * union, as the chat page reads), so neither a partial index nor a partial instance list hides chats; if that fails, the
 * index. While it is not running: the account index only (never wakes the instance).
 */
export async function loadSidebarSessions<S>(src: { controlSessions(limit: number): Promise<S[]>; sessions(limit: number): Promise<S[]> }, running: boolean, limit = 60): Promise<S[]> {
  if (running) return src.sessions(limit).catch(() => src.controlSessions(limit));
  return src.controlSessions(limit);
}

export interface SessionLike { id: string; title?: string | null; preview?: string; started_at?: number | string; last_active?: number | string; background?: boolean }

/**
 * The chats a user owns: internal subagent / swarm-child sessions (QA-022) are never listed or searched, and neither are
 * the run chats of the person's agents (`background`, docs/AGENTS.md): those open from Agents and Tasks.
 */
export const userSessions = <S extends SessionLike>(list: S[]): S[] => list.filter((s) => !isInternalSessionTitle(s.title) && !s.background);

/** A session's last activity in ms (seconds, ms or ISO string in; unknown → 0). */
export function sessionTime(s: Pick<SessionLike, "started_at" | "last_active">): number {
  const v = s.last_active ?? s.started_at;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string" && v) { const t = Date.parse(v); return Number.isFinite(t) ? t : 0; }
  return 0;
}

export type DateGroup = "Today" | "Yesterday" | "Previous 7 days" | "Older";
export const DATE_GROUPS: DateGroup[] = ["Today", "Yesterday", "Previous 7 days", "Older"];

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Which date bucket a time falls in, by local calendar day. */
export function dateGroup(ms: number, now = Date.now()): DateGroup {
  const today = startOfDay(now);
  if (ms >= today) return "Today";
  if (ms >= startOfDay(today - 1)) return "Yesterday";
  if (ms >= startOfDay(today - 7 * 86_400_000)) return "Previous 7 days";
  return "Older";
}

/** A chat the person pinned to the top (the instance's `pinned` flag: true or 1). */
export function isPinned(s: Record<string, unknown>): boolean { return s.pinned === true || s.pinned === 1; }

/** Sessions newest first, in date groups (empty groups left out). Ties keep their input order. */
export function groupSessions<S extends SessionLike>(list: S[], now = Date.now()): Array<{ label: DateGroup; items: S[] }> {
  const sorted = userSessions(list).map((s, i) => ({ s, i, t: sessionTime(s) })).sort((a, b) => b.t - a.t || a.i - b.i);
  const by = new Map<DateGroup, S[]>();
  for (const { s, t } of sorted) {
    const g = dateGroup(t, now);
    by.set(g, [...(by.get(g) ?? []), s]);
  }
  return DATE_GROUPS.filter((g) => by.has(g)).map((label) => ({ label, items: by.get(label)! }));
}

/** Case/accent-insensitive search over title and preview; every word of the query must match. */
export function filterSessions<S extends SessionLike>(list: S[], query: string): S[] {
  const norm = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const words = norm(query).split(/\s+/).filter(Boolean);
  list = userSessions(list);
  if (!words.length) return list;
  return list.filter((s) => {
    // What the row shows, not the raw first message: a continued chat's [VIXI CONTINUE] background is not its words.
    const hay = norm(`${chatPreviewText(s.title)} ${chatPreviewText(s.preview)}`);
    return words.every((w) => hay.includes(w));
  });
}

/** Shortest query sent to the instance's full-text search (a single letter matches everything). */
export const MESSAGE_SEARCH_MIN = 2;

/** Message hits to list under the title matches: one per chat, best first, minus chats the title filter already shows
 *  and chats this device no longer lists (deleted, pending delete). `known` = ids the sidebar can open. */
export function messageHits<H extends { sessionId: string }>(hits: H[], shown: ReadonlySet<string>, known?: ReadonlySet<string>): H[] {
  const seen = new Set<string>();
  return hits.filter((h) => {
    if (seen.has(h.sessionId) || shown.has(h.sessionId) || (known && !known.has(h.sessionId))) return false;
    seen.add(h.sessionId);
    return true;
  });
}

/* ---------------- smooth text reveal ---------------- */

export { revealStep, snapToWord } from "@hermes/client/reveal";

/* ---------------- thread bits ---------------- */

/** "Worked for 12s" from a finished turn's timestamps, or "" when unknown. */
export function workedFor(m: Pick<UiMessage, "startedAt" | "endedAt" | "tools">): string {
  let start = m.startedAt ?? null;
  let end = m.endedAt ?? null;
  for (const t of m.tools) {
    if (t.startedAt != null) start = start == null ? t.startedAt : Math.min(start, t.startedAt);
    if (t.endedAt != null) end = end == null ? t.endedAt : Math.max(end, t.endedAt);
  }
  if (start == null || end == null || end - start < 1000) return "";
  return uiText("chatUi.workedFor", "Worked for {duration}", { duration: formatDuration(end - start) });
}

/** Wall time of a group of calls (first start → last end, or `now` while one runs), formatted; "" when unknown. */
export function groupDuration(calls: ToolCall[], now?: number): string {
  let start: number | null = null, end: number | null = null;
  for (const c of calls) {
    if (c.startedAt != null) start = start == null ? c.startedAt : Math.min(start, c.startedAt);
    const e = c.endedAt ?? (c.status === "running" && now != null ? now : null);
    if (e != null) end = end == null ? e : Math.max(end, e);
  }
  return start != null && end != null && end > start ? formatDuration(end - start) : "";
}

/**
 * The kinds of step in a finished group, for the muted tail of its line ("Opened, read the page and clicked"): the distinct
 * step labels in order, at most three spelled out, joined the way the language joins a list; a longer list ends in "…".
 * The exact count is the line's own first words (`t("steps", { count })`), never inferred from this text.
 */
export function summarizeKinds(calls: ToolCall[], locale: string | undefined = uiLocale(), lead?: string): string {
  // `lead`: a phrase that goes first ("Ran 6 commands"), the group's commands counted instead of named one by one.
  const labels: string[] = lead ? [lead] : [];
  const seen = new Map<string, { n: number; target?: string; at: number }>();
  for (const c of calls) {
    const cl = callLabel(c, "done");
    const l = cl.label.replace(/…$/, "").trim();
    if (!l) continue;
    const had = seen.get(l);
    if (had) { had.n++; continue; }
    seen.set(l, { n: 1, target: cl.target, at: labels.length });
    labels.push(l);
  }
  // A bare verb said once ("Read") names what it acted on ("read package.json"), so the line never ends on a dangling verb.
  for (const [l, v] of seen) if (v.n === 1 && v.target && !/\s/.test(l) && v.target.length <= 48) labels[v.at] = `${l} ${v.target}`;
  if (!labels.length) return "";
  const lower = (s: string) => (/^\p{Lu}\p{Ll}/u.test(s) ? s[0]!.toLocaleLowerCase(locale) + s.slice(1) : s);
  const more = labels.length > 3;
  const shown = labels.slice(0, 3).map((l, i) => (i ? lower(l) : l));
  try { return `${new Intl.ListFormat(locale, { style: "long", type: more ? "unit" : "conjunction" }).format(shown).replace(/, and /, " and ")}${more ? "…" : ""}`; } catch { return shown.join(", ") + (more ? "…" : ""); }
}

/** The steps of a turn that are pure setup lookups (tool and skill discovery, a memory read): never rows, counted in one quiet line. */
export const setupCalls = (calls: ToolCall[]): ToolCall[] => calls.filter((c) => describeTool(c.name, c.args, c.preview).setup);

/** The call a turn is busy with right now (the last running one), or null. */
export function runningCall(calls: ToolCall[]): ToolCall | null {
  for (let i = calls.length - 1; i >= 0; i--) if (calls[i]!.status === "running") return calls[i]!;
  return null;
}

/** Label + target of a call: "Opening google.com" (running) / "Opened google.com" (done). */
export function callLabel(c: ToolCall, tense: "running" | "done" = c.status === "running" ? "running" : "done"): { label: string; target?: string } {
  // share_file public: true whose link failed still shared the file: say "Shared a file", not "Made a public link".
  const linkFailed = c.name === "share_file" && !!(c.result?.json as { link_error?: unknown } | undefined)?.link_error;
  const d = describeTool(c.name, linkFailed ? { ...c.args, public: false } : c.args, c.preview);
  const paid = tense === "done" && c.status !== "failed" ? paymentOutcome(c) : null;
  if (paid) return paid;
  // A call that came back failed or refused says it was tried, where the tool has such wording (QA #65).
  return { label: tense === "running" ? d.running : c.status === "failed" && d.failed ? d.failed : d.done, target: d.target && !PLACEHOLDER.test(d.target) ? d.target : undefined };
}

/**
 * A payment request in plain words by how it ended: approved, declined, or still waiting for you. No payment id, never the
 * model's own wording; the merchant and the amount are the target. null for any other step or a result without a status.
 */
function paymentOutcome(c: ToolCall): { label: string; target?: string } | null {
  if (c.name !== "request_payment") return null;
  const j = (c.result?.json ?? null) as Record<string, unknown> | null;
  const status = typeof j?.status === "string" ? j.status.toLowerCase() : "";
  const label = /^(authori[sz]ed|approved|captured|succeeded|paid)$/.test(status) ? "Payment approved"
    : /^(declined|denied|rejected|canceled|cancelled|expired|failed)$/.test(status) ? "Payment declined"
    : /^(proposed|requires_action|pending)$/.test(status) ? "Asked to approve a payment" : "";
  if (!label) return null;
  const merchant = typeof (j?.merchant ?? c.args?.merchant) === "string" ? String(j?.merchant ?? c.args?.merchant).trim() : "";
  const amount = Number(j?.amount ?? c.args?.amount);
  const currency = String(j?.currency ?? c.args?.currency ?? "").toUpperCase();
  let money = "";
  if (Number.isFinite(amount) && amount > 0) {
    try { money = /^[A-Z]{3}$/.test(currency) ? new Intl.NumberFormat(uiLocale(), { style: "currency", currency }).format(amount) : String(amount); } catch { money = String(amount); }
  }
  const target = [merchant, money].filter(Boolean).join(" · ");
  return { label: toolLabelText(label), ...(target ? { target } : {}) };
}

/** Hermes' placeholder previews ("terminal(…)") say nothing; drop them. */
const PLACEHOLDER = /^[\w.]+\((…|\.\.\.)?\)$/;

/** summarizeCalls without placeholder previews. */
export function cleanSummary(s: string): string {
  return s.replace(/ [\w.]+\((…|\.\.\.)?\)(?=,| and |$)/g, "");
}

/** Pretty JSON for the fallback viewer, clipped so a huge result can't freeze the page. Data URLs are shortened. */
export function prettyJson(v: unknown, max = 20_000): string {
  let s: string;
  try {
    s = JSON.stringify(v, (_k, x) => (typeof x === "string" && x.startsWith("data:") && x.length > 120 ? `${x.slice(0, 40)}… (${Math.round(x.length / 1024)} KB)` : x), 2) ?? String(v);
  } catch { s = String(v); }
  return s.length > max ? s.slice(0, max) + "\n…" : s;
}

/** Plain text of a call for Copy: what ran and what came back. */
/** Why a call failed, in one short line the failed row can show: the node's error code plus its hint ("sheet_open: a sheet is open ..."). */
export function failureReason(c: ToolCall): string | null {
  if (c.status !== "failed") return null;
  const j = (c.result?.json ?? null) as Record<string, any> | null;
  const err = j?.error ?? j?.result?.refusal ?? (j?.result?.ok === false ? j.result : null);
  const code = typeof err?.code === "string" ? err.code : "";
  // A bare string error ({"error": "rate limited"}) or a plain "Error: …" text is the reason as it stands.
  const bare = typeof err === "string" ? err : typeof c.result?.text === "string" ? c.result.text.replace(/^\s*Error:\s*/, "") : "";
  const msg = String(err?.message ?? err?.hint ?? j?.result?.hint ?? c.error ?? bare ?? "").replace(/\s+/g, " ").trim();
  const line = [code, msg].filter(Boolean).join(": ");
  return line ? (line.length > 160 ? `${line.slice(0, 157)}...` : line) : null;
}

/** The kinds of failure the chat explains in one plain sentence (the raw text stays in the step's details). */
export type FailureKind = "browser" | "site" | "timeout" | "tool";

/** All the text a failed call came back with, for matching (error, result text, structured error, command output). */
function failureText(c: ToolCall): string {
  const out = c.result?.json !== undefined || c.result?.text ? terminalOutput(c.result) : null;
  let json = "";
  try { json = c.result?.json !== undefined ? JSON.stringify(c.result.json).slice(0, 4000) : ""; } catch { /* unprintable */ }
  return [c.error, c.result?.text, out?.stderr, out?.stdout, json].filter((x): x is string => typeof x === "string" && !!x).join("\n").slice(0, 8000);
}

/** Which plain sentence explains this failed call, or null when none fits (an unknown failure is never guessed). */
export function failureKind(c: ToolCall): FailureKind | null {
  if (c.status !== "failed" || c.stopped) return null;
  const t = failureText(c);
  if (/browser could not be started|executable_path|chrome-headless-shell|could not (?:launch|start) (?:the )?(?:local )?browser|failed to launch (?:the )?browser/i.test(t)) return "browser";
  if (missingTool(c)) return "tool";
  if (/could not resolve host|name or service not known|ENOTFOUND|getaddrinfo|ERR_NAME_NOT_RESOLVED|"code":"unreachable"|unreachable: |curl: \((?:6|7|35|51|60)\)|ssl certificate|certificate (?:verify|has expired)|ERR_CERT|ssl routines|tlsv1 alert/i.test(t)) return "site";
  if (/timed? ?out|ETIMEDOUT|curl: \(28\)/i.test(t)) return "timeout";
  return null;
}

/** A command that failed only because a program or library it needs is not installed (pdftoppm, fitz, a missing module). */
export function missingTool(c: ToolCall): boolean {
  if (c.status !== "failed" || c.stopped) return false;
  return /command not found|No module named|ModuleNotFoundError|executable file not found|is not recognized as an internal|: not found\b|cannot find module|exit(?:ed)? (?:code |status )?127/i.test(failureText(c));
}

/**
 * A terminal command that is not worth a card of its own: a page fetched with curl/wget (a plain read of a site), or a command
 * that failed only for a missing tool. It becomes one step row (label + a plain reason; the raw command and output stay in its
 * details) so the answer area is not a pile of shell. Never while it runs or waits for an OK, and never for a failure that
 * needs reading (a build or test run that failed keeps its card).
 */
export function isQuietCommand(c: ToolCall, answered?: unknown): boolean {
  if (c.status === "running" || c.stopped || answered) return false;   // an approval card folded into the command keeps its card
  const d = describeTool(c.name, c.args, c.preview);
  if (d.category !== "terminal") return false;
  if (missingTool(c)) return true;
  return d.icon === "globe";
}

/** The one line a failed step shows beside its label: a plain sentence for a known cause, the tool's own words only when they
 *  read as words (no paths, code or identifiers), else nothing ("Failed"). */
export function plainFailure(c: ToolCall): { kind: FailureKind } | { text: string } | null {
  const kind = failureKind(c);
  if (kind) return { kind };
  const raw = failureReason(c);
  if (!raw || raw.length > 90 || /[\/\\]|\w\(|\w_\w|\bat line\b|Traceback|Exception|\{|\[/.test(raw)) return null;
  return { text: raw };
}

export function callCopyText(c: ToolCall): string {
  const { label, target } = callLabel(c, "done");
  const parts = [target ? `${label} ${target}` : label];
  if (c.args && Object.keys(c.args).length) parts.push(prettyJson(c.args, 4000));
  if (c.result?.text) parts.push(c.result.text.slice(0, 20_000));
  else if (c.result?.json !== undefined) parts.push(prettyJson(c.result.json));
  if (c.error) parts.push(uiText("chatUi.callError", "Error: {message}", { message: c.error }));
  return parts.join("\n\n");
}

/** Host of a URL without www ("" when it isn't one). */
export function hostname(url: string | undefined): string {
  if (!url) return "";
  try { return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, ""); } catch { return ""; }
}

/** Favicon for a URL's host. None: a third-party favicon service would learn every host the agent browses, and the /app CSP
 * no longer allows https: images. Callers fall back to the host's first letter. */
export function faviconUrl(_url: string): string | null {
  return null;
}

/** The prompt to resend for "Retry": the last user message before this assistant turn. */
export function promptBefore(messages: Array<Pick<UiMessage, "id" | "role" | "content">>, assistantId: string): string | null {
  const i = messages.findIndex((m) => m.id === assistantId);
  for (let k = (i < 0 ? messages.length : i) - 1; k >= 0; k--) if (messages[k]!.role === "user") return messages[k]!.content || null;
  return null;
}

/** A thought with its repeated paragraphs dropped (models sometimes restate the same paragraph several times); order kept. */
export function dedupeThought(text: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of text.split(/\n{2,}/)) {
    const k = p.replace(/\s+/g, " ").trim().toLowerCase();
    if (k && seen.has(k)) continue;
    if (k) seen.add(k);
    out.push(p);
  }
  return out.join("\n\n");
}
