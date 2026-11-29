// Who may see what (contract §0 Permissions): owner-scoped study objects, class objects by class_members.role.
import { and, eq } from "drizzle-orm";
import type { Db } from "../../db";
import { classes, classMembers } from "../../db/schema";
import { forbidden, notFound } from "../../lib/errors";

export type ClassRole = "teacher" | "student" | "ta";
export type ClassRow = typeof classes.$inferSelect;
export const isStaff = (r: ClassRole | null | undefined): r is "teacher" | "ta" => r === "teacher" || r === "ta";

export async function classRole(db: Db, classId: string | null | undefined, userId: string): Promise<ClassRole | null> {
  if (!classId) return null;
  const [m] = await db.select({ role: classMembers.role }).from(classMembers)
    .where(and(eq(classMembers.classId, classId), eq(classMembers.userId, userId), eq(classMembers.status, "active")));
  return m?.role ?? null;
}

/** The class and the caller's role; 404 for non-members, 403 when `staff` is required and the caller is a student. */
export async function requireClass(db: Db, classId: string, userId: string, o: { staff?: boolean; teacher?: boolean } = {}): Promise<{ cls: ClassRow; role: ClassRole }> {
  const [cls] = await db.select().from(classes).where(eq(classes.id, classId));
  const role = cls ? await classRole(db, classId, userId) : null;
  if (!cls || !role) throw notFound("Class not found");
  if (o.teacher && role !== "teacher") throw forbidden("Teachers only");
  if (o.staff && !isStaff(role)) throw forbidden("Teachers only");
  return { cls, role };
}

/** Owner, or (for class objects) any active member; returns the role for key/answer decisions. */
export async function canReadObject(db: Db, row: { ownerId: string; classId: string | null }, userId: string): Promise<{ owner: boolean; role: ClassRole | null } | null> {
  if (row.ownerId === userId) return { owner: true, role: await classRole(db, row.classId, userId) };
  const role = await classRole(db, row.classId, userId);
  return role ? { owner: false, role } : null;
}

/** Owner or a teacher/TA of the object's class may change it. */
export async function canWriteObject(db: Db, row: { ownerId: string; classId: string | null }, userId: string): Promise<boolean> {
  if (row.ownerId === userId) return true;
  return isStaff(await classRole(db, row.classId, userId));
}

/**
 * The caller's role on an assignment. A personal grading batch (no class, contract §2.9) belongs to its creator alone:
 * they act as its teacher, everyone else gets null (404).
 */
export async function assignmentRole(db: Db, a: { classId: string | null; createdBy: string }, userId: string): Promise<ClassRole | null> {
  if (!a.classId) return a.createdBy === userId ? "teacher" : null;
  return classRole(db, a.classId, userId);
}
