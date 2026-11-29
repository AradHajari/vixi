// Empty-chat starters (docs/qa/2026-10-29/fixes/onboarding-starters.md): one catalog and one pure picker shared by
// control (GET /v1/starters), web and Expo. A starter either works right now (it needs no app, or its app is connected)
// or is connect-first: at most one per screen, only for a one-tap OAuth app; tapping it connects that app in place and
// then runs the starter. Model (Haiku) starters are validated here too, so every client and the server agree.
import { z } from "zod";
import type { Connection } from "./index.ts";
import type { EduProfileRole } from "./edu.ts";

export const INTERESTS = ["email", "work", "travel", "research", "writing", "files", "coding", "school", "home"] as const;
export type Interest = (typeof INTERESTS)[number];
export const InterestSchema = z.enum(INTERESTS);

export const STARTER_ICONS = [
  "search", "plane", "compose", "file", "brain", "home", "globe", "code", "inbox", "calendar",
  "chat", "github", "cards", "quiz", "chart", "grade", "school",
] as const;
export type StarterIcon = (typeof STARTER_ICONS)[number];
export type StarterAction = "send" | "prefill" | "attach" | "grade-files" | "grade-lms";

export interface CatalogStarter {
  id: string; icon: StarterIcon; action: StarterAction;
  /** What it is about ([] = general). */
  interests: Interest[];
  /** Connection ids; ANY of them connected is enough. */
  needs?: string[];
  /** Edu-only entries. */
  role?: "student" | "teacher";
  /** Message path under `app.` (web), e.g. "chat.empty.starters.research" (label/text below it). */
  i18n: string;
  en: { label: string; text: string };
}

export interface Starter {
  /** Catalog id, or "m:<8 hex of prompt>" for a model starter. */
  key: string;
  icon: StarterIcon; action: StarterAction;
  /** English for catalog entries (clients with i18n render `i18n`); the requested locale for model ones. */
  label: string; text: string;
  i18n?: string;
  /** Model starters: the connected app it uses (validated against the user's connections). */
  uses?: string;
  /** Connect-first: tapping connects this app, then runs `text`. */
  connect?: { id: string; name: string };
}
export interface StartersReply { starters: Starter[]; source: "catalog" | "model"; refreshing: boolean }

const c = (id: string, icon: StarterIcon, interests: Interest[], label: string, text: string, more: Partial<CatalogStarter> = {}): CatalogStarter =>
  ({ id, icon, action: "send", interests, i18n: `chat.empty.starters.${id}`, en: { label, text }, ...more });
const edu = (id: string, role: "student" | "teacher", icon: StarterIcon, label: string, text: string, action: StarterAction = "send"): CatalogStarter =>
  ({ id, icon, action, interests: ["school"], role, i18n: `learn.chat.suggestions.${id}`, en: { label, text } });

export const STARTERS: CatalogStarter[] = [
  c("research", "search", ["research"], "Research", "Research e-bikes for my commute and compare the top three"),
  c("trip", "plane", ["travel"], "Plan a trip", "Plan 3 days in Lisbon: where to stay, what to see and rough costs"),
  c("write", "compose", ["writing"], "Write something", "Write a short, friendly email asking my landlord to fix a leaky tap"),
  c("sheet", "file", ["files", "work"], "Make a spreadsheet", "Make a monthly budget spreadsheet I can download and edit"),
  c("summarize", "file", ["files", "school", "work"], "Summarize a file", "Summarize this file in five bullet points", { action: "attach" }),
  c("explain", "brain", ["school"], "Explain something", "Explain how compound interest works with a simple example"),
  c("meals", "home", ["home"], "Plan meals", "Plan five easy weeknight dinners and a shopping list"),
  c("script", "code", ["coding"], "Write a script", "Write a Python script that renames my photos by the date they were taken"),
  c("news", "globe", ["research"], "Catch up on news", "Give me a short brief of this week's biggest tech news"),
  c("email", "inbox", ["email"], "Catch up on email", "Catch me up on my inbox and draft the replies", { needs: ["google", "microsoft"] }),
  c("calendar", "calendar", ["email"], "Check my week", "What's on my calendar this week? Flag any clashes", { needs: ["google", "microsoft"] }),
  c("slack", "chat", ["work"], "Catch up on Slack", "Summarize what I missed in Slack today", { needs: ["slack"] }),
  c("prs", "github", ["coding"], "Review my PRs", "List my open pull requests and what each one needs from me", { needs: ["github"] }),
  c("flight", "plane", ["travel"], "Book a flight", "Find me a flight to Lisbon next Friday, window seat", { needs: ["duffel"] }),
  edu("studentCards", "student", "cards", "Flashcards", "Make flashcards from my notes"),
  edu("studentQuiz", "student", "quiz", "Quiz", "Quiz me on ", "prefill"),
  edu("studentGraph", "student", "chart", "Graph", "Graph a function"),
  edu("teacherQuiz", "teacher", "quiz", "Quiz", "Make a quiz with answer key"),
  edu("teacherGrade", "teacher", "grade", "Grade", "Grade a stack of worksheets", "grade-files"),
  edu("teacherClassroom", "teacher", "school", "Classroom", "Grade my Google Classroom assignment", "grade-lms"),
];

