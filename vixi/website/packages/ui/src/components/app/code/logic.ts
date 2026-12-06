// Pure helpers for the software factory UI (tested in code-logic.test.ts).
import type { AgentId, ChatRow, GitFile, ModelChoice, Project, RunState, TokenMeterData, ToolVisibility } from "./types";

/** "now", "1m", "46m", "11h", "3d": the compact age in the Projects panel. */
export function ageLabel(iso: string | null, now = Date.now()): string {
  if (!iso) return "";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return "now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 86400 * 14) return `${Math.round(s / 86400)}d`;
  return `${Math.round(s / (86400 * 7))}w`;
}

/** Fuzzy match: every query char in order; returns score (lower is better) and the matched indexes, or null. */
export function fuzzy(query: string, text: string): { score: number; idx: number[] } | null {
  const q = query.toLowerCase().replace(/\s+/g, ""), s = text.toLowerCase();
  if (!q) return { score: 0, idx: [] };
  const idx: number[] = [];
  let from = 0, score = 0, prev = -2;
  for (const ch of q) {
    const at = s.indexOf(ch, from);
    if (at < 0) return null;
    // start of the string or of a word is cheap, a gap after the last match costs its length
    score += at === 0 || /[\s/_.-]/.test(s[at - 1]) ? 0 : at === prev + 1 ? 0.2 : 1 + (at - from);
    idx.push(at); prev = at; from = at + 1;
  }
  return { score: score + s.length * 0.01, idx };
}

export const PASTE_CHIP_BYTES = 32 * 1024;
export const PASTE_CHIP_LINES = 400;
/** A paste becomes an attachment chip (the agent reads it in chunks) once it is over 32 KiB or very long. */
export function pasteBecomesChip(text: string): boolean {
  if (text.length > PASTE_CHIP_BYTES) return true;
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10 && ++n > PASTE_CHIP_LINES) return true;
  return false;
}
export function pasteKind(text: string): "log" | "diff" | "stack" | "code" | "text" {
  if (/^diff --git |^@@ -\d+/m.test(text)) return "diff";
  if (/^\s+at .+\(.+:\d+:\d+\)|^Traceback \(most recent call last\)|^\s*File ".+", line \d+/m.test(text)) return "stack";
  if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d|^\[?(INFO|WARN|ERROR|DEBUG)\b/m.test(text)) return "log";
  if (/[{};]\s*$/m.test(text) && /\b(function|const|def|class|import|fn)\b/.test(text)) return "code";
  return "text";
}
export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function tokenLevel(m: Pick<TokenMeterData, "used" | "limit">): "ok" | "warn" | "full" {
  const f = m.limit > 0 ? m.used / m.limit : 0;
  return f >= 0.95 ? "full" : f >= 0.8 ? "warn" : "ok";
}
export function tokenLabel(n: number): string { return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n); }

/** Which tool-call steps the thread shows for each visibility mode. `failed` and `waiting` steps always show. */
export function stepVisible(mode: ToolVisibility, s: { status: "ok" | "failed" | "running" | "waiting"; kind: "tool" | "edit" | "message" }): boolean {
  if (s.status === "failed" || s.status === "waiting") return true;
  if (s.kind === "message") return true;
  switch (mode) {
    case "default": return true;
    case "hide-successful": return s.status === "running";
    case "hide-all": return s.status === "running";
    case "zen": return false;
  }
}

/** Sort a project's chats for the panel: waiting-for-you first, then working, then by recency. */
/** Failures the client words itself, in English, when the computer gave no reason. */
const CLIENT_WORDS = ["That did not work.", "The coding agent could not start."];
/**
 * What to say when a call to the computer fails. The client's own English lines (no computer, not reachable, a bare
 * failure) become the app's translated ones; what the computer itself said (git's own message) is kept, it is the useful part.
 */
export function failText(e: unknown, fallback: string, own: { offline: string; noComputer: string }): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === "offline") return own.offline;
  if (code === "no_computer") return own.noComputer;
  const said = e instanceof Error ? e.message : "";
  return !said || code === "error" || code === "unknown_repo" || CLIENT_WORDS.includes(said) ? fallback : said;
}

const RANK: Record<RunState, number> = { waiting: 0, working: 1, error: 2, done: 3, idle: 4, sleeping: 5 };
export function sortChats(rows: ChatRow[]): ChatRow[] {
  return [...rows].sort((a, b) => RANK[a.state] - RANK[b.state] || Date.parse(b.chat.lastActive ?? b.chat.addedAt) - Date.parse(a.chat.lastActive ?? a.chat.addedAt));
}
/** The project's roll-up state (the dot on a collapsed project row). */
export function projectState(rows: ChatRow[]): RunState {
  return rows.length ? sortChats(rows)[0].state : "sleeping";
}
export function filterProjects(projects: Project[], rows: Record<string, ChatRow[]>, q: string): Project[] {
  const needle = q.trim();
  if (!needle) return projects;
  return projects.filter((p) => fuzzy(needle, p.name) || (rows[p.id] ?? []).some((r) => fuzzy(needle, `${r.chat.title ?? ""} ${r.subtitle ?? ""}`)));
}

