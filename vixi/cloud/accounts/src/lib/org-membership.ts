import { requestSync } from "./jobs";
import { logger } from "./logger";
import { syncSeats } from "./stripe/org-billing";

/**
 * After someone joins or leaves an organization: their agent picks up (or drops) its policy, team
 * skills and plan, and the Team subscription's seat count follows the member count. A billing
 * error is logged, not thrown: membership is the source of truth, and the next change trues the
 * seats up again.
 */
export async function membershipChanged(orgId: string, userId: string, reason: string): Promise<void> {
  await requestSync(userId, reason);
  await syncSeats(orgId).catch((err: unknown) => logger.error({ err, orgId }, "orgs: seat sync failed"));
}
