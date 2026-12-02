// Self-hosted servers (SELF_HOSTED=true): first-run setup, who may create an account, and the owner's settings. The state
// is the one row in `self_hosted`. The model keys are in llm-providers.ts.
import type { LlmProviderInput, RegistrationMode, SelfHostedSettings, SelfHostedSettingsPatch, SelfHostedUser } from "@hermes/protocol";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import type { Db } from "../db";
import { invites, selfHostedServer, users } from "../db/schema";
import { safeEqual, sha256 } from "../lib/crypto";
import { forbidden, HttpError } from "../lib/errors";
import { DELETED_DOMAIN } from "../lib/auth";
import { writeAudit } from "./audit";
import { applyLlm, type LlmState, llmStatus, mergeLlm } from "./llm-providers";

type Read = Pick<Db, "select">;
export type ServerRow = typeof selfHostedServer.$inferSelect;

export async function serverRow(db: Read): Promise<ServerRow | null> {
  const [row] = await db.select().from(selfHostedServer);
  return row ?? null;
}

/** People with an account. A deleted account leaves a tombstone row (account-deletion.ts), which nobody can sign in to. */
const livePerson = and(eq(users.kind, "person"), sql`${users.email} not like ${`%@${DELETED_DOMAIN}`}`);
async function anyPerson(db: Read): Promise<boolean> {
  return (await db.select({ id: users.id }).from(users).where(livePerson).limit(1)).length > 0;
}

/** Discovery and /v1/config. A server with accounts but no owner row (SELF_HOSTED turned on over an existing database) is
 *  not open for setup and takes no sign-ups. */
export async function serverInfo(ctx: Pick<Ctx, "db" | "env">): Promise<{ edition: "cloud" | "self-hosted"; registrationMode: RegistrationMode; needsSetup: boolean }> {
  if (!ctx.env.SELF_HOSTED) return { edition: "cloud", registrationMode: "open", needsSetup: false };
  const row = await serverRow(ctx.db);
  return { edition: "self-hosted", registrationMode: row?.registrationMode ?? "single-user", needsSetup: !row && !(await anyPerson(ctx.db)) };
}

/** The public addresses clients use. The edge one is a WebSocket address (`/v1/config.edgeUrl` keeps its http form). */
export function endpoints(env: Ctx["env"]) {
  const trim = (u: string) => u.replace(/\/$/, "");
  return { apiUrl: trim(env.HERMES_API_URL), edgeUrl: trim(env.HERMES_EDGE_URL).replace(/^http/, "ws"), webUrl: trim(env.HERMES_WEB_URL) };
}

/**
 * Every path that creates a person's account goes through this (routes/auth.ts createUser: password, emailed code and
 * Google; SSO and SCIM are not served self-hosted). Only the first-run setup skips it. `proven` = the person just proved
 * they own the address.
 */
export async function assertMayRegister(ctx: Ctx, email: string, proven: boolean, db: Read = ctx.db): Promise<void> {
  if (!ctx.env.SELF_HOSTED) return;
  const row = await serverRow(db);
  if (row?.registrationMode === "open") return;
  if (row?.registrationMode !== "invite-only") throw new HttpError(403, "registration_closed", "This server isn't accepting new accounts.");
  // Only the server owner's invites count: any member can create an organization and invite people to it.
  const [invite] = await db.select({ id: invites.id }).from(invites).where(and(
    sql`lower(${invites.email}) = ${email}`, eq(invites.invitedBy, row.ownerId), isNull(invites.acceptedAt), gt(invites.expiresAt, new Date(ctx.clock.now())),
  )).limit(1);
  if (!invite) throw new HttpError(403, "registration_closed", "You need an invite from the owner of this server to create an account.");
  // A password sign-up proves nothing about the address, so anyone who knows an invited one could take it. Without mail
  // delivery no proof is possible, and the address alone decides.
  if (!proven && ctx.email.name !== "log") throw new HttpError(403, "registration_closed", "Use an emailed code to accept your invite. You can set a password after that.");
}