/** One-tap apps a connect-first starter may offer (never secret/paste/device/node/extension kinds). */
export const ONE_TAP_CONNECT = new Set(["google", "microsoft", "slack", "github"]);
/** Connect-first preference when an entry accepts several apps (Google first: Microsoft may be unconfigured). */
const CONNECT_ORDER = ["google", "microsoft", "slack", "github"];
/** General works-now entries, in the order they fill an empty slot (rotated daily by `seed`). */
export const GENERAL_ORDER = ["research", "trip", "sheet", "write", "summarize", "news", "meals", "explain", "script"];
/** One of these is always on screen: a fast web task that needs no app. */
const ANCHORS = new Set(["research", "trip"]);

export type PickConnection = Pick<Connection, "id" | "name" | "kind" | "state" | "configured" | "needsReconnect">;
export interface PickInput {
  /** null = still unknown: only entries with no `needs`, and no connect-first. */
  connections: PickConnection[] | null;
  interests: Interest[]; role: EduProfileRole | null; recent: string[];
  /** Day number: rotates the order of ties daily. */
  seed: number;
}

export const isConnected = (c: Pick<Connection, "state" | "needsReconnect"> | undefined): boolean =>
  !!c && c.state === "connected" && !c.needsReconnect;

const byId = new Map(STARTERS.map((s) => [s.id, s]));
export const catalogStarter = (id: string): CatalogStarter | undefined => byId.get(id);

function toStarter(e: CatalogStarter, connect?: Starter["connect"]): Starter {
  return { key: e.id, icon: e.icon, action: e.action, label: e.en.label, text: e.en.text, i18n: e.i18n, ...(connect ? { connect } : {}) };
}

function rotate<T>(list: T[], seed: number): T[] {
  if (!list.length) return list;
  const n = ((Math.trunc(seed) % list.length) + list.length) % list.length;
  return [...list.slice(n), ...list.slice(0, n)];
}

const STOP = new Set(["the", "and", "for", "with", "my", "me", "a", "an", "to", "of", "in", "on", "at", "it", "is", "what", "this", "that", "your", "you", "from", "by", "i", "can", "any", "each", "one"]);
function tokens(s: string): Set<string> {
  return new Set(s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^\p{L}\p{N}]+/u)
    .map((w) => w.replace(/s$/, "")).filter((w) => w.length >= 3 && !STOP.has(w)));
}
/** Athena's token-overlap check: two starters (or a starter and a recent chat title) are about the same thing. */
export function nearDuplicate(a: string, b: string): boolean {
  const na = a.trim().toLowerCase(), nb = b.trim().toLowerCase();
  if (!na || !nb) return false;
  if (na === nb) return true;
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return false;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  const small = Math.min(A.size, B.size);
  return inter >= 2 && inter / small >= 0.6;
}

