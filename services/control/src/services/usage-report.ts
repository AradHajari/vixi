// Token and request counts per day for one person (GET /v1/billing/usage, with or without the billing module).
import { emptyTotals, type UsageDay, type UsageReport } from "@hermes/protocol";
import type { Ctx } from "../context";
import { spendLogs } from "./litellm";
import { usageOf } from "./model-costs";

export async function usageReport(ctx: Ctx, userId: string, days: number): Promise<UsageReport> {
  const now = ctx.clock.now();
  const from = new Date(now - (days - 1) * 86_400_000);
  from.setUTCHours(0, 0, 0, 0);
  const rows = await spendLogs(ctx, from, new Date(now), userId);
  const byDay = new Map<string, UsageDay>();
  for (let t = from.getTime(); t <= now; t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    byDay.set(date, { date, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 });
  }
  const totals = emptyTotals();
  for (const r of rows) {
    const date = (r.startTime ?? "").slice(0, 10);
    const d = byDay.get(date);
    if (!d) continue;
    const u = usageOf(r);
    const input = Math.max(0, u.promptTokens - u.cacheReadTokens - u.cacheWriteTokens);
    d.inputTokens += input; d.outputTokens += u.outputTokens; d.cacheReadTokens += u.cacheReadTokens; d.cacheWriteTokens += u.cacheWriteTokens; d.requests += 1;
    totals.inputTokens += input; totals.outputTokens += u.outputTokens; totals.cacheReadTokens += u.cacheReadTokens; totals.cacheWriteTokens += u.cacheWriteTokens; totals.requests += 1;
  }
  return { days: [...byDay.values()], totals };
}
