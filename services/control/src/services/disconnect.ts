// The one way a connection ends: Disconnect, deleting its credential in Settings → Saved credentials, (minus the row
// teardown) account deletion. Its own file so services/connections.ts needn't import lib/auth or shopify/stores (a cycle).
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../context";
import { connections } from "../db/schema";
import { revokeDevice } from "../lib/auth";
import { writeAudit } from "./audit";
import { browserDevices, browserMatches, findDef, listConnections, pairedNodes, type RevokeOutcome, revokeCredential, setConnection, siteAccountItems } from "./connections";
import { disconnectAll } from "./shopify/stores";
import { releasePreviousBot } from "./telegram-manager";

/** Ends one connection: devices/stores it stands for, the credential at the provider (safely), the stored item, then the audit. */
export async function disconnectConnection(ctx: Ctx, userId: string, connectionId: string, actor: string): Promise<{ revoke: RevokeOutcome | null }> {
  const def = findDef(connectionId);
  if (def?.auth === "site_account") {
    // Its Saved site logins go; the Saved site logins card stays connected while other sites' logins remain.
    const all = await ctx.vault.list(userId);
    const mine = new Set((await siteAccountItems(ctx, userId, def, all)).map((i) => i.id));
    const rest = all.filter((i) => i.service === "site_logins" && !mine.has(i.id));
    for (const id of mine) await ctx.vault.delete(userId, id).catch(() => {});
    await setConnection(ctx, userId, "site_logins", rest.length ? { state: "connected", vaultItemId: rest[0]!.id } : { state: "not_connected", account: null, vaultItemId: null });
    await writeAudit(ctx.db, { userId, actor, action: "connection.disconnect", target: connectionId });
    await ctx.events.event(userId, "connection", (await listConnections(ctx, userId)).find((c) => c.id === connectionId));
    return { revoke: null };
  }
  if (def?.auth === "shop_install") {
    await disconnectAll(ctx, userId, actor);
    return { revoke: null };
  }
  // Disconnecting a browser revokes its paired devices; the extension sees 401/4003 and shows "Disconnected".
  if (def?.auth === "extension") for (const b of await browserDevices(ctx, userId)) if (browserMatches(connectionId, b.os)) await revokeDevice(ctx, b.id, "user_revoked");
  if (def?.auth === "node_pair") for (const n of await pairedNodes(ctx, userId)) await revokeDevice(ctx, n.id, "user_revoked");
  let revoke: RevokeOutcome | null = null;
  if (def?.auth === "oauth") {
    // Before setConnection: it deletes the vault item that holds the token.
    const [row] = await ctx.db.select({ vaultItemId: connections.vaultItemId, account: connections.account }).from(connections)
      .where(and(eq(connections.userId, userId), eq(connections.connectionId, connectionId)));
    revoke = await revokeCredential(ctx, { userId, connectionId, vaultItemId: row?.vaultItemId ?? null, account: row?.account ?? null });
  }
  // A managed Telegram bot gets a new token (the old one stops working) and leaves the user's bot map.
  if (def?.auth === "telegram_bot") await releasePreviousBot(ctx, userId);
  await setConnection(ctx, userId, connectionId, { state: "not_connected", account: null, vaultItemId: null });
  await writeAudit(ctx.db, { userId, actor, action: "connection.disconnect", target: connectionId, ...(revoke ? { meta: { revoke } } : {}) });
  return { revoke };
}
