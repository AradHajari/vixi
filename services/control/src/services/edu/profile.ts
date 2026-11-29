// Learner profile (docs/education/CONTRACT.md §2.8): what someone is here for, chosen at sign-up (/signup?for=…) or in
// the Learn first-run. Owner-only; no row = the defaults below.
import type { EduProfile, EduProfilePatch } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { eduProfiles } from "../../db/schema";

const now = (ctx: Ctx) => new Date(ctx.clock.now());
type Row = typeof eduProfiles.$inferSelect;

export const EMPTY_PROFILE: EduProfile = { role: null, level: null, subjects: [], under13: false, onboardedAt: null, updatedAt: null };

const dto = (r: Row | undefined): EduProfile => (r ? {
  role: r.role ?? null, level: r.level ?? null, subjects: r.subjects ?? [], under13: r.under13,
  onboardedAt: r.onboardedAt?.toISOString() ?? null, updatedAt: r.updatedAt.toISOString(),
} : { ...EMPTY_PROFILE });

export async function getProfile(ctx: Ctx, userId: string): Promise<EduProfile> {
  const [r] = await ctx.db.select().from(eduProfiles).where(eq(eduProfiles.userId, userId));
  return dto(r);
}

export async function updateProfile(ctx: Ctx, userId: string, p: EduProfilePatch): Promise<EduProfile> {
  const t = now(ctx);
  const set: Partial<typeof eduProfiles.$inferInsert> = { updatedAt: t };
  if (p.role !== undefined) set.role = p.role;
  if (p.level !== undefined) set.level = p.level;
  if (p.subjects !== undefined) set.subjects = [...new Set(p.subjects.map((s) => s.trim()))];
  if (p.under13 !== undefined) set.under13 = p.under13;
  if (p.onboarded !== undefined) set.onboardedAt = p.onboarded ? t : null;
  const [r] = await ctx.db.insert(eduProfiles).values({ userId, ...set, createdAt: t })
    .onConflictDoUpdate({ target: eduProfiles.userId, set }).returning();
  return dto(r);
}

/** Self-declared under 13 on the person's own profile (the agent's safety context reads it with the school flag). */
export async function selfUnder13(ctx: Ctx, userId: string): Promise<boolean> {
  const [r] = await ctx.db.select({ under13: eduProfiles.under13 }).from(eduProfiles).where(eq(eduProfiles.userId, userId));
  return !!r?.under13;
}
