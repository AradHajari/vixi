// "Activity today", Vixi's part: what Vixi did in your chats since midnight, read from today's chat transcripts and
// folded by the same summarizer as the phone's "What Vixi touched today" (@hermes/client summarizeToday), plus what it
// learned today (memoryToday). Reads only. Each part fails on its own: a chat that can't be read counts in `unread`,
// memory that can't be read is null; the account trail (activity-log.ts) is loaded separately.
import { isRunActive, localISODate, memoryToday, summarizeToday, type Connection, type HermesClient, type Session, type SessionMessage, type TodayChat, type TodaySummary } from "@hermes/client";
import { startOfDay } from "./activity-log";
import { fromHistory } from "./chat";

export const MAX_CHATS = 12;

export interface VixiToday {
  summary: TodaySummary;
  /** Facts remembered today, or null when memory couldn't be read. */
  memory: { learned: number; added: number } | null;
  /** Chats active today whose messages couldn't be read right now. */
  unread: number;
  /** Chats active today beyond the MAX_CHATS read here. */
  more: number;
}

const toMs = (v: unknown): number => {
  const ms = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? ms : 0;
};

/** Messages from today; older servers don't stamp messages, and then the whole chat counts (it was active today). */
export function todaysMessages(msgs: SessionMessage[], since: number): SessionMessage[] {
  return msgs.some((m) => toMs(m.timestamp) > 0) ? msgs.filter((m) => toMs(m.timestamp) >= since) : msgs;
}

type TodayClient = Pick<HermesClient, "sessions" | "messages" | "connections" | "memory">;

export async function loadVixiToday(client: TodayClient, now = Date.now()): Promise<VixiToday> {
  const since = startOfDay(now);
  const [sessions, connections, memory] = await Promise.all([
    client.sessions(50),
    client.connections().catch(() => [] as Connection[]),
    client.memory().then((m) => memoryToday(m.tree ?? [], localISODate(now)), () => null),
  ]);
  const active = sessions.filter((s: Session) => toMs(s.last_active) >= since).sort((a, b) => toMs(b.last_active) - toMs(a.last_active));
  const picked = active.slice(0, MAX_CHATS);
  const read = await Promise.allSettled(picked.map(async (s): Promise<TodayChat> => {
    const msgs = todaysMessages(await client.messages(s.id), since);
    return { sessionId: s.id, title: typeof s.title === "string" ? s.title : "", lastAt: toMs(s.last_active), calls: fromHistory(msgs, [], { running: isRunActive(s.run_state) }).flatMap((m) => m.tools ?? []) };
  }));
  const chats = read.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  return {
    summary: summarizeToday({ chats, log: [], connections, since }),
    memory,
    unread: read.length - chats.length,
    more: active.length - picked.length,
  };
}
