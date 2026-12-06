import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { connectorPolicy } from "@/db/schema/app";
import { ApiError } from "@/lib/api";

/**
 * The user's connector rules, in the agent's policy wire format (hermes
 * `tools/connectors/portal/wire.py`). Vixi has one layer per user, `member`; the effective policy is
 * that layer. Modes: unrestricted, deny-all, allow (only the listed apps), deny (all but the listed).
 * `tools` turns individual tools of an app off.
 */

export type PolicyBody =
  | { mode: "unrestricted" }
  | { mode: "deny-all" }
  | { mode: "allow"; connectors: string[]; tools: Record<string, { disable: string[] }> }
  | { mode: "deny"; disabledConnectors: string[]; tools: Record<string, { disable: string[] }> };

export interface StoredPolicy {
  body: PolicyBody;
  revision: string;
  issuedAtMs: number;
}

const UNRESTRICTED: StoredPolicy = { body: { mode: "unrestricted" }, revision: "initial", issuedAtMs: 0 };

export async function readPolicy(userId: string): Promise<StoredPolicy> {
  const rows = await getDb().select().from(connectorPolicy).where(eq(connectorPolicy.userId, userId)).limit(1);
  const row = rows[0];
  if (!row) return UNRESTRICTED;
  return { body: row.body as unknown as PolicyBody, revision: row.revision, issuedAtMs: row.updatedAt.getTime() };
}

export function connectorAllowed(policy: PolicyBody, slug: string): boolean {
  switch (policy.mode) {
    case "unrestricted":
      return true;
    case "deny-all":
      return false;
    case "allow":
      return policy.connectors.includes(slug);
    case "deny":
      return !policy.disabledConnectors.includes(slug);
  }
}

export function disabledTools(policy: PolicyBody, slug: string): string[] {
  return policy.mode === "allow" || policy.mode === "deny" ? (policy.tools[slug]?.disable ?? []) : [];
}

export function toolAllowed(policy: PolicyBody, slug: string, tool: string): boolean {
  return connectorAllowed(policy, slug) && !disabledTools(policy, slug).includes(tool);
}

/** The GET answer: the one member layer and the effective policy it makes. */
export function policyWire(p: StoredPolicy) {
  return {
    layers: [{ kind: "member", id: null, body: p.body, revision: p.revision }],
    effective: effectiveWire(p),
  };
}

export function effectiveWire(p: StoredPolicy) {
  return { version: 1, revision: p.revision, issuedAtMs: p.issuedAtMs, ...p.body };
}

const slug = z.string().regex(/^[a-z0-9][a-z0-9_-]*$/);

export const policyWriteSchema = z
  .object({
    scope: z.literal("member"),
    expectedRevision: z.string().nullish(),
    connectors: z.array(slug).max(500).optional(),
    disabledConnectors: z.array(slug).max(500).optional(),
    tools: z.record(slug, z.array(z.string().min(1).max(256)).max(500)).optional(),
  })
  .refine((b) => !(b.connectors && b.disabledConnectors), "send connectors or disabledConnectors, not both");

/**
 * Apply a member write: `connectors` makes an allow list, `disabledConnectors` a deny list, and
 * `tools` replaces the disabled tools of each app it names (other apps keep theirs). A stale
 * `expectedRevision` is a 409 `policy_changed`.
 */
export async function writePolicy(userId: string, write: z.infer<typeof policyWriteSchema>): Promise<StoredPolicy> {
  const db = getDb();
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(connectorPolicy).where(eq(connectorPolicy.userId, userId)).for("update").limit(1);
    const current: StoredPolicy = rows[0]
      ? { body: rows[0].body as unknown as PolicyBody, revision: rows[0].revision, issuedAtMs: rows[0].updatedAt.getTime() }
      : UNRESTRICTED;
    if (write.expectedRevision && write.expectedRevision !== current.revision) {
      throw new ApiError(409, "policy_changed", "Connector policy changed. Refresh and try again.");
    }
    const oldTools = current.body.mode === "allow" || current.body.mode === "deny" ? current.body.tools : {};
    const tools: Record<string, { disable: string[] }> = { ...oldTools };
    for (const [app, disable] of Object.entries(write.tools ?? {})) {
      if (disable.length) tools[app] = { disable: [...new Set(disable)] };
      else delete tools[app];
    }
    let body: PolicyBody;
    if (write.connectors) body = { mode: "allow", connectors: [...new Set(write.connectors)], tools };
    else if (write.disabledConnectors) body = { mode: "deny", disabledConnectors: [...new Set(write.disabledConnectors)], tools };
    else if (current.body.mode === "allow" || current.body.mode === "deny") body = { ...current.body, tools };
    else body = { mode: "deny", disabledConnectors: [], tools };
    const revision = randomBytes(9).toString("base64url");
    const now = new Date();
    await tx
      .insert(connectorPolicy)
      .values({ userId, body: body as unknown as Record<string, unknown>, revision, updatedAt: now })
      .onConflictDoUpdate({ target: connectorPolicy.userId, set: { body: body as unknown as Record<string, unknown>, revision, updatedAt: now } });
    return { body, revision, issuedAtMs: now.getTime() };
  });
}
