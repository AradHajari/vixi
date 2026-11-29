import { applyNotifyPatch, DEFAULT_NOTIFY_PREFS, NotifyPrefPatch, type NotifyPrefs, AUTO_ALLOW_VERSION, DEFAULT_AUTO_ALLOW, DEFAULT_SETTINGS, normalizeAutoAllow, fromMinor, limitMinor, normalizeReviewMode, Settings, SPEND_LIMIT_MAX, type LimitRaise, partialPatch } from "@hermes/protocol";
import { eq, sql } from "drizzle-orm";
import type { Db } from "../db";
import { settings } from "../db/schema";
import { fieldInvalid, schemaInvalid } from "../lib/validate";
import { HttpError, invalid } from "../lib/errors";

const ENGINE_NAMES = { claude_code: "Claude Code", codex: "Codex" } as const;

/**
 * The default coding engine must be one the user has connected (`needs_attention` counts: a broken but present
 * connection is still their choice, and chooseCodingEngine falls back for it). Clearing it (null) is always allowed.
 * Pure: `state` is the connection state for that engine id ("not_connected" when there is none).
 */
export function engineChoiceError(engine: unknown, state: (id: "claude_code" | "codex") => string): HttpError | null {
  if (engine === undefined || engine === null) return null;
  if (engine !== "claude_code" && engine !== "codex") return null; // not an engine id: the schema check answers that
  const s = state(engine);
  if (s === "connected" || s === "needs_attention") return null;
  return new HttpError(400, "engine_not_connected", `Connect ${ENGINE_NAMES[engine]} first, then choose it as your default.`, { engine });
}

/** `forUpdate` (inside a transaction) locks the row so a concurrent write waits for this transaction. */
export async function getSettings(db: Pick<Db, "select">, userId: string, forUpdate = false): Promise<Settings> {
  const q = db.select().from(settings).where(eq(settings.userId, userId));
  const [row] = forUpdate ? await q.for("update") : await q;
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...((row?.data as Record<string, unknown> | undefined) ?? {}) };
  // An Auto allow-list saved while the switches were opt-ins (no version) reads as today's default: Auto accepts everything
  // (owner policy 2026-11-09). The next save stamps the version, so a list chosen since then is kept as it is.
  if ((merged.autoAllow as { v?: unknown } | undefined)?.v !== AUTO_ALLOW_VERSION) merged.autoAllow = DEFAULT_AUTO_ALLOW;
  // Legacy reviewMode values (always/actions/never) map to manual/manual/auto; an unparseable key falls back to its
  // default on its own instead of resetting every other setting.
  merged.reviewMode = normalizeReviewMode(merged.reviewMode);
  const r = Settings.safeParse(merged);
  // Paying is never allowed without the user's device approval (owner rule 2026-11-22): a stored `payments: true` reads as off.
  if (r.success) return { ...r.data, autoAllow: normalizeAutoAllow(r.data.autoAllow) };
  // A saved mode nobody can read fails closed (Ask), not to the new-account default (Auto).
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS, reviewMode: "manual" };
  for (const [k, v] of Object.entries(merged)) {
    if (k in DEFAULT_SETTINGS && Settings.safeParse({ ...DEFAULT_SETTINGS, [k]: v }).success) out[k] = v;
  }
  return Settings.parse(out);
}

/** Highest spending limit (major units). */
export const CAP_MAX = SPEND_LIMIT_MAX;
const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
const wholeCents = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

/** Spending-limit checks shared by Settings PATCH and "raise limit and approve". `changed` = the request touched a limit. */
function validateCapFields(values: { spendCapPerTxn?: number; spendCapMonthly?: number }) {
  for (const k of ["spendCapPerTxn", "spendCapMonthly"] as const) {
    const v = values[k];
    if (v === undefined) continue;
    if (!Number.isFinite(v) || v > CAP_MAX) throw fieldInvalid(k, `must be at most ${CAP_MAX}`);
    if (!wholeCents(v)) throw fieldInvalid(k, "at most two decimal places");
  }
}
function validateCaps(next: Pick<Settings, "spendCapPerTxn" | "spendCapMonthly">, changed: { spendCapPerTxn?: unknown; spendCapMonthly?: unknown }) {
  validateCapFields({ spendCapPerTxn: changed.spendCapPerTxn === undefined ? undefined : next.spendCapPerTxn, spendCapMonthly: changed.spendCapMonthly === undefined ? undefined : next.spendCapMonthly });
  if (next.spendCapPerTxn > next.spendCapMonthly && (changed.spendCapPerTxn !== undefined || changed.spendCapMonthly !== undefined)) throw fieldInvalid("spendCapPerTxn", "cannot exceed spendCapMonthly");
}