/** The connect-first starter for this user, or null (never Duffel, never an unconfigured or non-one-tap app). */
function connectFirst(i: PickInput, connected: Set<string>): Starter | null {
  if (!i.connections) return null;
  const conns = new Map(i.connections.map((x) => [x.id, x]));
  const wants = new Set<string>(i.interests);
  const general = STARTERS.filter((e) => !e.role && e.needs?.length);
  const matched = wants.size ? general.filter((e) => e.interests.some((x) => wants.has(x))) : [];
  const fallback = byId.get("email")!;
  for (const e of [...matched, ...(matched.includes(fallback) ? [] : [fallback])]) {
    const needs = e.needs ?? [];
    if (needs.some((n) => connected.has(n))) continue;
    const pick = [...needs].sort((a, b) => rank(a) - rank(b))
      .find((n) => ONE_TAP_CONNECT.has(n) && conns.get(n)?.configured === true);
    const conn = pick ? conns.get(pick) : undefined;
    if (conn) return toStarter(e, { id: conn.id, name: conn.name });
  }
  return null;
}
const rank = (id: string) => { const n = CONNECT_ORDER.indexOf(id); return n < 0 ? 99 : n; };

/**
 * The empty chat's four starters (deterministic; `seed` only rotates ties). Invariant: no starter whose app is not
 * connected unless it is connect-first (`connect` set), and at most one connect-first.
 */
export function pickStarters(i: PickInput, model?: Starter[]): Starter[] {
  const connected = new Set((i.connections ?? []).filter(isConnected).map((x) => x.id));
  const met = (e: CatalogStarter) => !e.needs?.length || (i.connections !== null && e.needs.some((n) => connected.has(n)));
  const wants = new Set<string>(i.interests);
  const matches = (e: CatalogStarter) => e.interests.some((x) => wants.has(x));
  const generalOrder = rotate(GENERAL_ORDER, i.seed).map((id) => byId.get(id)!);
  const out: Starter[] = [];
  const has = (key: string) => out.some((s) => s.key === key);
  const dupOut = (text: string) => out.some((s) => nearDuplicate(s.text, text) || nearDuplicate(s.label, text));
  const dupRecent = (text: string) => i.recent.some((r) => nearDuplicate(r, text));
  const attachTaken = () => out.some((s) => s.action === "attach");

  // Edu roles: the role's three curated tiles plus one general works-now tile.
  if (i.role === "student" || i.role === "teacher") {
    for (const e of STARTERS) if (e.role === i.role) out.push(toStarter(e));
    const extra = generalOrder.find((e) => e.action !== "attach" && !dupRecent(e.en.text)) ?? generalOrder[0]!;
    out.push(toStarter(extra));
    return out;
  }

  const cf = connectFirst(i, connected);
  const cap = cf ? 3 : 4;
  const anchored = () => out.some((s) => ANCHORS.has(s.key));
  const room = () => out.length < cap - (anchored() ? 0 : 1);

  for (const m of (model ?? []).slice(0, 3)) {
    if (!room()) break;
    if (m.uses && !connected.has(m.uses)) continue;
    if (!dupOut(m.text)) out.push(m);
  }
  const tryAdd = (e: CatalogStarter, opts: { recent?: boolean } = {}) => {
    if (!room() && !(ANCHORS.has(e.id) && !anchored() && out.length < cap)) return false;
    if (has(e.id) || !met(e) || e.role) return false;
    if (e.action === "attach" && attachTaken()) return false;
    if (dupOut(e.en.text) || (opts.recent !== false && dupRecent(e.en.text))) return false;
    out.push(toStarter(e));
    return true;
  };

  // 1. Connected apps the user cares about (any connected app when they named no interests), at most 2.
  let viaApps = 0;
  for (const e of STARTERS) {
    if (viaApps >= 2) break;
    if (e.role || !e.needs?.length || !met(e)) continue;
    if (wants.size && !matches(e)) continue;
    if (tryAdd(e)) viaApps++;
  }
  // 2. Works-now entries that match an interest. 3. General works-now entries.
  const worksNow = rotate(STARTERS.filter((e) => !e.role && !e.needs?.length && matches(e)), i.seed);
  for (const e of worksNow) tryAdd(e);
  for (const e of generalOrder) tryAdd(e);
  // Anchor: research or trip, even when a recent chat was about the same thing.
  if (!anchored()) for (const e of generalOrder) if (ANCHORS.has(e.id) && tryAdd(e, { recent: false })) break;
  // Still short (many recent near-duplicates): fill ignoring recent chats.
  for (const e of generalOrder) { if (out.length >= cap) break; tryAdd(e, { recent: false }); }

  if (cf) out.push(cf);
  return out;
}

