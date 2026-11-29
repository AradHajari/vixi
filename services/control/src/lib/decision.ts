const YES = new Set(["approve", "approved", "allow", "yes"]);
const NO = new Set(["deny", "denied", "reject", "rejected", "no"]);

/**
 * Decide endpoints take `{approve: boolean}`. `{decision: "approve" | "deny"}` (or `action`) is accepted as an alias.
 * An explicit `approve` always wins; anything unrecognised is left for the schema to reject.
 */
export function withApprove(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const b = body as Record<string, unknown>;
  if ("approve" in b) return body;
  const word = typeof b.decision === "string" ? b.decision : typeof b.action === "string" ? b.action : null;
  const w = word?.trim().toLowerCase();
  if (!w) return body;
  return YES.has(w) ? { ...b, approve: true } : NO.has(w) ? { ...b, approve: false } : body;
}
