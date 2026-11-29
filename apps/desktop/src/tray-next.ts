/**
 * Keeps the tray's "Next: 10:30 Standup · Join" row current (Rust command `set_tray_next`, src-tauri/src/tray.rs).
 * Polls the next 24 h of events every 5 min, on window focus, and when the page dispatches `vixi:calendar-changed`
 * (the shared UI can fire it on the realtime `calendar.changed`). Signed out → the row is cleared.
 */
import type { EventDto, HermesClient } from "@hermes/client";
import type { Ipc } from "./ipc";

export const TRAY_NEXT_EVENT = "vixi:calendar-changed";
const POLL_MS = 5 * 60_000;

/** The next timed, not cancelled, not declined event that has not ended yet (an event in progress counts). */
export function pickNext(events: readonly EventDto[], now: Date): EventDto | null {
  let best: EventDto | null = null;
  for (const e of events) {
    if (e.allDay || e.status === "cancelled" || e.myResponse === "declined") continue;
    const end = Date.parse(e.end);
    if (!(end > +now)) continue;
    if (!best || Date.parse(e.start) < Date.parse(best.start)) best = e;
  }
  return best;
}

/** "10:30 Standup" in the computer's locale and time zone. */
export function trayTitle(e: Pick<EventDto, "start" | "title">, locale?: string): string {
  const t = new Date(e.start).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  return `${t} ${e.title || "(no title)"}`.slice(0, 80);
}

/** Starts the loop; returns a stop function. */
export function startTrayNext(ipc: Ipc, getClient: () => Promise<HermesClient>, now: () => Date = () => new Date()): () => void {
  let last = "";
  let stopped = false;
  const push = (title: string | null, url: string | null) => {
    const key = `${title}\u0000${url}`;
    if (key === last) return;
    last = key;
    void ipc.invoke("set_tray_next", { title, url }).catch(() => undefined);
  };
  const tick = async () => {
    try {
      const c = await getClient();
      if (stopped) return;
      if (!c.signedIn) { push(null, null); return; }
      const from = now();
      const { events } = await c.time.events({ from: from.toISOString(), to: new Date(+from + 24 * 3_600_000).toISOString() });
      if (stopped) return;
      const e = pickNext(events, from);
      push(e ? trayTitle(e) : null, e?.conferenceUrl ?? null);
    } catch { /* offline or the calendar API is not deployed yet: keep the last row */ }
  };
  void tick();
  const t = setInterval(() => void tick(), POLL_MS);
  const onFocus = () => void tick();
  window.addEventListener("focus", onFocus);
  window.addEventListener(TRAY_NEXT_EVENT, onFocus);
  return () => { stopped = true; clearInterval(t); window.removeEventListener("focus", onFocus); window.removeEventListener(TRAY_NEXT_EVENT, onFocus); };
}
