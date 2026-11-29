// Connections hub model (HANDOFF B10). Same cards/states as web, from packages/protocol/connections.json.
import { CONNECTIONS, type BrowserPresence, type Connection, type ConnectionDef } from "@hermes/protocol";

export interface Card {
  id: string;
  name: string;
  icon: string;
  kind: Connection["kind"];
  state: Connection["state"];
  account?: string | null;
  unlocks: string[];
  configured: boolean;
  fields?: ConnectionDef["fields"];
  /** Shopify only: the store install lacks permissions this version needs. OAuth apps add access when needed instead. */
  needsReconnect?: boolean;
  /** What Vixi may do in this account (least privilege: writes are allowed one at a time, when first needed). */
  access?: Connection["access"];
  /** The user turned some read access off at consent (neutral, never a warning). */
  limited?: boolean;
  /** Paired browsers (Chrome / Safari extension) with their own online state and last-seen time (S9). */
  browsers?: BrowserPresence[];
}

/**
 * S9 (owner PDF p2-3): a browser pairing that exists but whose extension has not been online (removed, signed out, Chrome
 * closed for days) must not read "Connected". True when paired, the server sent its list, and none of its browsers is online.
 * Mirrors packages/ui `browserPresence().stale` (the web Connections row and BrowserDialog).
 */
export const browserOffline = (c: Pick<Card, "kind" | "state" | "browsers">): boolean =>
  c.kind === "extension" && c.state === "connected" && !!c.browsers?.length && !c.browsers.some((b) => b.online);

/** Server list wins; definitions fill gaps (icon, unlocks, fields) and keep the shared order. */
export function mergeConnections(server: Connection[] | null | undefined, defs: ConnectionDef[] = CONNECTIONS): Card[] {
  const byId = new Map((server ?? []).map((c) => [c.id, c]));
  const cards: Card[] = defs.map((d) => {
    const s = byId.get(d.id);
    byId.delete(d.id);
    return {
      id: d.id, name: s?.name ?? d.name, icon: s?.icon ?? d.icon, kind: s?.kind ?? d.auth,
      state: s?.state ?? "not_connected", account: s?.account ?? null,
      unlocks: s?.unlocks?.length ? s.unlocks : d.unlocks,
      // Without a server answer we cannot know; treat as unavailable rather than letting the user tap into an error.
      configured: s ? s.configured : false,
      fields: s?.fields ?? d.fields,
      ...(s?.needsReconnect && (s.kind ?? d.auth) === "shop_install" ? { needsReconnect: true } : {}),
      ...(s?.access?.length ? { access: s.access } : {}),
      ...(s?.limited ? { limited: true } : {}),
      ...(s?.browsers?.length ? { browsers: s.browsers } : {}),
    };
  });
  for (const s of byId.values()) cards.push({ ...s, fields: s.fields, account: s.account ?? null });
  return cards;
}

export type CardAction = "connect" | "reconnect" | "grant" | "disconnect" | "request" | "none";
export function cardView(c: Card): { label: string; tone: "dim" | "ok" | "warn" | "busy"; action: CardAction; disabled: boolean } {
  if (!c.configured && c.state !== "connected") return { label: "Coming soon", tone: "dim", action: "request", disabled: true }; // UX-CONN-8: honest, with a Request button (the connector request hub)
  if (browserOffline(c)) return { label: "Offline", tone: "warn", action: "reconnect", disabled: false }; // S9: paired, but the extension is not linked right now
  switch (c.state) {
    case "connected":
      // Shopify only: the store install needs permissions a newer version uses.
      if (c.needsReconnect && c.kind === "shop_install") return { label: "Needs new permissions", tone: "warn", action: "grant", disabled: false };
      // Some read access was turned off at consent: the user's choice, so neutral.
      if (c.limited) return { label: c.account ? `${c.account} · some access off` : "Connected · some access off", tone: "dim", action: "disconnect", disabled: false };
      return { label: c.account ? `Connected as ${c.account}` : "Connected", tone: "ok", action: "disconnect", disabled: false };
    // Only an older server stores "connecting" (a flow another device or an abandoned sign-in started): tapping starts a fresh one.
    case "connecting": return { label: "Connecting…", tone: "busy", action: "connect", disabled: false };
    case "needs_attention": return { label: "Needs attention", tone: "warn", action: "reconnect", disabled: false };
    default:
      if (c.kind === "device_only") return { label: "On this device", tone: "dim", action: "connect", disabled: false };
      return { label: "Not connected", tone: "dim", action: "connect", disabled: false };
  }
}

export const attentionCount = (cards: Card[]) => cards.filter((c) => c.state === "needs_attention" || browserOffline(c)).length;

export { accessLabel, accessPhrase } from "./accessStrings";

/**
 * A Connect link (sent on Telegram/WhatsApp or in an email: `https://<web>/app/connections?connect=<id>`, or
 * `tavix://connections?connect=<id>`) -> the Connections tab with that card highlighted. Null for any other link.
 */
export function connectPathFor(url: string): string | null {
  const m = /^(?:(?:tavix|hermes):\/\/\/?|https:\/\/[^/]+\/(?:app\/)?|\/(?:app\/)?)connections\/?\?(?:[^#]*&)?connect=([a-z0-9_]{1,40})(?:[&#]|$)/i.exec(url);
  return m ? `/(tabs)/connections?focus=${m[1]!.toLowerCase()}` : null;
}
