// QA-147: the "Confirm your email" banner waits until the person has finished a first chat, so a newcomer sees the
// onboarding and the first reply before any chore. The flag is per account and kept in this browser.
import type { SessionActivity } from "@hermes/client";

const key = (userId: string) => `vixi:first-chat-done:${userId}`;

/** A session.activity frame that says a run just ended (a reply landed): not running, not waiting, and the chat has events. */
export function isCompletedChat(a: Pick<SessionActivity, "runState" | "lastSeq">): boolean {
  return a.runState === "completed" || (a.runState === "idle" && a.lastSeq > 0);
}

export function firstChatDone(userId: string): boolean {
  try { return localStorage.getItem(key(userId)) === "1"; } catch { return false; }
}

export function markFirstChatDone(userId: string): void {
  try { localStorage.setItem(key(userId), "1"); } catch { /* storage blocked: the banner shows again next visit */ }
}
