// Wires the app-level flusher: runs on start, when the connection returns, when the app comes to the foreground,
// after sign-in, and on a slow timer while something is waiting (backoff expiry).
import { AppState } from "react-native";
import { contentText } from "../turns";
import { toMs } from "../format";
import { hermes } from "../hermes";
import { thinkingOnce, withThinking } from "../thinkingPref";
import { getState, refreshSessions } from "../store";
import { isOnline, markOffline, markOnline, subscribeOnline } from "./netState";
import { flushOutbox, type FlushDeps } from "./flusher";
import { outbox, isChatMounted } from "./outboxStore";

function titleFrom(text: string) {
  const t = text.replace(/^\[voice\]\s*/i, "").replace(/\s+/g, " ").trim();
  return t.length > 48 ? t.slice(0, 47) + "…" : t || "New chat";
}

const deps: FlushDeps = {
  now: Date.now,
  online: isOnline,
  signedIn: () => getState().signedIn,
  queue: outbox.all,
  mounted: isChatMounted,
  claim: (id) => outbox.claim(id),
  complete: outbox.complete,
  release: outbox.release,
  rebind: outbox.rebind,
  createSession: async (title) => {
    const s = await hermes.createSession(title).catch((e) => { if ((e as { status?: number }).status && (e as { status: number }).status < 500) return hermes.createSession(); throw e; });
    return s.id;
  },
  userMessages: async (sid) => (await hermes.messages(sid)).filter((m) => m.role === "user").map((m) => ({ role: "user", text: contentText(m.content), at: toMs(m.timestamp) })),
  chat: async (sid, e, onEvent) => {
    // Keep a Think level the entry already carries; otherwise use the stored choice, like a live send.
    const metadata = e.metadata && "thinking" in e.metadata ? e.metadata : withThinking(e.metadata, await thinkingOnce());
    await hermes.chat(sid, e.text, () => onEvent(), undefined, e.files?.map((f) => f.id), metadata, { idempotencyKey: e.id });
  },
  markOffline, markOnline,
  onSent: () => void refreshSessions(),
  title: titleFrom,
};

export const flushNow = () => flushOutbox(deps).catch(() => 0);

export function startOutboxFlusher(): () => void {
  let stopped = false;
  const run = () => { if (!stopped) void flushNow(); };
  const unOnline = subscribeOnline(() => { if (isOnline()) { outbox.wake(); run(); } });
  const app = AppState.addEventListener("change", (s) => { if (s === "active") { outbox.wake(); run(); } });
  // Backoff expiry and sign-in: cheap check every few seconds (does nothing when the queue is empty).
  const timer = setInterval(() => { if (outbox.all().length && AppState.currentState === "active") run(); }, 4000);
  run();
  return () => { stopped = true; unOnline(); app.remove(); clearInterval(timer); };
}
