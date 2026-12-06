// Pure helpers for class invites (invites.tsx). No React.
import type { ClassInvite } from "@hermes/protocol";

/** What the app-wide notice says: nothing, one named class, or a count. */
export const inviteNotice = (list: ClassInvite[]): "one" | "many" | null => (list.length === 0 ? null : list.length === 1 ? "one" : "many");

/** After answering one invite: the rest, and the next one to show in the open sheet (null closes it). */
export function afterAnswer(list: ClassInvite[], classId: string) {
  const rest = list.filter((i) => i.classId !== classId);
  return { rest, next: rest[0] ?? null };
}
