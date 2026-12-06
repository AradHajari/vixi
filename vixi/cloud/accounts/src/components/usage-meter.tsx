import Link from "next/link";
import { logger } from "@/lib/logger";
import { PLANS, type PlanId } from "@/lib/plans";
import { usageFor } from "@/lib/usage";
import { meterView } from "@/lib/usage-meter";

/**
 * Today's model use against the plan's daily allowance (server-rendered; the same numbers as
 * `/api/internal/usage`). If LiteLLM cannot be reached the meter says so quietly instead of failing
 * the page.
 */
export async function UsageMeter({ userId, plan }: { userId: string; plan: PlanId }) {
  let view: ReturnType<typeof meterView> | null = null;
  try {
    view = meterView(await usageFor(userId, plan));
  } catch (err) {
    logger.warn({ err, userId }, "usage meter: LiteLLM lookup failed");
  }
  const resetClock = "00:00 UTC";
  return (
    <section className="card mx-auto w-full max-w-[560px] mt-10" aria-label="Today's allowance">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="display text-[20px]">Today&apos;s allowance</h2>
        <span className="muted text-[13px]">{PLANS[plan].name} plan</span>
      </div>
      {view ? (
        <>
          <p className="mt-3 text-[15px]" data-testid="usage-meter-text">
            <span className="font-medium">{view.usedLabel}</span> of {view.allowanceLabel} used today
          </p>
          <div
            className="mt-3 h-2 rounded-full bg-mist overflow-hidden"
            aria-hidden="true"
            data-percent={view.percent}
          >
            <div
              className={`h-full rounded-full ${view.state === "out" ? "bg-danger" : view.state === "high" ? "bg-warn" : "bg-accent"}`}
              style={{ width: `${Math.max(view.percent, view.percent > 0 ? 2 : 0)}%` }}
            />
          </div>
          {view.state === "out" ? (
            <p className="mt-3 text-[14px]">
              You&apos;ve used today&apos;s allowance. Vixi can use its models again when it resets at {resetClock},{" "}
              {view.resetsIn}.
              {plan !== "pro" ? (
                <>
                  {" "}
                  <Link className="link" href="/billing">
                    Get a bigger allowance
                  </Link>
                </>
              ) : null}
            </p>
          ) : (
            <p className="muted mt-3 text-[13px]">
              Resets every day at {resetClock}, {view.resetsIn}.
            </p>
          )}
        </>
      ) : (
        <p className="muted mt-3 text-[14px]">Usage isn&apos;t available right now. Your allowance still applies.</p>
      )}
    </section>
  );
}
