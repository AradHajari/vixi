// Payments v2 user routes (docs/PAYMENTS.md) + the Stripe webhook (raw body, signature-verified).
import { ProposePayment, RouteKindSchema } from "@hermes/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { HttpError, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { listMethods, removeMethod, setDefaultMethod, startSetup, syncSetup } from "../services/payment-methods";
import {
  approvePayment, cancelApprovedPayment, declinePayment, getPayment, listLedger, listPayments, proposePayment, refundPayment, syncPayment,
} from "../services/payments";
import {
  deletePasskey, listPasskeys, listPaymentKeys, paymentAssertionOptions, registerPaymentKey, registrationOptions, registrationVerify, stepUpOptions,
} from "../services/passkeys";
import { handleWebhook } from "../services/webhooks";

const Id = z.string().uuid();
/** "Raise limit and approve": the new spending limits, bound into the signed approval string. */
const Raise = z.object({ perPurchaseMinor: z.number().int().min(0), monthlyMinor: z.number().int().min(0), currency: z.string().length(3) }).nullable().optional();

export function paymentRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const auth = { preHandler: hooks.requireUser };
  const limited = (max: number) => ({ preHandler: hooks.requireUser, config: { rateLimit: { max: ctx.env.PAYMENTS_RATE_LIMIT_MAX ?? max, timeWindow: "1 minute" } } });
  const uid = (req: { auth: { user: { id: string } } | null }) => userAuth(req).user.id;
  const did = (req: { auth: { deviceId: string } | null }) => userAuth(req).deviceId;

  // ---- saved methods
  app.get("/v1/payment-methods", auth, async (req) => listMethods(ctx, uid(req)));
  app.post("/v1/payment-methods/setup", limited(20), async (req) => {
    const b = parse(z.object({
      surface: z.enum(["web", "mobile"]).default("web"), stripeApiVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}(\.[a-z]+)?$/).optional(),
      /** "off_session" when the card is saved for a plan (renewals charge it without the user present). */
      usage: z.enum(["on_session", "off_session"]).optional(),
    }), req.body);
    return startSetup(ctx, uid(req), b.surface, b.stripeApiVersion, b.usage);
  });
  app.post("/v1/payment-methods/sync", limited(30), async (req) => {
    const b = parse(z.object({ setupIntentId: z.string().min(5).max(100), fakeCard: z.enum(["visa", "visa_3ds", "declined"]).optional() }), req.body);
    return syncSetup(ctx, uid(req), b.setupIntentId, b.fakeCard);
  });
  app.post<{ Params: { id: string } }>("/v1/payment-methods/:id/default", auth, async (req) => setDefaultMethod(ctx, uid(req), parse(Id, req.params.id)));
  app.delete<{ Params: { id: string } }>("/v1/payment-methods/:id", auth, async (req, reply) => {
    await removeMethod(ctx, uid(req), parse(Id, req.params.id));
    return reply.status(204).send();
  });

  // ---- payments
  app.get<{ Querystring: { status?: string; limit?: string } }>("/v1/payments", auth, async (req) => {
    const q = parse(z.object({ status: z.string().max(200).regex(/^[a-z_,]*$/).optional(), limit: z.coerce.number().int().min(1).max(500).optional() }), req.query);
    return listPayments(ctx, uid(req), q);
  });
  app.get<{ Params: { id: string } }>("/v1/payments/:id", auth, async (req) => getPayment(ctx, uid(req), parse(Id, req.params.id)));
  app.post<{ Params: { id: string } }>("/v1/payments/:id/approve", limited(30), async (req) => {
    // Pre-v3 app builds don't send a route: they can't show what is being approved (routes), so they must update.
    if (!req.body || typeof req.body !== "object" || !("route" in req.body)) {
      throw new HttpError(410, "update_required", "Update Vixi AI to approve payments (this version can't show how the payment is made).");
    }
    const b = parse(z.object({
      route: RouteKindSchema, paymentMethodId: Id.nullable().default(null), ts: z.number().int(),
      proof: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("passkey"), response: z.record(z.string(), z.unknown()) }),
        z.object({ kind: z.literal("device"), sig: z.string().min(10).max(200) }),
      ]),
      raise: Raise,
    }), req.body);
    return approvePayment(ctx, uid(req), parse(Id, req.params.id), b, did(req));
  });
  app.post<{ Params: { id: string } }>("/v1/payments/:id/sync", limited(60), async (req) => {
    const b = parse(z.object({ fake3ds: z.enum(["complete", "fail"]).optional() }), req.body);
    return syncPayment(ctx, uid(req), parse(Id, req.params.id), b);
  });
  app.post<{ Params: { id: string } }>("/v1/payments/:id/decline", auth, async (req) => declinePayment(ctx, uid(req), parse(Id, req.params.id), `device:${did(req)}`));
  // Cancel an approved payment the merchant hasn't completed (revokes the card token, releases the cap).
  app.post<{ Params: { id: string } }>("/v1/payments/:id/cancel", limited(30), async (req) => cancelApprovedPayment(ctx, uid(req), parse(Id, req.params.id), `device:${did(req)}`));
  app.post<{ Params: { id: string } }>("/v1/payments/:id/refund", limited(10), async (req) => {
    const b = parse(z.object({ amountMinor: z.number().int().positive().optional(), reason: z.string().max(200).optional() }), req.body);
    return refundPayment(ctx, uid(req), parse(Id, req.params.id), b, `device:${did(req)}`);
  });
  app.get("/v1/ledger", auth, async (req) => listLedger(ctx, uid(req)));

  // ---- legacy v1 (old app builds)
  app.get("/v1/mandates", auth, async (req) => listPayments(ctx, uid(req)));
  app.post("/v1/mandates/:id/sign", auth, async () => {
    throw new HttpError(410, "update_required", "Update Vixi AI to approve payments (this version can't verify payments securely).");
  });
  app.post<{ Params: { id: string } }>("/v1/mandates/:id/decline", auth, async (req) => declinePayment(ctx, uid(req), parse(Id, req.params.id), `device:${did(req)}`));

  // ---- passkeys + payment keys
  app.get("/v1/passkeys", auth, async (req) => listPasskeys(ctx, uid(req)));
  app.post("/v1/passkeys/step-up/options", limited(20), async (req) => stepUpOptions(ctx, uid(req), did(req)));
  app.post("/v1/passkeys/register/options", limited(20), async (req) => {
    const b = parse(z.object({ name: z.string().max(60).optional(), proof: z.record(z.string(), z.unknown()).optional() }), req.body);
    return registrationOptions(ctx, uid(req), did(req), b);
  });
  app.post("/v1/passkeys/register/verify", limited(20), async (req) => {
    const b = parse(z.object({ response: z.record(z.string(), z.unknown()) }), req.body);
    return registrationVerify(ctx, uid(req), did(req), b.response, { ip: req.ip });
  });
  app.post("/v1/passkeys/assert/options", limited(60), async (req) => {
    const b = parse(z.object({ paymentId: Id, route: RouteKindSchema, paymentMethodId: Id.nullable().default(null), ts: z.number().int(), raise: Raise }), req.body);
    return paymentAssertionOptions(ctx, uid(req), b);
  });
  app.delete<{ Params: { id: string } }>("/v1/passkeys/:id", auth, async (req, reply) => {
    const b = parse(z.object({ proof: z.unknown().optional() }).optional(), req.body ?? undefined);
    await deletePasskey(ctx, uid(req), parse(Id, req.params.id), did(req), { proof: b?.proof, ip: req.ip });
    return reply.status(204).send();
  });
  // Public payment keys of the user's phones: a paired computer verifies phone-signed approvals with them.
  app.get("/v1/devices/payment-keys", limited(60), async (req) => listPaymentKeys(ctx, uid(req)));
  app.post("/v1/devices/payment-key", limited(10), async (req) => {
    const b = parse(z.object({ publicKey: z.string(), proof: z.record(z.string(), z.unknown()).optional() }), req.body);
    return registerPaymentKey(ctx, uid(req), did(req), b.publicKey, b.proof);
  });

  // ---- Stripe webhook: own encapsulated scope so the JSON parser hands us the raw bytes for signature checks.
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: 1024 * 1024 }, (_req, body, done) => done(null, body));
    scope.post("/v1/webhooks/stripe", { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } }, async (req, reply) => {
      if (!ctx.processor) throw notFound("Route not found");
      const sig = req.headers["stripe-signature"];
      const r = await handleWebhook(ctx, req.body as Buffer, typeof sig === "string" ? sig : undefined);
      return reply.status(r.status).send(r.body);
    });
  });
}

export { ProposePayment, proposePayment };
