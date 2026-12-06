// Connect card (docs/qa/2026-10-29/fixes/connect-card-in-chat.md): any tool result may carry
// `"connect": {id, name, need, reason, access?}` (the `connectors(action="connect")` tool and `connected_api` on
// not_connected, 401 and missing-permission errors). `access` (need "permission"): one capability to allow on a connected
// account (least privilege, connections-scopes-telegram.md); the card says Allow and asks the provider for just that. Every client draws a Connect card after that tool row, runs the same connect flow
// as the Connections tab, and once the connection is live sends one continuation turn (`connectLineText`) that the
// plugin's pre_llm_call turns into "continue the task". python/hermes_cloud/hermes_cloud/hermes_plugin/connectors.py
// mirrors the line format (CONNECT_LINE_RE).
import connectionsJson from "../connections.json" with { type: "json" };
import { parseUiAction } from "./genui.ts";

export type ConnectNeed = "connect" | "reconnect" | "permission";
export interface ConnectAsk { id: string; name: string; need: ConnectNeed; reason?: string; access?: string }
export const CONNECT_KEY = "connect";
export const CONNECT_REASON_MAX = 140;
/** A card older than this offers [Continue] instead of resuming the task by itself. */
export const CONNECT_AUTO_MS = 30 * 60 * 1000;

const DEFS = connectionsJson as Array<{ id: string; name: string; access?: Array<{ id: string }> }>;
const KNOWN = new Map(DEFS.map((c) => [c.id, c.name]));
const CAPS = new Map(DEFS.map((c) => [c.id, new Set((c.access ?? []).map((a) => a.id))]));
const NEEDS: readonly ConnectNeed[] = ["connect", "reconnect", "permission"];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/**
 * One line of plain text: no quotes, brackets or line breaks (they would break the continuation line), cut at `max`
 * code points (the plugin cuts by code points too, so an emoji never splits or makes the two sides disagree).
 */
const plain = (s: string, max: number) => Array.from(s.replace(/[\r\n\t"[\]]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, max).join("").trim();

/** The ask in a tool result (`result.json.connect`), validated (a long reason is cut, not refused); null otherwise. */
export function connectAskOf(json: unknown): ConnectAsk | null {
  const a = isObj(json) ? json[CONNECT_KEY] : null;
  if (!isObj(a) || typeof a.id !== "string" || !KNOWN.has(a.id)) return null;
  if (a.reason !== undefined && a.reason !== null && typeof a.reason !== "string") return null;
  const need: ConnectNeed = NEEDS.includes(a.need as ConnectNeed) ? (a.need as ConnectNeed) : "connect";
  const name = typeof a.name === "string" && a.name.trim() ? plain(a.name, 60) : KNOWN.get(a.id)!;
  const reason = typeof a.reason === "string" ? plain(a.reason, CONNECT_REASON_MAX) : "";
  // An unknown capability is dropped (the card falls back to a plain Allow more access / Reconnect).
  const access = need === "permission" && typeof a.access === "string" && CAPS.get(a.id)?.has(a.access) ? a.access : null;
  return { id: a.id, name, need, ...(reason ? { reason } : {}), ...(access ? { access } : {}) };
}

/** The continuation turn a card sends once the connection is live: `[connection google] connected Google as a@b.com`. */
export function connectLineText(a: { id: string; name: string; account?: string | null }): string {
  const name = plain(a.name, 60) || a.id;
  const account = a.account ? plain(a.account, 120) : "";
  return `[connection ${a.id}] connected ${name}${account ? ` as ${account}` : ""}`;
}
const LINE_RE = /^\[connection ([a-z0-9_]{1,40})\] connected (.{1,60}?)(?: as (.{1,120}))?\s*$/;
export function parseConnectLine(text: string): { id: string; name: string; account: string | null } | null {
  const m = LINE_RE.exec(text.trim());
  return m ? { id: m[1]!, name: m[2]!, account: m[3] ?? null } : null;
}
/** A turn a card sent for the user (a live-card tap or a connection line): shown as a chip, not a bubble. */
export const isControlLine = (text: string): boolean => !!parseUiAction(text) || !!parseConnectLine(text);

/**
 * Whether a card sends the continuation turn by itself ("send"), offers a [Continue] button ("offer") or does nothing.
 * Only the newest card for that app, on the last assistant turn, with nothing typed after it, while the chat is idle.
 * `sawOff` false (the card never saw the connection off, or missing a permission, nor ran its own sign-in) offers
 * instead of sending: a list that already said "connected" when the call failed would otherwise loop card → retry → card.
 */
export function shouldContinue(o: {
  connected: boolean; missingScopes: number; latest: boolean; turnIsLast: boolean;
  laterUserTurn: boolean; busy: boolean; calledAt: number | null; now: number; alreadySent: boolean; sawOff?: boolean;
}): "send" | "offer" | "none" {
  if (!o.connected || o.missingScopes > 0 || o.alreadySent || !o.latest || !o.turnIsLast || o.laterUserTurn || o.busy) return "none";
  if (o.calledAt === null || o.now - o.calledAt >= CONNECT_AUTO_MS || o.sawOff === false) return "offer";
  return "send";
}

/** Clock skew allowed between a tool call's time (`calledAt`) and this device's record of a connection change. */
export const CONNECT_SKEW_MS = 5000;

/**
 * Whether the card has seen its connection change since the call that asked for it: it saw the connection off
 * (not connected, expired, missing a permission, connecting), or a sign-in for it landed after `calledAt`.
 */
export function connectRenewed(o: { sawOff: boolean; changedAt: number | null; calledAt: number | null }): boolean {
  return o.sawOff || (o.changedAt !== null && o.calledAt !== null && o.changedAt > o.calledAt - CONNECT_SKEW_MS);
}

/**
 * Whether a card shows its connection as done. A "connect" ask: the list says connected with every permission. A
 * "reconnect" or "permission" ask came from a call the provider refused while control's list can still say connected
 * (a Microsoft 403 or a scope control never recorded), so the list alone proves nothing: the card must also have seen
 * the connection change (connectRenewed). Until then it keeps the Reconnect / Allow more access button.
 */
export function connectIsLive(o: {
  need: ConnectNeed; connected: boolean; missingScopes: number; sawOff: boolean; changedAt: number | null; calledAt: number | null;
}): boolean {
  if (!o.connected || o.missingScopes > 0) return false;
  return o.need === "connect" || connectRenewed(o);
}

/** Storage keys of a card's "send once" and "saw it off" marks (web localStorage, Expo AsyncStorage). */
export const connectContinuedKey = (callKey: string) => `vixi:connect-continued:${callKey}`;
export const connectSawOffKey = (callKey: string) => `vixi:connect-off:${callKey}`;
