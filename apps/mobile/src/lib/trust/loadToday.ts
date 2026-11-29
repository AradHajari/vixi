// Gathers today's data for "What Vixi touched today": the chats active since midnight (their tool calls), your approval
// answers kept on this phone, and your connected apps. Reads only; nothing leaves the phone.
import type { Connection } from "@hermes/client";
import { toMs } from "../format";
import { hermes } from "../hermes";
import { getState } from "../store";
import { isRunning } from "../liveSessions";
import { messagesToTurns } from "../turns";
import { summarizeToday, type TodayChat, type TodaySummary } from "./activity";
import { getApprovalLog, loadTrustStores } from "./outboxStore";
import { startOfDay } from "./trustLog";

const MAX_CHATS = 12;

export async function loadToday(now = Date.now()): Promise<TodaySummary> {
  await loadTrustStores();
  const since = startOfDay(now);
  const sessions = getState().sessions.filter((s) => toMs(s.last_active) >= since).slice(0, MAX_CHATS);
  const [connections, chats] = await Promise.all([
    (getState().connections ? Promise.resolve(getState().connections as Connection[]) : hermes.connections()).catch(() => [] as Connection[]),
    Promise.all(sessions.map(async (s): Promise<TodayChat | null> => {
      try {
        // With the run outcomes: a call killed by Stop is a stopped step, not a finished one.
        const { messages: msgs, runs } = await hermes.history(s.id);
        // Older servers may not stamp messages: then the whole chat counts (it was active today).
        const stamped = msgs.some((m) => toMs(m.timestamp) > 0);
        const today = stamped ? msgs.filter((m) => toMs(m.timestamp) >= since) : msgs;
        return { sessionId: s.id, title: s.title ?? "Chat", calls: messagesToTurns(today, runs, { running: isRunning(s) }).flatMap((t) => t.steps) };
      } catch { return null; }
    })),
  ]);
  return summarizeToday({ chats: chats.filter((c): c is TodayChat => !!c), log: getApprovalLog(), connections, since });
}
