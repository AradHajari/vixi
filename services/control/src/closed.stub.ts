// Stands in for src/closed (the hosted service's billing, store purchases, SSO, SCIM and audit export) in a build without
// those files; see tsconfig.json `paths`. Nothing here can charge anyone: without a billing provider every plan action is
// refused, and account deletion refuses while a subscription could still bill (account-deletion.ts).
import type { AuditExportBody, Billing, BillingInvoice, OrgBilling, OrgCheckoutBody, OrgCheckoutResult } from "@hermes/protocol";
import type { FastifyInstance } from "fastify";
import type { Clock, Ctx } from "./context";
import type { auditExports, orgs } from "./db/schema";
import type { AuthHooks } from "./lib/auth";
import { notConfigured } from "./lib/errors";
import { applyPendingEntitlements } from "./services/entitlements";
import { openBillingView } from "./services/open-billing";
import type { PaymentProcessor } from "./services/processor";

type OrgRow = typeof orgs.$inferSelect;
type ExportRow = typeof auditExports.$inferSelect;
const unavailable = (): never => { throw notConfigured("This isn't available on this server."); };

export const closedModules: boolean = false;

/** What open code needs from a billing provider (account-deletion.ts); this build never has one. */
export interface BillingProvider {
  readonly name: string;
  cancelNow(id: string): Promise<{ status: string }>;
  retrieveSubscription(id: string): Promise<{ status: string }>;
}
export const makeBilling = (_processor: PaymentProcessor | null, _clock: Clock, _log?: { warn: (o: object, m: string) => void }): BillingProvider | null => null;

export const billingRoutes = (_app: FastifyInstance, _ctx: Ctx, _hooks: AuthHooks): void => undefined;
export const iapRoutes = (_app: FastifyInstance, _ctx: Ctx, _hooks: AuthHooks): void => undefined;
export const ssoRoutes = async (_app: FastifyInstance, _ctx: Ctx, _hooks: AuthHooks, _limit: object): Promise<void> => undefined;
export const scimRoutes = async (_app: FastifyInstance, _ctx: Ctx): Promise<void> => undefined;

export const billingView = (ctx: Ctx, userId: string): Promise<Billing> => openBillingView(ctx, userId);
export const listInvoices = async (_ctx: Ctx, _userId: string): Promise<BillingInvoice[]> => [];
export const upsertSubscription = async (_ctx: Ctx, _userId: string, _info: { status: string }, _actor: string): Promise<null> => unavailable();
export const handleBillingEvent = async (_ctx: Ctx, _type: string, _objectId: string | null, _raw: Record<string, unknown>): Promise<boolean> => false;
export const reconcileBilling = async (ctx: Ctx, opts: { limit?: number } = {}): Promise<{ synced: number; reminded: number; applied: number }> =>
  ({ synced: 0, reminded: 0, applied: await applyPendingEntitlements(ctx, opts.limit) });

export const orgBillingView = async (_ctx: Ctx, _orgId: string): Promise<OrgBilling> => unavailable();
export const orgCheckout = async (_ctx: Ctx, _org: OrgRow, _b: OrgCheckoutBody, _actor: string): Promise<OrgCheckoutResult> => unavailable();
export const orgCheckoutConfirm = async (_ctx: Ctx, _orgId: string, _b: { fake?: "complete" | "fail" }, _actor: string): Promise<OrgBilling> => unavailable();
export const handleOrgBillingEvent = async (_ctx: Ctx, _type: string, _objectId: string | null): Promise<boolean> => false;

export const createExport = async (_ctx: Ctx, _orgId: string, _userId: string, _b: AuditExportBody): Promise<ExportRow> => unavailable();
export const exportDto = (r: ExportRow) => ({
  id: r.id, kind: r.kind, config: r.config.public, cursor: r.cursor, status: r.status, lastError: r.lastError,
  lastRunAt: r.lastRunAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString(),
});
export const startAuditExportWorker = (_ctx: Ctx, _o: object = {}) => ({ tick: async () => 0, close: async () => undefined });

/** No SSO here, so no organization can require it. */
export const enforcingOrg = async (_ctx: Ctx, _email: string, _userId: string | null): Promise<{ org: OrgRow; breakGlass: boolean } | null> => null;
export const assertSsoNotEnforced = async (_ctx: Ctx, _email: string, _userId: string | null, _method: string): Promise<void> => undefined;