/** Setup, sign-ups and the owner's departure take turns: none of them may act on what another is about to change. */
export const lockSetup = (tx: Pick<Db, "execute">) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('vixi-self-hosted-setup', 0))`);

/** Constant time whatever the lengths (both sides are hashed). False when the server has no SETUP_TOKEN. */
export const setupTokenOk = (env: Ctx["env"], given: string) => !!env.SETUP_TOKEN && safeEqual(sha256(given), sha256(env.SETUP_TOKEN));

/**
 * Creates the owner's account and the server row, once: the advisory lock makes two racing calls take turns, and the
 * second one finds the first one's account. Nothing else can create an account before this commits (assertMayRegister).
 */
export async function createOwner(ctx: Ctx, o: { email: string; name: string; passwordHash: string; registrationMode: RegistrationMode; llm?: LlmProviderInput }) {
  const at = new Date(ctx.clock.now());
  const llm = o.llm ? mergeLlm(ctx, { providers: {}, chatProvider: null }, o.llm) : { providers: {}, chatProvider: null };
  return ctx.db.transaction(async (tx) => {
    await lockSetup(tx);
    if ((await serverRow(tx)) || (await anyPerson(tx))) throw new HttpError(409, "setup_complete", "This server is already set up. Sign in instead.");
    const [u] = await tx.insert(users).values({ email: o.email, name: o.name, passwordHash: o.passwordHash, role: "user", createdAt: at }).returning();
    await tx.insert(selfHostedServer).values({ ownerId: u!.id, registrationMode: o.registrationMode, llm: llm.providers, chatProvider: llm.chatProvider, updatedAt: at });
    await writeAudit(tx, { userId: u!.id, actor: "user", action: "server.setup", meta: { registrationMode: o.registrationMode, provider: o.llm?.provider ?? null } });
    return u!;
  });
}

export async function isServerOwner(ctx: Ctx, userId: string): Promise<boolean> {
  return ctx.env.SELF_HOSTED && (await serverRow(ctx.db))?.ownerId === userId;
}

export async function requireOwner(ctx: Ctx, userId: string): Promise<ServerRow> {
  const row = await serverRow(ctx.db);
  if (!row || row.ownerId !== userId) throw forbidden("Only the owner of this server can do this.");
  return row;
}

export const settingsOf = (ctx: Ctx, row: ServerRow): SelfHostedSettings => ({ registrationMode: row.registrationMode, llm: llmStatus(ctx, stateOf(row)) });
export const stateOf = (row: ServerRow | null): LlmState => ({ providers: row?.llm ?? {}, chatProvider: row?.chatProvider ?? null });

export async function patchSettings(ctx: Ctx, userId: string, b: SelfHostedSettingsPatch): Promise<SelfHostedSettings> {
  const saved = await ctx.db.transaction(async (tx) => {
    const [row] = await tx.select().from(selfHostedServer).for("update");
    if (!row || row.ownerId !== userId) throw forbidden("Only the owner of this server can do this.");
    const llm = b.llm ? mergeLlm(ctx, stateOf(row), b.llm) : stateOf(row);
    const [r] = await tx.update(selfHostedServer).set({
      registrationMode: b.registrationMode ?? row.registrationMode, llm: llm.providers, chatProvider: llm.chatProvider, updatedAt: new Date(ctx.clock.now()),
    }).returning();
    await writeAudit(tx, { userId, actor: "user", action: "server.settings", meta: { registrationMode: b.registrationMode ?? null, provider: b.llm?.provider ?? null } });
    return r!;
  });
  if (b.llm) await applyServerLlm(ctx);
  return settingsOf(ctx, saved);
}

/** Brings the model proxy to the saved state. Takes turns across control replicas and reads the row inside the lock, so
 *  an older state never overwrites a newer one. */
export async function applyServerLlm(ctx: Ctx): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('vixi-self-hosted-llm', 0))`);
    await applyLlm(ctx, stateOf(await serverRow(tx)));
  });
}

/** At boot and after setup: the proxy may still be starting, so retry until it takes the models. Returns a stop function. */
export function applyServerLlmInBackground(ctx: Ctx): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const run = (attempt: number) => {
    applyServerLlm(ctx).catch((err) => {
      if (stopped) return;
      ctx.log.warn({ err: String(err), attempt }, "model providers not applied yet; retrying");
      timer = setTimeout(run, Math.min(60_000, 2000 * 2 ** attempt), Math.min(attempt + 1, 5));
      timer.unref();
    });
  };
  run(0);
  return () => { stopped = true; clearTimeout(timer); };
}

export async function serverUsers(ctx: Ctx, ownerId: string): Promise<SelfHostedUser[]> {
  const rows = await ctx.db.select({ id: users.id, email: users.email, name: users.name, createdAt: users.createdAt }).from(users).where(livePerson).orderBy(asc(users.createdAt));
  return rows.map((u) => ({ id: u.id, email: u.email, ...(u.name ? { name: u.name } : {}), role: u.id === ownerId ? "owner" : "member", createdAt: u.createdAt.toISOString() }));
}

/** The owner can't leave while other people have accounts: nobody could manage the server. As the last person they can;
 *  the row goes with the account and setup opens again (it still needs SETUP_TOKEN). */
export async function assertOwnerMayLeave(ctx: Ctx, userId: string, db: Read = ctx.db): Promise<void> {
  if (!ctx.env.SELF_HOSTED) return;
  const row = await serverRow(db);
  if (row?.ownerId !== userId) return;
  const [other] = await db.select({ id: users.id }).from(users).where(and(livePerson, sql`${users.id} <> ${userId}`)).limit(1);
  if (other) throw new HttpError(409, "conflict", "You own this server and other people have accounts on it. They need to delete theirs first.");
}
