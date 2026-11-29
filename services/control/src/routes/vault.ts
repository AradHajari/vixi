import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { connections } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { HttpError } from "../lib/errors";
import { parse } from "../lib/validate";
import { writeAudit } from "../services/audit";
import { declineCredentialRequest, fulfilCredentialRequest, listCredentialRequests, socialCredentialRequest } from "../services/credentials";
import { dropBrowserSessionOf, listSiteLogins, removeSiteLogin } from "../services/browser-sessions";
import { findDef, MULTI_ITEM, revokeCredential, setConnection } from "../services/connections";
import { disconnectConnection } from "../services/disconnect";

const isNotFound = (e: unknown) => e instanceof HttpError && e.status === 404;

export function vaultRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const auth = { preHandler: hooks.requireUser };

  app.get<{ Querystring: { status?: string } }>("/v1/credential-requests", auth, async (req) => {
    // (`parse` turns undefined into {}, which an enum rejects: the status filter is optional.)
    const status = req.query.status === undefined ? undefined : parse(z.enum(["pending", "fulfilled", "declined", "expired", "cancelled"]), req.query.status);
    return listCredentialRequests(ctx, userAuth(req).user.id, status);
  });

  app.post<{ Params: { id: string } }>("/v1/credential-requests/:id/fulfil", auth, async (req) => {
    const id = parse(z.string().uuid(), req.params.id);
    const b = parse(z.object({ values: z.record(z.string(), z.string().max(10_000)) }), req.body);
    const secretRef = await fulfilCredentialRequest(ctx, userAuth(req).user.id, id, b.values, `device:${userAuth(req).deviceId}`);
    return { secretRef };
  });

  app.post<{ Params: { id: string } }>("/v1/credential-requests/:id/decline", auth, async (req, reply) => {
    const id = parse(z.string().uuid(), req.params.id);
    await declineCredentialRequest(ctx, userAuth(req).user.id, id, `device:${userAuth(req).deviceId}`);
    return reply.status(204).send();
  });

  app.post<{ Params: { id: string } }>("/v1/credential-requests/:id/social", auth, async (req, reply) => {
    const id = parse(z.string().uuid(), req.params.id);
    const b = parse(z.object({ provider: z.string().max(32), site: z.string().max(300).optional() }), req.body);
    await socialCredentialRequest(ctx, userAuth(req).user.id, id, b.provider, `device:${userAuth(req).deviceId}`, b.site);
    return reply.status(204).send();
  });

  /** Saved site logins for the Connections card: the site and how the user signs in (password or a social account); no secrets. */
  app.get("/v1/site-logins", auth, async (req) => listSiteLogins(ctx, userAuth(req).user.id));
  app.delete<{ Params: { id: string } }>("/v1/site-logins/:id", auth, async (req, reply) => {
    await removeSiteLogin(ctx, userAuth(req).user.id, `device:${userAuth(req).deviceId}`, parse(z.string().uuid(), req.params.id));
    return reply.status(204).send();
  });

  app.get("/v1/vault", auth, async (req) => ctx.vault.list(userAuth(req).user.id));

  app.delete<{ Params: { id: string } }>("/v1/vault/:id", auth, async (req, reply) => {
    const userId = userAuth(req).user.id;
    const actor = `device:${userAuth(req).deviceId}`;
    const id = parse(z.string().uuid(), req.params.id);
    const before = await ctx.vault.get(userId, id, { kinds: ["user"] }).catch(() => null);
    // Rows backed by this item, read before anything is deleted: a disconnect needs the token to revoke it.
    const linked = await ctx.db.select().from(connections).where(and(eq(connections.userId, userId), eq(connections.vaultItemId, id)));
    let removed = false;
    for (const c of linked) {
      if (MULTI_ITEM.has(c.connectionId)) {
        // Saved logins keep one item per site: removing one leaves the card connected for the others.
        await ctx.vault.delete(userId, id).catch((e) => { if (!isNotFound(e)) throw e; });
        removed = true;
        const rest = (await ctx.vault.list(userId)).filter((i) => i.service === c.connectionId);
        if (rest[0]) await setConnection(ctx, userId, c.connectionId, { state: "connected", account: rest[0].name, vaultItemId: rest[0].id });
        else await setConnection(ctx, userId, c.connectionId, { state: "not_connected", account: null, vaultItemId: null });
      } else {
        // The same Disconnect as the Connections tab: provider revoke (safely), the item, the audit.
        await disconnectConnection(ctx, userId, c.connectionId, actor);
        removed = true;
      }
    }
    if (!removed) {
      // An OAuth token no card points at (left over from an earlier bug) still ends at the provider; its account is
      // unknown, so a shared grant is revoked only when nothing else on that client is connected.
      const item = await ctx.vault.get(userId, id, { kinds: ["user"] }).catch(() => null);
      if (item && findDef(item.service)?.auth === "oauth") await revokeCredential(ctx, { userId, connectionId: item.service, vaultItemId: id, account: null });
      await ctx.vault.delete(userId, id);
    }
    if (before) await dropBrowserSessionOf(ctx, userId, before);
    await writeAudit(ctx.db, { userId, actor, action: "vault.delete", target: id });
    return reply.status(204).send();
  });
}
