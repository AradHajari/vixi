import { createHmac } from "node:crypto";

/**
 * A person's answer to an approval card, signed by the edge (the only place that saw their access token): the instance
 * forwards it to control, which stores an "Allow for project" rule only with a fresh proof of a `session` answer
 * (services/control/src/services/projects.ts verifyApprovalProof). Key = HMAC(EDGE_SHARED_SECRET, "vixi-approval-proof-v1").
 * Header: `v1.<ts ms>.<base64url mac>` over `userId \n ts \n request_id \n choice`.
 */
export const APPROVAL_PATH = /^\/(?:v1\/runs\/[^/]+\/approval|hermes-cloud\/swarm\/runs\/[^/]+\/approvals)$/;

export function approvalProofKey(sharedSecret: string): Buffer {
  return createHmac("sha256", sharedSecret).update("vixi-approval-proof-v1").digest();
}

export function approvalProof(key: Buffer, userId: string, method: string, pathname: string, body: Buffer, now = Date.now()): string | null {
  if (method !== "POST" || !APPROVAL_PATH.test(pathname) || body.length > 64 * 1024) return null;
  let d: unknown;
  try { d = JSON.parse(body.toString("utf8")); } catch { return null; }
  const { request_id: rid, choice } = (d ?? {}) as { request_id?: unknown; choice?: unknown };
  if (typeof rid !== "string" || !rid || typeof choice !== "string" || !choice) return null;
  const mac = createHmac("sha256", key).update(`${userId}\n${now}\n${rid}\n${choice}`).digest("base64url");
  return `v1.${now}.${mac}`;
}
