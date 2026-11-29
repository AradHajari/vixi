// A local record of the approvals you answered, for the "What Vixi touched today" screen. Stored on this phone only.
// (Stored chat transcripts do not keep approval answers, so the app writes its own.) Commands are redacted and clipped.
import type { ApprovalChoice, ApprovalRequest } from "@hermes/client";
import { safeClip } from "./redact";

export interface ApprovalLogEntry {
  id: string;
  ts: number;
  sessionId: string | null;
  /** Plain-words description of what was asked ("Run a command"), or a clipped command. */
  summary: string;
  command: string;
  choice: ApprovalChoice;
}
export const LOG_MAX = 200;

export function entryFor(a: Pick<ApprovalRequest, "runId" | "requestId" | "command" | "description">, choice: ApprovalChoice, sessionId: string | null, now: number): ApprovalLogEntry {
  return {
    id: `${a.runId}:${a.requestId ?? ""}:${choice}`, ts: now, sessionId,
    summary: safeClip(a.description || a.command || "An action", 120), command: safeClip(a.command || "", 100), choice,
  };
}

/** Appends an entry (same run+request+choice twice is ignored) and keeps the newest LOG_MAX. */
export function append(log: ApprovalLogEntry[], e: ApprovalLogEntry): ApprovalLogEntry[] {
  if (log.some((x) => x.id === e.id)) return log;
  const next = [...log, e];
  return next.length > LOG_MAX ? next.slice(next.length - LOG_MAX) : next;
}

export const parseLog = (raw: unknown): ApprovalLogEntry[] =>
  Array.isArray(raw) ? raw.filter((x): x is ApprovalLogEntry => !!x && typeof x.id === "string" && typeof x.ts === "number" && typeof x.summary === "string" && typeof x.choice === "string") : [];

export const startOfDay = (now: number) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); };
export const clearLog = (): ApprovalLogEntry[] => [];
