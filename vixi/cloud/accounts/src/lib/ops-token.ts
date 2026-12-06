import { createHmac } from "node:crypto";
import { safeEqual } from "./crypto";

/**
 * The bearer the accounts web app uses to call the provisioner's internal ops API
 * (src/provisioner/ops-api.ts). Derived from VIXI_ENCRYPTION_KEY, which both processes already
 * hold, so the ops API needs no extra secret; only that key's holders can mint it.
 */
export function opsToken(): string {
  const raw = process.env.VIXI_ENCRYPTION_KEY;
  if (!raw) throw new Error("VIXI_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("vixi-ops-api").digest("base64url");
}

/** Whether an `Authorization` header carries the ops bearer. */
export function isOpsAuthorized(header: string | null | undefined): boolean {
  const presented = /^Bearer\s+(\S+)$/i.exec(header ?? "")?.[1];
  return presented !== undefined && safeEqual(presented, opsToken());
}

/** Where the provisioner's ops API listens on the internal network. */
export function opsBaseUrl(): string {
  return process.env.VIXI_OPS_URL ?? "http://provisioner:8090";
}

/** Agent container names the ops API acts on (never any other container on the host). */
export const AGENT_CONTAINER_NAME = /^vixi-agent-[a-z][a-z0-9]{2,62}$/;
