import type { AgentStats } from "@/provisioner/ops-api";
import { ApiError } from "../api";
import { opsBaseUrl, opsToken } from "../ops-token";

/** Client for the provisioner's internal ops API (src/provisioner/ops-api.ts). */

async function call<T>(method: "GET" | "POST", path: string, timeoutMs = 20_000): Promise<T | null> {
  let res: Response;
  try {
    res = await fetch(new URL(path, opsBaseUrl()), {
      method,
      headers: { authorization: `Bearer ${opsToken()}` },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch {
    throw new ApiError(502, "ops_unreachable", "The provisioner's ops API is unreachable.");
  }
  if (res.status === 404) {
    await res.body?.cancel();
    return null;
  }
  const body = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new ApiError(502, "ops_failed", body.message ?? `The ops API answered ${res.status}.`);
  return body;
}

const agentPath = (container: string, suffix = "") => `/ops/agents/${encodeURIComponent(container)}${suffix}`;

export const opsClient = {
  health: () => call<{ ok: boolean; docker: string }>("GET", "/ops/health", 5000),
  stats: (container: string) => call<AgentStats>("GET", agentPath(container)),
  logs: async (container: string, tail: number) =>
    (await call<{ text: string }>("GET", agentPath(container, `/logs?tail=${tail}`)))?.text ?? null,
  restart: (container: string) => call<{ ok: true }>("POST", agentPath(container, "/restart"), 60_000),
  stop: (container: string) => call<{ ok: true }>("POST", agentPath(container, "/stop"), 60_000),
};