/** Writes `next` for a new row; an existing row only gets the `changed` keys merged in (jsonb `||`, evaluated on the
 *  latest row version), so two writers touching different settings never overwrite each other's keys. */
async function saveSettings(db: Pick<Db, "insert">, userId: string, next: Settings, changed: Partial<Settings>) {
  await db.insert(settings).values({ userId, data: next }).onConflictDoUpdate({
    target: settings.userId,
    set: { data: sql`${settings.data} || ${JSON.stringify(changed)}::jsonb`, updatedAt: new Date() },
  });
}

export async function patchSettings(db: Db, userId: string, patch: unknown, nowMs = Date.now()): Promise<Settings> {
  const p = partialPatch(Settings).strict().safeParse(patch);
  if (!p.success) throw schemaInvalid(p.error);
  const d = p.data;
  if (d.autoAllow) d.autoAllow = { ...normalizeAutoAllow(d.autoAllow), v: AUTO_ALLOW_VERSION };
  if (d.currency !== undefined && !CURRENCIES.has(d.currency.toUpperCase())) throw fieldInvalid("currency", "must be an ISO 4217 code");
  validateCapFields(d); // each limit on its own is checked before any database access; the per-purchase <= monthly rule needs the stored values
  if (d.keepAwakeUntil && Date.parse(d.keepAwakeUntil) <= nowMs) throw fieldInvalid("keepAwakeUntil", "must be in the future (use null to turn it off)");
  // First-run welcome: the server clock says when it was seen; interests are a set.
  if (d.onboarding) d.onboarding = { seenAt: d.onboarding.seenAt ? new Date(nowMs).toISOString() : null, interests: [...new Set(d.onboarding.interests)] };
  const next = Settings.parse({ ...(await getSettings(db, userId)), ...d });
  validateCaps(next, d);
  await saveSettings(db, userId, next, Object.fromEntries(Object.keys(d).map((k) => [k, next[k as keyof Settings]])) as Partial<Settings>);
  return next;
}

/** Raises the spending limits as part of a signed payment approval (inside its transaction): each limit becomes
 *  max(current, requested), so a stale or replayed raise can never lower anything. Returns the settings before and after. */
export async function raiseLimits(tx: Pick<Db, "select" | "insert">, userId: string, raise: LimitRaise): Promise<{ from: Settings; to: Settings }> {
  // Row lock: a Settings PATCH landing meanwhile waits for this transaction (and then merges only its own keys).
  const from = await getSettings(tx, userId, true);
  const cur = from.currency.toUpperCase();
  if (raise.currency.toUpperCase() !== cur) throw invalid("Your spending limits use a different currency now. Ask Vixi to request this payment again.");
  const per = Math.max(limitMinor(from.spendCapPerTxn, cur), raise.perPurchaseMinor);
  const monthly = Math.max(limitMinor(from.spendCapMonthly, cur), raise.monthlyMinor);
  const to = Settings.parse({ ...from, spendCapPerTxn: Number(fromMinor(per, cur)), spendCapMonthly: Number(fromMinor(monthly, cur)) });
  validateCaps(to, { spendCapPerTxn: 1, spendCapMonthly: 1 });
  await saveSettings(tx, userId, to, { spendCapPerTxn: to.spendCapPerTxn, spendCapMonthly: to.spendCapMonthly });
  return { from, to };
}

/** One notification setting (Settings → Notifications, a workspace / project / chat menu): row-locked read, pure apply
 *  (`applyNotifyPatch`), one jsonb key written, so two devices changing different chats never lose each other's change. */
export async function patchNotifyPrefs(db: Db, userId: string, patch: unknown): Promise<NotifyPrefs> {
  const p = NotifyPrefPatch.safeParse(patch);
  if (!p.success) throw schemaInvalid(p.error);
  return db.transaction(async (tx) => {
    const cur = await getSettings(tx, userId, true);
    const notify = applyNotifyPatch(cur.notify, p.data);
    await saveSettings(tx, userId, { ...cur, notify }, { notify });
    return notify;
  });
}

/** The user's notification prefs (defaults when unreadable: rather notify than go silent). */
export async function notifyPrefs(db: Pick<Db, "select">, userId: string): Promise<NotifyPrefs> {
  try { return (await getSettings(db, userId)).notify; } catch { return DEFAULT_NOTIFY_PREFS; }
}
