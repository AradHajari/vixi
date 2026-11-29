// Refresh-token reuse on computers and browser extensions (routes/auth.ts, POST /v1/auth/refresh).
// A node rotates its token, then crashes before saving the new one (or two node processes share one home): the next
// refresh presents a token the server already rotated. For app devices that is treated as theft after 60 s. A node or
// browser extension proves itself with its device key on every refresh, runs unattended and has nobody to sign it in
// again, so inside this window the already-rotated token gets a new pair instead of revoking the device.
export const NODE_REUSE_RECOVERY_MS = 10 * 60_000;

/** True when a refresh with an ALREADY-ROTATED token (device signature already verified) may be answered with a new pair. */
export function recoversRotatedToken(device: { platform: string }, tok: { rotatedAt: Date | null; revokedAt: Date | null }, nowMs: number): boolean {
  if (device.platform !== "node" && device.platform !== "browser") return false;
  if (!tok.rotatedAt || tok.revokedAt) return false;
  return nowMs - tok.rotatedAt.getTime() < NODE_REUSE_RECOVERY_MS;
}
