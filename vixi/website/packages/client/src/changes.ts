// File change history (docs/CODING.md "File change history"): one change record per turn that changed files, with
// Undo/Redo and per-file diffs. Types, the pairing of records to their turns, and diff/summary helpers. Pure.
import type { HermesApiError, SessionMessage } from "./index";
import { pairByPrompt, type PromptRef } from "./activity";

export type ChangeFileStatus = "added" | "modified" | "deleted";
export interface ChangeFile { path: string; status: ChangeFileStatus; added: number; removed: number; binary: boolean }
export interface ChangeRecord {
  id: string;
  /** The user message that started the turn (first 4000 chars). */
  userText: string;
  startedAt: number;
  endedAt: number;
  state: "applied" | "undone";
  /** False only while the chat is busy. */
  undoable: boolean;
  files: ChangeFile[];
  /** More than 200 files: only the first 200 are listed. */
  truncated: boolean;
}
export interface ChangeDiff { path: string; status: ChangeFileStatus; diff: string; truncated: boolean; binary?: boolean }

/** What an undo/redo answered: done, or one of the 409s the app asks about (or a plain error). */
export type ChangeActionResult =
  | { ok: true; ids: string[]; files: string[] }
  | { ok: false; code: "conflict"; later: string[]; files: string[]; message: string }
  | { ok: false; code: "changed_since"; files: string[]; message: string }
  | { ok: false; code: "busy"; message: string }
  | { ok: false; code: "not_found" | "error"; message: string };

// Structural (not instanceof): ./index imports this module, so no value import back from it.
const isApiError = (e: unknown): e is HermesApiError => e instanceof Error && typeof (e as HermesApiError).status === "number" && typeof (e as HermesApiError).code === "string";
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** An undo/redo 200 body or thrown error → ChangeActionResult (409 codes typed; anything else `error`). */
export function changeActionResult(r: unknown, key: "undone" | "redone"): ChangeActionResult {
  if (isApiError(r)) {
    const err = ((r.body?.error && typeof r.body.error === "object") ? r.body.error : {}) as Record<string, unknown>;
    if (r.status === 409 && r.code === "conflict") return { ok: false, code: "conflict", later: strs(err.later), files: strs(err.files), message: r.message };
    if (r.status === 409 && r.code === "changed_since") return { ok: false, code: "changed_since", files: strs(err.files), message: r.message };
    if (r.status === 409 && r.code === "busy") return { ok: false, code: "busy", message: r.message };
    if (r.status === 404) return { ok: false, code: "not_found", message: r.message };
    return { ok: false, code: "error", message: r.message };
  }
  if (r instanceof Error) return { ok: false, code: "error", message: r.message };
  const b = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
  return { ok: true, ids: strs(b[key]), files: strs(b.files) };
}

/** Keeps only well-formed records (a malformed row never breaks the chat). */
export function cleanChanges(v: unknown): ChangeRecord[] {
  if (!Array.isArray(v)) return [];
  return v.filter((c): c is ChangeRecord => !!c && typeof c === "object" && typeof (c as ChangeRecord).id === "string"
    && typeof (c as ChangeRecord).startedAt === "number" && Array.isArray((c as ChangeRecord).files))
    .map((c) => ({ ...c, userText: c.userText ?? "", state: c.state === "undone" ? "undone" : "applied", undoable: c.undoable !== false, truncated: !!c.truncated }));
}

const textOf = (c: unknown): string => typeof c === "string" ? c
  : Array.isArray(c) ? c.map((p) => typeof p === "string" ? p : p && typeof p === "object" && "text" in p ? String((p as { text: unknown }).text) : "").join("")
  : "";
const msOf = (t: unknown): number | null => typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : typeof t === "string" && t ? Date.parse(t) || null : null;

