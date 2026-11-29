// DLP for Vixi AI for Work (E2.7, ENTERPRISE §2.7): org settings + helpers around the shared detectors in
// @hermes/protocol dlp.ts. Applied in (a) policy evaluate on tool payloads (services/policy.ts), (b) the LiteLLM
// guardrail (services/model-proxy/tavix_dlp.py), (c) workflow notify/send steps (services/workflows/engine.ts).
import { DlpSettings, dlpVerdict, redactValue, type DlpVerdict } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { orgs } from "../db/schema";
import { invalid } from "../lib/errors";
import { writeAudit } from "./audit";

/** orgs.settings.dlp with defaults (invalid stored values fall back to the defaults). */
export function orgDlpSettings(settings: Record<string, unknown> | null | undefined): DlpSettings {
  const r = DlpSettings.safeParse((settings as { dlp?: unknown } | null | undefined)?.dlp ?? {});
  return r.success ? r.data : DlpSettings.parse({});
}

/** One `dlp.<kind>` audit event per kind found (counted by analytics as dlp_hits). Never the matched text. */
export async function auditDlp(db: Db, v: DlpVerdict, e: { orgId: string; userId: string | null; actor: string; target: string; onBehalfOf?: string | null; where: string; decision: string }) {
  for (const f of v.findings) {
    if (f.action === "allow" && f.kind !== "secret") continue; // plain PII that is allowed isn't an event
    await writeAudit(db, {
      userId: e.userId, orgId: e.orgId, actor: e.actor, action: `dlp.${f.kind}`, target: e.target, onBehalfOf: e.onBehalfOf ?? null,
      meta: { where: e.where, count: f.count, action: f.action, decision: e.decision, paths: f.paths.slice(0, 5) },
    });
  }
}

/**
 * DLP for content a person or agent writes into shared places (org memory, teammate tasks). There is no approval flow
 * there, so `block` and `approve` both refuse; `redact` returns the value with the findings replaced.
 */
export async function enforceDlp<T>(db: Db, e: { orgId: string; userId: string | null; actor: string; target: string; where: string }, value: T): Promise<T> {
  const [o] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, e.orgId));
  const v = dlpVerdict(value, orgDlpSettings(o?.settings));
  if (!v.findings.length) return value;
  const refuse = v.action === "block" || v.action === "approve";
  await auditDlp(db, v, { ...e, decision: refuse ? "deny" : "allow" });
  if (refuse) throw invalid(`Blocked by data loss prevention: ${v.reason}`);
  return v.redactKinds.length ? redactValue(value, v.redactKinds) : value;
}
