// Undo log + "Changes by Vixi" (docs/TIME.md §2 `changes`, §5.5). Every calendar/todo/automation mutation records
// before/after snapshots here. Undo runs the inverse through the owning service: events via services/calendar (lazy
// import, no cycle), todos/automations through handlers lane B registers with registerUndo().
import type { ChangeActor, ChangeDto } from "@hermes/protocol";
import { and, desc, eq, gte, isNull, lt } from "drizzle-orm";
import type { Ctx } from "../context";
import { changes } from "../db/schema";
import { HttpError } from "../lib/errors";
import { isUuid } from "../lib/validate";

export type ChangeRow = typeof changes.$inferSelect;
export type ChangeEntity = ChangeRow["entity"];
export const CHANGE_RETENTION_MS = 30 * 86_400_000;

export interface RecordChange {
  userId: string; entity: ChangeEntity; entityId: string; op: string; actor: ChangeActor; sessionId?: string | null;
  summary: string; before?: Record<string, unknown> | null; after?: Record<string, unknown> | null;
}

export type UndoHandler = (ctx: Ctx, userId: string, change: ChangeRow) => Promise<void>;
const handlers = new Map<ChangeEntity, UndoHandler>();
/** Lane B: `registerUndo("todo", fn)` / `registerUndo("automation", fn)`. Events are registered by services/calendar. */
export function registerUndo(entity: ChangeEntity, fn: UndoHandler) { handlers.set(entity, fn); }
/** Ops a handler cannot invert (checked for canUndo). */
const NOT_UNDOABLE = new Set(["undo", "sync"]);

export async function recordChange(ctx: Ctx, c: RecordChange): Promise<string> {
  const [row] = await ctx.db.insert(changes).values({
    userId: c.userId, entity: c.entity, entityId: c.entityId, op: c.op, actor: c.actor, sessionId: c.sessionId ?? null, summary: c.summary.slice(0, 300),
    before: c.before ?? null, after: c.after ?? null, createdAt: new Date(ctx.clock.now()),
  }).returning({ id: changes.id });
  return row!.id;
}

export function changeDto(r: ChangeRow, now: number): ChangeDto {
  return {
    id: r.id, entity: r.entity, entityId: r.entityId, actor: r.actor, sessionId: r.sessionId, summary: r.summary, createdAt: r.createdAt.toISOString(),
    undoneAt: r.undoneAt?.toISOString() ?? null,
    canUndo: !r.undoneAt && !NOT_UNDOABLE.has(r.op) && now - r.createdAt.getTime() < CHANGE_RETENTION_MS && (r.entity === "event" || handlers.has(r.entity)) && r.actor !== "provider",
  };
}

export async function listChanges(ctx: Ctx, userId: string, q: { entity?: string; entityId?: string; sessionId?: string; actor?: string; limit?: number } = {}): Promise<ChangeDto[]> {
  const conds = [eq(changes.userId, userId), gte(changes.createdAt, new Date(ctx.clock.now() - CHANGE_RETENTION_MS))];
  if (q.entity === "event" || q.entity === "todo" || q.entity === "automation") conds.push(eq(changes.entity, q.entity));
  if (q.entityId) conds.push(eq(changes.entityId, q.entityId));
  if (q.sessionId) conds.push(eq(changes.sessionId, q.sessionId));
  if (q.actor === "user" || q.actor === "agent" || q.actor === "automation") conds.push(eq(changes.actor, q.actor));
  const rows = await ctx.db.select().from(changes).where(and(...conds)).orderBy(desc(changes.createdAt), desc(changes.seq)).limit(Math.min(200, q.limit ?? 50));
  const now = ctx.clock.now();
  return rows.map((r) => changeDto(r, now));
}

/** Inverts one change. 404 unknown, 409 already undone / not undoable. */
export async function undoChange(ctx: Ctx, userId: string, changeId: string): Promise<ChangeDto> {
  if (!isUuid(changeId)) throw new HttpError(404, "not_found", "Change not found");
  const [r] = await ctx.db.select().from(changes).where(and(eq(changes.id, changeId), eq(changes.userId, userId)));
  if (!r) throw new HttpError(404, "not_found", "Change not found");
  if (!changeDto(r, ctx.clock.now()).canUndo) throw new HttpError(409, "conflict", r.undoneAt ? "Already undone." : "This change can't be undone.");
  // Claim it first so a double tap can't run the inverse twice.
  const [claimed] = await ctx.db.update(changes).set({ undoneAt: new Date(ctx.clock.now()) }).where(and(eq(changes.id, r.id), isNull(changes.undoneAt))).returning();
  if (!claimed) throw new HttpError(409, "conflict", "Already undone.");
  try {
    if (r.entity === "event" && !handlers.has("event")) await import("./calendar/undo");
    const h = handlers.get(r.entity);
    if (!h) throw new HttpError(409, "conflict", "This change can't be undone.");
    await h(ctx, userId, r);
  } catch (e) {
    await ctx.db.update(changes).set({ undoneAt: null }).where(eq(changes.id, r.id));
    throw e;
  }
  return changeDto(claimed, ctx.clock.now());
}

export async function purgeChanges(ctx: Ctx) {
  await ctx.db.delete(changes).where(lt(changes.createdAt, new Date(ctx.clock.now() - CHANGE_RETENTION_MS)));
}
