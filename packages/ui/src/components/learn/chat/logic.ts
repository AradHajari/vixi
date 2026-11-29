// Pure chat-side education logic (unit tested in logic.test.ts): study-mode context, deep links from "Turn into…",
// policy locks, the chat request metadata and the tavix-* card cache.
import { plainInline } from "@hermes/client";
import type { ClassPolicy, EduChatMeta, TutorMode } from "@hermes/protocol";

export const MODES: Array<{ mode: TutorMode; label: string; hint: string; glyph: string }> = [
  { mode: "explain", label: "Explain", hint: "Clear answers, step by step", glyph: "book" },
  { mode: "socratic", label: "Socratic", hint: "Hints and questions, never the final answer", glyph: "quiz" },
  { mode: "cram", label: "Cram", hint: "Fast recall and drills before an exam", glyph: "flame" },
];
export const modeLabel = (m: TutorMode) => MODES.find((x) => x.mode === m)?.label ?? "Explain";
export const isMode = (v: unknown): v is TutorMode => v === "explain" || v === "socratic" || v === "cram";

export interface EduChatContext { mode?: TutorMode; setId?: string; classId?: string; assignmentId?: string }
export const DEFAULT_CONTEXT: EduChatContext = {};

const ID = /^[\w-]{1,64}$/;

/**
 * The `edu` deep-link param (teacher hand-offs: "Draft with Vixi", "Make a practice set"): EduChatMeta as JSON
 * (`{"classId":"…","assignmentId":"…","mode":"socratic"}`) or as params (`classId=…&assignmentId=…&mode=…`).
 */
export function parseEduParam(raw: string | null): { mode?: string; setId?: string; classId?: string; assignmentId?: string } {
  if (!raw || !raw.trim()) return {};
  let v: Record<string, unknown> = {};
  const t = raw.trim();
  if (t.startsWith("{")) {
    try { const j = JSON.parse(t) as unknown; if (j && typeof j === "object" && !Array.isArray(j)) v = j as Record<string, unknown>; } catch { return {}; }
  } else {
    v = Object.fromEntries(new URLSearchParams(t));
  }
  const out: { mode?: string; setId?: string; classId?: string; assignmentId?: string } = {};
  for (const k of ["mode", "setId", "classId", "assignmentId"] as const) if (typeof v[k] === "string") out[k] = v[k] as string;
  return out;
}

/** `/app?q=…&set=…&mode=…&class=…&assignment=…&edu=…` (the "Turn into…" buttons and the teacher hand-offs). */
export function parseDeepLink(params: { get(k: string): string | null }): { prefill: string | null; ctx: Partial<EduChatContext> | null } {
  const q = params.get("q");
  const ctx: Partial<EduChatContext> = {};
  const edu = parseEduParam(params.get("edu"));
  const mode = params.get("mode") ?? edu.mode ?? null;
  if (isMode(mode)) ctx.mode = mode;
  const set = params.get("set") ?? edu.setId ?? null, cls = params.get("class") ?? edu.classId ?? null, asg = params.get("assignment") ?? edu.assignmentId ?? null;
  if (set && ID.test(set)) ctx.setId = set;
  if (cls && ID.test(cls)) ctx.classId = cls;
  if (asg && ID.test(asg)) ctx.assignmentId = asg;
  return { prefill: q && q.trim() ? q.slice(0, 4000) : null, ctx: Object.keys(ctx).length ? ctx : null };
}

/** The URL param carrying the quick-ask nonce (docs/handoffs/quickask-contract.md). */
export const QUICKASK_PARAM = "qn";
/** The one object the Mac app injects (WKUserScript, document start): `window.__tavixQuickAsk = { nonce }`. */
export const QUICKASK_GLOBAL = "__tavixQuickAsk";
const MIN_NONCE = 16;

