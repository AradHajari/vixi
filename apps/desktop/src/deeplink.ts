/** `tavix://` and `vixi://` links (OS, second launch, tray) become either an auth return or a router path. */
export type DeepLink = { kind: "auth"; url: string } | { kind: "path"; path: string } | { kind: "pair" };

const SCHEMES = ["tavix:", "vixi:"];
const WS_ID = /^[A-Za-z0-9_-]{1,128}$/;
const ROUTES: Record<string, string> = {
  open: "/app", chat: "/app", connections: "/app/connections", devices: "/app/devices", computer: "/app/devices", payments: "/app/payments",
  billing: "/app/billing", settings: "/app/settings", memory: "/app/settings", activity: "/app/activity",
  calendar: "/app/calendar", today: "/app/tasks", tasks: "/app/tasks", agents: "/app/agents", automations: "/app/automations",
};

export function parseDeepLink(raw: string): DeepLink | null {
  if (typeof raw !== "string" || raw.length > 8192) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (!SCHEMES.includes(u.protocol)) return null;
  const name = (u.hostname || u.pathname.replace(/^\/+/, "").split("/")[0] || "").toLowerCase();
  if (name === "auth") {
    // Only the sign-in return is accepted, and only with one of the two parameters the server sends.
    if (!/^\/?callback\/?$/.test(u.pathname) && u.pathname !== "") return null;
    if (!u.searchParams.has("exchange") && !u.searchParams.has("error")) return null;
    return { kind: "auth", url: u.href };
  }
  if (name === "connect-computer") return { kind: "pair" };
  // vixi://w/<id> (also workspace/<id>) opens that Workspace's page; the id is checked so nothing else rides along.
  if (name === "w" || name === "workspace") {
    const id = (u.hostname ? u.pathname : u.pathname.replace(/^\/+[^/]+/, "")).replace(/^\/+|\/+$/g, "");
    return { kind: "path", path: WS_ID.test(id) ? `/app/w/${id}` : "/app" };
  }
  const base = ROUTES[name];
  if (!base) return null;
  // The website's "Connect automatically": only these two ids, and the app runs the login itself (nothing in the link is trusted as a credential).
  const auto = u.searchParams.get("auto");
  if (name === "connections" && (auto === "claude_code" || auto === "codex")) return { kind: "path", path: `/app/connections?auto=${auto}` };
  if (base !== "/app") return { kind: "path", path: base };
  const q = u.searchParams.get("q");
  const session = u.searchParams.get("session");
  const p = new URLSearchParams();
  // Text only ever pre-fills the composer (no send flag, no nonce): a link cannot make Vixi run a prompt.
  if (q && q.trim()) p.set("q", q.slice(0, 4000));
  if (session && /^[A-Za-z0-9_-]{1,128}$/.test(session)) p.set("s", session);
  const s = p.toString();
  return { kind: "path", path: s ? `/app?${s}` : "/app" };
}

/** Quick Ask: the native app injects a fresh nonce so the page sends the text (see apps/website logic.ts wantsSend); a link cannot. */
export function quickAskPath(text: string, nonce: string): string {
  const p = new URLSearchParams({ q: text.slice(0, 4000), send: "1", qn: nonce });
  return `/app?${p.toString()}`;
}

export function newNonce(rand: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  let s = "";
  for (const b of rand(24)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