// ── Model starters ───────────────────────────────────────────────────────────────────────────────────────────────

/** 8 hex chars of FNV-1a over the text (stable keys for model starters; not a security hash). */
export function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let k = 0; k < s.length; k++) { h ^= s.charCodeAt(k); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁦-⁩﻿]/g;
const clean = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").replace(CONTROL, "").replace(/\s+/g, " ").trim() : "");

/** A model reply's JSON value, tolerating ```json fences and prose around it (array or object). */
export function parseJsonValue(s: string): unknown {
  const body = s.replace(/```(?:json)?/gi, "");
  const a = body.indexOf("["), o = body.indexOf("{");
  const start = a >= 0 && (o < 0 || a < o) ? a : o;
  if (start < 0) throw new Error("no JSON in reply");
  const end = body.lastIndexOf(start === a ? "]" : "}");
  if (end <= start) throw new Error("no JSON in reply");
  return JSON.parse(body.slice(start, end + 1));
}

const ICONS = new Set<string>(STARTER_ICONS);

/**
 * Validates a model reply `[{title, prompt, icon, uses}]` (or `{starters: [...]}`): title 2–28 chars, prompt 30–180 chars
 * on one line without control/bidi characters and not starting with "[" (it can never pose as a control line), `uses`
 * null or a connected app (anything else drops the item), unknown icons become "search". Near-duplicates of recent
 * chats and of each other are dropped; at most 3. Never throws: a bad reply is [].
 */
export function parseModelStarters(text: string, connectedIds: string[], recent: string[]): Starter[] {
  let v: unknown;
  try { v = parseJsonValue(text); } catch { return []; }
  const items = Array.isArray(v) ? v : v && typeof v === "object" && Array.isArray((v as { starters?: unknown }).starters) ? (v as { starters: unknown[] }).starters : [];
  const ok = new Set(connectedIds);
  const out: Starter[] = [];
  for (const raw of items) {
    if (out.length >= 3) break;
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const label = clean(r.title), prompt = clean(r.prompt);
    if ([...label].length < 2 || [...label].length > 28) continue;
    if ([...prompt].length < 30 || [...prompt].length > 180 || prompt.startsWith("[")) continue;
    const uses = r.uses;
    if (uses !== null && uses !== undefined && !(typeof uses === "string" && ok.has(uses))) continue;
    if (recent.some((x) => nearDuplicate(x, prompt) || nearDuplicate(x, label))) continue;
    if (out.some((s) => nearDuplicate(s.text, prompt))) continue;
    const icon = typeof r.icon === "string" && ICONS.has(r.icon) ? (r.icon as StarterIcon) : "search";
    out.push({ key: `m:${shortHash(prompt)}`, icon, action: "send", label, text: prompt, ...(typeof uses === "string" ? { uses } : {}) });
  }
  return out;
}

// ── Connect-first follow-through ─────────────────────────────────────────────────────────────────────────────────

/** How long a connect-first tap stays armed: connecting later than this never sends anything by itself. */
export const CONNECT_PENDING_MS = 15 * 60_000;

/**
 * After a connect-first tap: "send" once the app is connected (no reconnect needed) while the chat is still empty and
 * nothing was sent; "drop" after 15 minutes, once the chat has content, or once sent; otherwise "wait".
 */
export function afterConnect(o: { conn?: { state: string; needsReconnect?: boolean }; startedAt: number; now: number; stillEmpty: boolean; sent: boolean }): "send" | "wait" | "drop" {
  if (o.now - o.startedAt >= CONNECT_PENDING_MS || !o.stillEmpty || o.sent) return "drop";
  if (o.conn && o.conn.state === "connected" && !o.conn.needsReconnect) return "send";
  return "wait";
}

/** Interest → the one-tap apps that make it work (onboarding "Connect your apps"; Google before Microsoft). */
export const INTEREST_APPS: Partial<Record<Interest, string[]>> = { email: ["google", "microsoft"], work: ["slack"], coding: ["github"] };
