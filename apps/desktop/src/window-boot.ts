/**
 * How a chat window knows what to show. The shell opens a secondary window at `index.html?win=win-3&sb=0&chat=<id>&helper=<run>:<member>`
 * (Rust `windows.rs build_chat_window`); this turns that into the router path (`/app?s=<id>&helper=…`) before the app mounts.
 * The first window has no `win` and keeps the normal start.
 */
export interface WindowBoot {
  label: string;
  secondary: boolean;
  /** Sidebar open at start (secondary windows: false unless restored open); null = the saved preference. */
  sidebar: boolean | null;
  /** Where the router starts, or null to keep the default. */
  path: string | null;
}

const LABEL = /^win-\d{1,6}$/;

export function parseWindowBoot(search: string): WindowBoot {
  const q = new URLSearchParams(search);
  const label = q.get("win") ?? "";
  if (!LABEL.test(label)) return { label: "main", secondary: false, sidebar: null, path: null };
  const chat = q.get("chat");
  const helper = q.get("helper");
  const sb = q.get("sb");
  const p = new URLSearchParams();
  if (chat && chat.length < 200) p.set("s", chat);
  if (chat && helper && helper.length < 200) p.set("helper", helper);
  const qs = p.toString();
  return { label, secondary: true, sidebar: sb === "1" ? true : sb === "0" ? false : null, path: `/app${qs ? `?${qs}` : ""}` };
}

/** The Rust list `[{chat,label}]` as chat key → window label. */
export function toOpenMap(list: unknown): ReadonlyMap<string, string> {
  const m = new Map<string, string>();
  if (!Array.isArray(list)) return m;
  for (const e of list) if (e && typeof e.chat === "string" && typeof e.label === "string") m.set(e.chat, e.label);
  return m;
}