/** Length-independent-ish compare (the nonce is not a long-lived secret, but never short-circuit on the first byte). */
function sameString(a: string, b: string): boolean {
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

/**
 * `/app?q=…&send=1&qn=<nonce>` (the Mac quick-ask panel): send `q` as a new message right away. Anything else, a link in an
 * email or a page, only pre-fills the composer. A message goes out only when ALL hold: `send=1`, text present, the page has a
 * native-injected nonce (`nativeNonce`, read from `window.__tavixQuickAsk` which no web link can set), the URL carries the
 * same nonce, and that nonce was not used before in this tab.
 */
export function wantsSend(
  params: { get(k: string): string | null },
  nativeNonce: unknown,
  alreadyUsed: (nonce: string) => boolean = () => false,
): boolean {
  const q = params.get("q");
  if (params.get("send") !== "1" || !q || q.trim().length === 0) return false;
  if (typeof nativeNonce !== "string" || nativeNonce.length < MIN_NONCE) return false;
  const given = params.get(QUICKASK_PARAM);
  if (!given || !sameString(given, nativeNonce)) return false;
  return !alreadyUsed(nativeNonce);
}

export const storageKey = (sessionId: string | null) => `tavix:edu-chat:${sessionId ?? "new"}`;

/** Reads a stored context, ignoring junk. */
export function readContext(raw: string | null): EduChatContext | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!v || typeof v !== "object" || (v.mode !== undefined && !isMode(v.mode))) return null;
    const out: EduChatContext = isMode(v.mode) ? { mode: v.mode } : {};
    for (const k of ["setId", "classId", "assignmentId"] as const) if (typeof v[k] === "string" && ID.test(v[k] as string)) out[k] = v[k] as string;
    return out;
  } catch { return null; }
}

/** A teacher policy that fixes the mode (anything but student_choice), assignment over class. */
export function policyLock(classPolicy: Partial<ClassPolicy> | null | undefined, assignmentPolicy?: Partial<ClassPolicy> | null): TutorMode | null {
  const m = assignmentPolicy?.tutorMode ?? classPolicy?.tutorMode;
  return isMode(m) ? m : null;
}

/** `metadata` for HermesClient.chat: `{edu: {mode, setId?, classId?, assignmentId?}}`; a lock wins over the chip. */
export function chatMetadata(ctx: EduChatContext, locked: TutorMode | null): { edu: EduChatMeta } {
  const edu: EduChatMeta = {};
  const mode = locked ?? ctx.mode;
  if (mode) edu.mode = mode;
  if (ctx.setId) edu.setId = ctx.setId;
  if (ctx.classId) edu.classId = ctx.classId;
  if (ctx.assignmentId) edu.assignmentId = ctx.assignmentId;
  return { edu };
}

/** Promise cache for live cards: one fetch per `kind:id` per tab (cards remount while a reply streams). */
export function createCache<T>(max = 200) {
  const map = new Map<string, Promise<T>>();
  return {
    get(key: string, load: () => Promise<T>): Promise<T> {
      let p = map.get(key);
      if (!p) {
        p = load();
        map.set(key, p);
        p.catch(() => { if (map.get(key) === p) map.delete(key); });
        if (map.size > max) map.delete(map.keys().next().value!);
      }
      return p;
    },
    drop(key: string) { map.delete(key); },
    size: () => map.size,
  };
}

/** Lines that are only markup: a thematic break (`---`, `* * *`, `___`) or a table separator row (`|---|:-:|`). */
const RULE_LINE = /^\s*(?:([-*_])(?:\s*\1){2,}|\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?|\|\s*:?-+:?\s*\|?)\s*$/;

/** First words of a markdown body, for a notes summary card (headings, math and markup stripped). */
export function excerpt(md: string, max = 160): string {
  const text = md
    .replace(/```[\s\S]*?```/g, " ").replace(/\$\$[\s\S]*?\$\$/g, " ").replace(/\$[^$\n]*\$/g, " ")
    .split("\n").filter((l) => !/^\s*#/.test(l) && !RULE_LINE.test(l)).map(plainInline).join(" ")
    .replace(/\[\d+(?:,[^\]]*)?\]/g, "").replace(/\s+/g, " ").replace(/\s+([.,;:!?])/g, "$1").trim();
  return text.length > max ? `${text.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : text;
}

/** Plain-text summary of a tavix link for the PDF transcript. */
export function linkSummary(kind: string, label: string): string {
  const what: Record<string, string> = { quiz: "Quiz", test: "Practice test", deck: "Flashcards", notes: "Notes", plan: "Study plan", set: "Study set", assignment: "Assignment" };
  return `${what[kind] ?? "Study item"}: ${label}`;
}
