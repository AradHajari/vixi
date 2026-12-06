import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { instance } from "@/db/schema/app";
import { agentUrl, parseAgentsOrigin } from "./agent-url";
import type { ApiUser } from "./api";
import { ApiError } from "./api";
import { ensureInstanceRow, getInstanceForUser, planForUser, type Instance } from "./instances";
import { requestSync } from "./jobs";
import { logger } from "./logger";
import type { PlanId } from "./plans";

export type AgentStatus = "running" | "sleeping" | "provisioning" | "none";

export interface AgentInfo {
  url: string | null;
  status: AgentStatus;
  plan: PlanId;
}

function publicStatus(row: Instance | undefined): AgentStatus {
  if (!row) return "none";
  switch (row.status) {
    case "running":
      return "running";
    case "sleeping":
      return "sleeping";
    case "provisioning":
    case "error":
      // An error is retried by the provisioner; to the person it is still "getting ready".
      return "provisioning";
    case "deleting":
      return "none";
  }
}

export function agentInfoFor(row: Instance | undefined, plan: PlanId): AgentInfo {
  const status = publicStatus(row);
  const url =
    row && status !== "none" ? agentUrl(row.slug, parseAgentsOrigin(process.env.VIXI_AGENTS_ORIGIN ?? "")) : null;
  return { url, status, plan };
}

/**
 * `GET /api/me/agent`: the caller's agent, created on first call. Every plan includes an agent;
 * the account must have a verified email first.
 */
export async function getOrCreateAgent(u: ApiUser): Promise<AgentInfo> {
  const plan = await planForUser(u.id);
  const existing = await getInstanceForUser(u.id);
  if (existing) {
    if (existing.status === "deleting") return agentInfoFor(existing, plan);
    if (existing.status === "error" || existing.status === "provisioning") {
      // Nudge the provisioner; the per-user FIFO queue makes repeats harmless.
      await requestSync(u.id, "status-poll");
    }
    return agentInfoFor(existing, plan);
  }
  if (!u.emailVerified) {
    throw new ApiError(403, "email_unverified", "Confirm your email address before we set up your Vixi.");
  }
  const { row, created } = await ensureInstanceRow(u.id, plan);
  if (created) logger.info({ userId: u.id, slug: row.slug }, "agent: instance row created");
  await requestSync(u.id, created ? "first-open" : "status-poll");
  return agentInfoFor(row, plan);
}

export interface WakeResult {
  ready: boolean;
  info: AgentInfo;
  retryAfterSeconds: number;
}

export type SablierCall = (containerName: string, signal: AbortSignal) => Promise<"ready" | "not-ready">;

/** Ask Sablier to start the container and wait (blocking strategy) until it is ready. */
export const sablierBlocking: SablierCall = async (containerName, signal) => {
  const base = process.env.SABLIER_URL ?? "http://sablier:10000";
  const duration = process.env.VIXI_AGENT_SESSION_DURATION ?? "30m";
  const url = new URL("/api/strategies/blocking", base);
  url.searchParams.set("names", containerName);
  url.searchParams.set("session_duration", duration);
  url.searchParams.set("timeout", "20s");
  const res = await fetch(url, { signal, headers: { accept: "application/json" } });
  if (res.ok && (res.headers.get("x-sablier-session-status") ?? "ready") === "ready") return "ready";
  if (res.ok || res.status === 504 || res.status === 202) return "not-ready";
  throw new Error(`Sablier answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
};

let sablier: SablierCall = sablierBlocking;
export function setSablierForTests(fn: SablierCall | undefined): void {
  sablier = fn ?? sablierBlocking;
}

export async function wakeAgent(u: ApiUser): Promise<WakeResult> {
  const plan = await planForUser(u.id);
  const row = await getInstanceForUser(u.id);
  if (!row || row.status === "deleting") {
    throw new ApiError(404, "no_agent", "You don't have a Vixi yet. Open it once to set it up.");
  }
  if (row.status === "provisioning" || row.status === "error") {
    return { ready: false, info: agentInfoFor(row, plan), retryAfterSeconds: 5 };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const result = await sablier(row.containerName, controller.signal);
    if (result === "ready") {
      if (row.status !== "running") {
        await getDb().update(instance).set({ status: "running" }).where(eq(instance.id, row.id));
      }
      return { ready: true, info: agentInfoFor({ ...row, status: "running" }, plan), retryAfterSeconds: 0 };
    }
    return { ready: false, info: agentInfoFor(row, plan), retryAfterSeconds: 3 };
  } catch (err) {
    if (controller.signal.aborted) return { ready: false, info: agentInfoFor(row, plan), retryAfterSeconds: 3 };
    logger.error({ err, userId: u.id }, "agent: wake failed");
    throw new ApiError(502, "wake_failed", "We couldn't wake your Vixi just now. Try again in a moment.");
  } finally {
    clearTimeout(timer);
  }
}
