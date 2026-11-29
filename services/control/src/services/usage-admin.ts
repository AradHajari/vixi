// Admin usage + margin view (docs/BILLING.md, B3): exact tokens per user from LiteLLM spend logs, cost computed from
// model-costs.ts (not LiteLLM's `spend`), plan revenue (list price prorated over the window, trials earn 0) → margin.
import { planPriceMinor, type PlanId } from "@hermes/protocol";
import { inArray } from "drizzle-orm";
import type { Ctx } from "../context";
import { subscriptionSources, subscriptions, users } from "../db/schema";
import { cadRates } from "./fx";
import { rowUser, spendLogs } from "./litellm";
import { costUsd, priceKey, uncachedInput, usageOf } from "./model-costs";
import { entitlement } from "./plan";

export interface AdminUsageRow {
  userId: string; email: string | null; plan: PlanId; status: string;
  requests: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number;
  costUsd: number; unpricedRequests: number; revenueCad: number; costCad: number | null; marginCad: number | null;
}

export async function adminUsage(ctx: Ctx, days: number) {
  const now = ctx.clock.now();
  const from = new Date(now - days * 86_400_000);
  const rows = (await spendLogs(ctx, from, new Date(now))).filter((r) => !r.startTime || Date.parse(r.startTime) >= from.getTime());
  const per = new Map<string, Omit<AdminUsageRow, "email" | "plan" | "status" | "revenueCad" | "costCad" | "marginCad">>();
  const unknownModels = new Set<string>();
  const byModel: Record<string, { requests: number; costUsd: number; cacheReadTokens: number; promptTokens: number }> = {};
  for (const r of rows) {
    const userId = rowUser(r) ?? "unknown";
    const u = usageOf(r);
    const model = r.model_group || r.model || null;
    const c = costUsd(model, u, r.startTime ?? Date.now());
    const acc = per.get(userId) ?? { userId, requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, unpricedRequests: 0 };
    acc.requests += 1; acc.inputTokens += uncachedInput(u); acc.outputTokens += u.outputTokens;
    acc.cacheReadTokens += u.cacheReadTokens; acc.cacheWriteTokens += u.cacheWriteTokens;
    if (c === null) { acc.unpricedRequests += 1; if (model) unknownModels.add(model); } else acc.costUsd += c;
    per.set(userId, acc);
    const k = priceKey(model) ?? model ?? "unknown";
    const m = byModel[k] ??= { requests: 0, costUsd: 0, cacheReadTokens: 0, promptTokens: 0 };
    m.requests += 1; m.costUsd += c ?? 0; m.cacheReadTokens += u.cacheReadTokens; m.promptTokens += u.promptTokens;
  }
  let usdcad: number | null = null;
  try { usdcad = (await cadRates(ctx)).USD ?? null; } catch { usdcad = null; }

  // Everyone with usage or a subscription in the window.
  const subs = await ctx.db.select().from(subscriptions);
  const storeSubs = await ctx.db.select({ userId: subscriptionSources.userId }).from(subscriptionSources);
  const ids = [...new Set([...per.keys(), ...subs.map((s) => s.userId), ...storeSubs.map((s) => s.userId)].filter((id) => /^[0-9a-f-]{36}$/.test(id)))];
  const emails = ids.length ? await ctx.db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, ids)) : [];
  const emailOf = new Map(emails.map((e) => [e.id, e.email]));
  const out: AdminUsageRow[] = [];
  for (const id of [...ids, ...(per.has("unknown") ? ["unknown"] : [])]) {
    const ent = id === "unknown" ? null : await entitlement(ctx.db, id, ctx.clock.now());
    const sub = ent?.subscription ?? null;
    // Paying status only (a trial earns nothing): list price per day × days in the window.
    let revenueMinor = 0;
    const store = ent?.source?.kind === "store" ? ent.source.row : null;
    if (sub && (sub.status === "active" || sub.status === "past_due")) {
      const perDay = planPriceMinor(sub.plan, sub.interval) / (sub.interval === "year" ? 365 : 365 / 12);
      revenueMinor = perDay * days;
    } else if (store && (store.status === "active" || store.status === "grace" || store.status === "canceled")) {
      // App Store / Google Play: list price (CAD) before the store's commission.
      const interval = store.interval ?? "month";
      revenueMinor = planPriceMinor(store.plan, interval) / (interval === "year" ? 365 : 365 / 12) * days;
    }
    const u = per.get(id) ?? { userId: id, requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, unpricedRequests: 0 };
    const revenueCad = Math.round(revenueMinor) / 100;
    const costCad = usdcad ? Math.round(u.costUsd * usdcad * 100) / 100 : null;
    out.push({
      ...u, costUsd: Math.round(u.costUsd * 1e6) / 1e6, email: emailOf.get(id) ?? null,
      plan: ent?.plan ?? "free", status: store ? `${store.provider}:${store.status}` : sub?.status ?? (ent?.complimentary ? "complimentary" : "free"),
      revenueCad, costCad, marginCad: costCad === null ? null : Math.round((revenueCad - costCad) * 100) / 100,
    });
  }
  out.sort((a, b) => b.costUsd - a.costUsd);
  const sum = (f: (r: AdminUsageRow) => number) => out.reduce((s, r) => s + f(r), 0);
  const totals = {
    requests: sum((r) => r.requests), inputTokens: sum((r) => r.inputTokens), outputTokens: sum((r) => r.outputTokens),
    cacheReadTokens: sum((r) => r.cacheReadTokens), cacheWriteTokens: sum((r) => r.cacheWriteTokens),
    costUsd: Math.round(sum((r) => r.costUsd) * 1e4) / 1e4, revenueCad: Math.round(sum((r) => r.revenueCad) * 100) / 100,
    costCad: usdcad ? Math.round(sum((r) => r.costUsd) * usdcad * 100) / 100 : null,
  };
  return {
    from: from.toISOString(), to: new Date(now).toISOString(), days, fx: usdcad ? { USDCAD: usdcad, source: "Bank of Canada" } : null,
    totals: { ...totals, marginCad: totals.costCad === null ? null : Math.round((totals.revenueCad - totals.costCad) * 100) / 100 },
    byModel, unknownModels: [...unknownModels], users: out,
    notes: "Cost = exact tokens × list prices (services/control/src/services/model-costs.ts); revenue = list price prorated over the window for paying subscriptions (trials earn 0, taxes/fees excluded).",
  };
}