/** Which stored user message (index in `msgs`) each change record belongs to (same pairing as run outcomes). */
export function pairChanges(msgs: SessionMessage[], changes: ChangeRecord[]): Map<number, ChangeRecord> {
  return pairByPrompt(msgs.map((m) => (m.role === "user" ? { text: textOf(m.content), at: msOf(m.timestamp) } : null)), changes);
}

/**
 * Change records keyed by the id of the assistant turn they belong to, for a rendered thread (web UI messages, mobile
 * turns): each record pairs with a user prompt, and the card goes on the first assistant turn after it.
 */
export function changesByTurn<M extends { id: string; role: string }>(items: M[], changes: ChangeRecord[], prompt: (m: M) => PromptRef): Map<string, ChangeRecord> {
  const out = new Map<string, ChangeRecord>();
  if (!changes.length) return out;
  const paired = pairByPrompt(items.map((m) => (m.role === "user" ? prompt(m) : null)), changes);
  for (const [i, rec] of paired) {
    for (let j = i + 1; j < items.length; j++) {
      if (items[j]!.role === "user") break;
      if (items[j]!.role === "assistant") { out.set(items[j]!.id, rec); break; }
    }
  }
  return out;
}

/**
 * The files of a record the user would call "my changes": not scratch (tmp, outputs, caches, build folders) and not a
 * file with nothing to show (binary or +0 −0: a generated PDF or image crop). A turn with none of these has no card.
 */
export function realChanges(files: readonly ChangeFile[]): ChangeFile[] {
  const scratch = /(^|\/)(tmp|temp|\.tmp|scratch|outputs?|\.cache|__pycache__|node_modules|\.next|dist|build|\.pytest_cache)\//i;
  return files.filter((f) => !scratch.test(f.path) && !f.binary && (f.added > 0 || f.removed > 0 || f.status === "deleted"));
}

/** Totals for the "N files changed +A −R" row. */
export function changeTotals(c: ChangeRecord): { files: number; added: number; removed: number } {
  return { files: c.files.length, added: c.files.reduce((n, f) => n + (f.added || 0), 0), removed: c.files.reduce((n, f) => n + (f.removed || 0), 0) };
}

export type DiffLineKind = "add" | "del" | "hunk" | "meta" | "ctx";
/** A unified diff split into lines for display (file headers dropped). */
export function diffLines(diff: string): Array<{ kind: DiffLineKind; text: string }> {
  const out: Array<{ kind: DiffLineKind; text: string }> = [];
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    if (/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename (from|to) )/.test(line)) continue;
    const kind: DiffLineKind = line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : line.startsWith("\\") ? "meta" : "ctx";
    out.push({ kind, text: line });
  }
  return out;
}

/** What the app asks before retrying an undo/redo: undo the later changes too (cascade), or overwrite newer edits (force). */
export type ChangeAsk = { kind: "cascade"; count: number } | { kind: "force"; cascade: boolean; redo: boolean };
/** What an undo/redo attempt means for the card: done (refetch), a question, or a short note. */
export type ChangeOutcome = { kind: "done" } | { kind: "ask"; ask: ChangeAsk } | { kind: "note"; note: "busy" | "gone" | "failed" };
/** Undo/redo result → next step. `opts` is what was sent (a cascade that then hits changed_since keeps cascading). */
export function changeOutcome(r: ChangeActionResult, opts: { cascade?: boolean; redo?: boolean } = {}): ChangeOutcome {
  if (r.ok) return { kind: "done" };
  switch (r.code) {
    case "conflict": return opts.redo || opts.cascade ? { kind: "note", note: "failed" } : { kind: "ask", ask: { kind: "cascade", count: r.later.length } };
    case "changed_since": return { kind: "ask", ask: { kind: "force", cascade: !!opts.cascade, redo: !!opts.redo } };
    case "busy": return { kind: "note", note: "busy" };
    case "not_found": return { kind: "note", note: "gone" };
    default: return { kind: "note", note: "failed" };
  }
}
