import type { CredentialRequest } from "@hermes/protocol";

/** Fold credential requests into the on-screen queue. Pending ones are queued (unless already handled or queued);
 *  anything else (declined, fulfilled, expired, superseded elsewhere) closes its sheet. */
export function mergeCredentialQueue(queue: CredentialRequest[], incoming: CredentialRequest[], handled: ReadonlySet<string>): CredentialRequest[] {
  const closed = new Set(incoming.filter((r) => r.status !== "pending").map((r) => r.id));
  const kept = closed.size ? queue.filter((q) => !closed.has(q.id)) : queue;
  const added = incoming.filter((r) => r.status === "pending" && !handled.has(r.id) && !kept.some((x) => x.id === r.id));
  return added.length || kept.length !== queue.length ? [...kept, ...added] : queue;
}
