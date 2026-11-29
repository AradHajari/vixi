// Settles a browser sign-in against the server. The system sheet's result (success / dismiss / cancel) is only a hint:
// iOS reports "cancel" when the user finishes and taps Done, because the OAuth callback is an HTML page, not an app-scheme redirect.
// The server's connection state is the only truth. Pure (no React Native imports) so it is unit-tested.
import type { Connection } from "@hermes/client";

export type OAuthOutcome =
  | { kind: "connected"; connection: Connection }
  | { kind: "cancelled"; connection: Connection | null };

export interface SettleDeps {
  /** Fresh read of this connection (also writes it into the store). Null when it is not listed. */
  read(id: string): Promise<Connection | null>;
  cancel(id: string, flowId: string): Promise<unknown>;
  sleep(ms: number): Promise<void>;
}

/** Waits before each successive read. A finished sign-in can still have its callback in flight when the sheet closes. */
const GRACE_MS = [0, 700, 1500];
const GRACE_MS_SUCCESS = [0, 700, 1500, 3000];

const isConnected = (c: Connection | null | undefined) => !!c && c.state === "connected" && !c.needsReconnect;

export async function settleOAuth(
  deps: SettleDeps,
  p: { id: string; flowId?: string; browser: string },
): Promise<OAuthOutcome> {
  let last = null as Connection | null;
  let known = false; // at least one read succeeded
  for (const wait of p.browser === "success" ? GRACE_MS_SUCCESS : GRACE_MS) {
    if (wait > 0) await deps.sleep(wait);
    try { last = await deps.read(p.id); known = true; } catch { continue; }
    if (isConnected(last)) return { kind: "connected", connection: last! };
    // Anything but an in-flight flow is already final (never started, abandoned reconnect, old credential kept).
    // A permission upgrade still shows "connected" until its callback lands, so wait for needsReconnect to clear too.
    if (!(last?.state === "connecting" || (last?.state === "connected" && last.needsReconnect))) return { kind: "cancelled", connection: last };
  }
  // The window ended with the flow still open: abandon it. /cancel is state-guarded, so a callback that lands now is harmless.
  if (known && p.flowId && last?.state === "connecting") {
    await deps.cancel(p.id, p.flowId).catch(() => {});
    try { last = await deps.read(p.id); } catch { /* keep what we saw */ }
    if (isConnected(last)) return { kind: "connected", connection: last! };
  }
  return { kind: "cancelled", connection: last };
}