export type AddKind =
  | { kind: "empty" }
  | { kind: "path"; path: string }
  | { kind: "github"; url: string; owner: string; name: string; source: "url" | "ssh" | "shorthand" }
  | { kind: "other-host"; host: string }
  | { kind: "invalid" };

/** What a pasted or dropped string is: a folder path, a GitHub repo (https URL, ssh URL or owner/repo), a git URL on another host, or nothing usable. */
export function classifyAddInput(raw: string): AddKind {
  const v = raw.trim().replace(/^["']|["']$/g, "");
  if (!v) return { kind: "empty" };
  if (/^file:\/\//i.test(v)) { try { return { kind: "path", path: decodeURIComponent(v.replace(/^file:\/\/(localhost)?/i, "")).replace(/\/+$/, "") || "/" }; } catch { return { kind: "invalid" }; } }
  const ssh = /^(?:ssh:\/\/)?git@([\w.-]+)[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(v);
  if (ssh) return /^github\.com$/i.test(ssh[1]!) ? { kind: "github", url: `https://github.com/${ssh[2]}/${ssh[3]}`, owner: ssh[2]!, name: ssh[3]!, source: "ssh" } : { kind: "other-host", host: ssh[1]!.toLowerCase() };
  const web = /^(?:https?:\/\/)?(?:www\.)?([\w-]+(?:\.[\w-]+)+)\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/i.exec(v);
  if (web && /^https?:\/\//i.test(v) || (web && /^(?:www\.)?github\.com\//i.test(v))) {
    const host = web![1]!.toLowerCase();
    return host === "github.com" ? { kind: "github", url: `https://github.com/${web![2]}/${web![3]}`, owner: web![2]!, name: web![3]!, source: "url" } : { kind: "other-host", host };
  }
  if (/^(~|\/|[A-Za-z]:[\\/]|\.{1,2}\/)/.test(v) || v === "~") return /^\.{1,2}\//.test(v) ? { kind: "invalid" } : { kind: "path", path: v.length > 1 ? v.replace(/[\\/]+$/, "") || "/" : v };
  const short = /^([\w.-]+)\/([\w.-]+)$/.exec(v);
  if (short) return { kind: "github", url: `https://github.com/${short[1]}/${short[2]}`, owner: short[1]!, name: short[2]!, source: "shorthand" };
  return { kind: "invalid" };
}

/** `~/dev/<repo>`: where a clone lands unless the person picks another folder (the folder part is editable, the repo name is not). */
export const DEFAULT_CLONE_DIR = "~/dev";
export function cloneTarget(dir: string, repo: string): string { return `${dir.replace(/[\\/]+$/, "") || "/"}/${repo}`; }
/** Shows a path with the home folder as ~ (display only). */
export function tildePath(path: string, home?: string): string { return home && home !== "/" && (path === home || path.startsWith(home + "/")) ? "~" + path.slice(home.length) : path; }
export function samePath(a: string, b: string, home?: string): boolean {
  const n = (x: string) => (home && x.startsWith("~") ? home + x.slice(1) : x).replace(/[\\/]+$/, "");
  return n(a) === n(b);
}
/** One line under a validated folder: "Git repository · branch main · Next.js + pnpm detected". */
export function validName(name: string): boolean { return /^[^\x00/\\:*?"<>|]{1,100}$/.test(name) && name === name.trim() && name !== "." && name !== ".."; }

export function fileCounts(files: GitFile[]): { staged: number; unstaged: number } {
  return { staged: files.filter((f) => f.staged).length, unstaged: files.filter((f) => f.unstaged).length };
}

export const AGENT_LABEL: Record<AgentId, string> = { hermes: "Vixi", "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", cursor: "Cursor", antigravity: "Antigravity", gemini: "Gemini CLI", acp: "ACP agent" };
export const AGENT_MARK: Record<AgentId, string> = { hermes: "V", "claude-code": "C", codex: "X", opencode: "O", cursor: "Cu", antigravity: "A", gemini: "G", acp: "·" };

/** The picker's current choice: the stored model of the agent, else the account default for that agent (Fast for Vixi; Smart is opt-in), else its first option. */
export function currentChoiceId(choices: ModelChoice[], agent: AgentId, model: string | null | undefined): string | null {
  const mine = choices.filter((c) => c.agent === agent);
  const hit = model ? mine.find((c) => c.id.split(":")[1] === model) : undefined;
  return (hit ?? mine.find((c) => c.isDefault) ?? mine[0] ?? choices.find((c) => c.isDefault) ?? null)?.id ?? null;
}

/** Where a project's repo lives: the cloud only for computerId "cloud"; else the named computer (from the account's list, or this shell's own node for a project saved before computers were recorded); name null = unknown. */
export function projectHost(computerId: string | null | undefined, computers: ReadonlyArray<{ id: string; name: string }> | null, local: { id: string; name: string } | null): { cloud: boolean; name: string | null } {
  if (computerId === "cloud") return { cloud: true, name: null };
  if (!computerId) return { cloud: false, name: local?.name || null };
  const hit = computers?.find((c) => c.id === computerId);
  return { cloud: false, name: hit?.name || (local && local.id === computerId ? local.name : null) || null };
}
