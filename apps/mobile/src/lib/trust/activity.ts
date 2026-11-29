// "What Vixi touched today" (pure): the shared summarizer from @hermes/client plus the phone's headline sentence.
// The folding logic lives in packages/client/src/today.ts so the web Activity page reads chats the same way.
import { summarizeToday as core, type ApprovalAnswer, type TodayChat, type TodaySummary as CoreSummary } from "@hermes/client";

export type { AppUse, ApprovalUse, ChatUse, FileUse, RevokeKind, TodayChat } from "@hermes/client";
export interface TodaySummary extends CoreSummary { headline: string }

/** Folds today's chats into the summary, with the phone's one-line headline. */
export function summarizeToday(input: { chats: TodayChat[]; log: ApprovalAnswer[]; connections: Parameters<typeof core>[0]["connections"]; since: number }): TodaySummary {
  const s = core(input);
  return {
    ...s,
    headline: s.empty ? "Vixi hasn't touched anything today." : headline({ apps: s.apps.length, files: s.filesRead.length, changed: s.filesChanged.length, commands: s.commands, approved: s.approvedCount }),
  };
}

const n = (k: number, one: string, many = one + "s") => `${k} ${k === 1 ? one : many}`;
/** "Today Vixi used 3 apps, read 2 files and ran 4 commands. You approved 1 action." */
export function headline(c: { apps: number; files: number; changed: number; commands: number; approved: number }): string {
  const parts: string[] = [];
  if (c.apps) parts.push(`used ${n(c.apps, "app or site", "apps and sites")}`);
  if (c.files) parts.push(`read ${n(c.files, "file")}`);
  if (c.changed) parts.push(`changed ${n(c.changed, "file")}`);
  if (c.commands) parts.push(`ran ${n(c.commands, "command")}`);
  const head = parts.length ? `Today Vixi ${parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1] : parts[0]}.` : "";
  const tail = c.approved ? `You approved ${n(c.approved, "action")}.` : "";
  return [head, tail].filter(Boolean).join(" ");
}
