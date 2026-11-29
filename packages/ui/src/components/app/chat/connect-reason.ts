// What a Reconnect card says under its title (connect-card.tsx). A browser extension or a paired computer that is offline
// says why in the ask's reason ("Chrome on Mac is paired, but its Vixi extension is offline right now.") when the model
// wrote one; with none, the card says what is true of a live link ("Chrome isn't connected right now...") and never
// "sign-in expired", which is wrong for an extension or a computer (a re-installed extension is a brand-new browser
// device, the old one just stays offline). Only an account sign-in that needs attention says its sign-in expired.
import type { AuthKind } from "@hermes/protocol";

/** True for connections whose Reconnect is about a live link (extension, paired computer), not an account sign-in. */
export function isLinkReconnect(kind: AuthKind | undefined, id: string): boolean {
  return kind ? kind === "extension" || kind === "node_pair" : /^(chrome|safari)$/.test(id);
}

/** A browser extension (Chrome, Safari) rather than a paired computer. */
export const isBrowserLink = (kind: AuthKind | undefined, id: string): boolean => kind ? kind === "extension" : /^(chrome|safari)$/.test(id);

export interface ReconnectCopy {
  /** Account sign-in needs attention. */
  expired: string;
  /** Extension link is down: already says the name and what to do. */
  browser: string;
  /** Paired computer link is down. */
  computer: string;
}

export function reconnectSub(kind: AuthKind | undefined, id: string, reason: string | null | undefined, copy: ReconnectCopy): string {
  if (!isLinkReconnect(kind, id)) return copy.expired;
  if (reason?.trim()) return reason;
  return isBrowserLink(kind, id) ? copy.browser : copy.computer;
}
