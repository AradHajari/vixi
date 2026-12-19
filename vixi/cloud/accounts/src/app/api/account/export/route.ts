import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { auditEvent, instance, pushDevice, storeSubscription, subscription } from "@/db/schema/app";
import { account, passkey, session, user } from "@/db/schema/auth";
import { handler, requireUser } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Everything the accounts service stores about the caller, as JSON. Secrets (password hashes,
 * OAuth tokens, session tokens, passkey public keys, model keys) are left out. The agent's own
 * data (chats, memory, files) lives in the agent and is exported from there.
 */
export const GET = handler(async (req: Request) => {
  const u = await requireUser(req);
  const db = getDb();
  const [profile] = await db.select().from(user).where(eq(user.id, u.id));
  const accounts = await db
    .select({ providerId: account.providerId, createdAt: account.createdAt })
    .from(account)
    .where(eq(account.userId, u.id));
  const sessions = await db
    .select({ createdAt: session.createdAt, expiresAt: session.expiresAt, ipAddress: session.ipAddress, userAgent: session.userAgent })
    .from(session)
    .where(eq(session.userId, u.id));
  const passkeys = await db
    .select({ name: passkey.name, deviceType: passkey.deviceType, createdAt: passkey.createdAt })
    .from(passkey)
    .where(eq(passkey.userId, u.id));
  const subs = await db
    .select({
      plan: subscription.plan,
      interval: subscription.interval,
      status: subscription.status,
      currentPeriodEnd: subscription.currentPeriodEnd,
      createdAt: subscription.createdAt,
    })
    .from(subscription)
    .where(eq(subscription.userId, u.id));
  const storeSubs = await db
    .select({
      store: storeSubscription.store,
      productId: storeSubscription.productId,
      plan: storeSubscription.plan,
      interval: storeSubscription.interval,
      status: storeSubscription.status,
      expiresAt: storeSubscription.expiresAt,
      createdAt: storeSubscription.createdAt,
    })
    .from(storeSubscription)
    .where(eq(storeSubscription.userId, u.id));
  const devices = await db
    .select({ platform: pushDevice.platform, deviceName: pushDevice.deviceName, createdAt: pushDevice.createdAt })
    .from(pushDevice)
    .where(eq(pushDevice.userId, u.id));
  const agent = await db
    .select({ slug: instance.slug, plan: instance.plan, status: instance.status, createdAt: instance.createdAt })
    .from(instance)
    .where(eq(instance.userId, u.id));
  const activity = await db
    .select({ action: auditEvent.action, data: auditEvent.data, createdAt: auditEvent.createdAt })
    .from(auditEvent)
    .where(eq(auditEvent.userId, u.id))
    .orderBy(desc(auditEvent.createdAt))
    .limit(1000);
  const body = {
    exportedAt: new Date().toISOString(),
    profile: profile && {
      id: profile.id,
      name: profile.name,
      email: profile.email,
      emailVerified: profile.emailVerified,
      createdAt: profile.createdAt,
    },
    signInMethods: accounts,
    sessions,
    passkeys,
    subscriptions: subs,
    storeSubscriptions: storeSubs,
    pushDevices: devices,
    agent: agent[0] ?? null,
    activity,
  };
  const date = new Date().toISOString().slice(0, 10);
  return new Response(JSON.stringify(body, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="vixi-account-${date}.json"`,
      "Cache-Control": "no-store",
    },
  });
});
