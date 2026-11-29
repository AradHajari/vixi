// Pure helpers for renaming / deleting chats from the Chats list (the store wraps them with the API call and rollback).
import type { Session } from "@hermes/client";

/** A usable title: trimmed, single-spaced, at most 120 characters; null when empty. */
export function cleanTitle(raw: string): string | null {
  const t = raw.replace(/\s+/g, " ").trim().slice(0, 120);
  return t || null;
}
export const withTitle = (list: Session[], id: string, title: string): Session[] => list.map((s) => (s.id === id ? { ...s, title } : s));
export const withoutSession = (list: Session[], id: string): Session[] => list.filter((s) => s.id !== id);
/** Error text for a failed rename/delete (the instance refuses duplicate titles). */
export function sessionEditError(e: unknown, verb: "rename" | "delete"): string {
  const status = (e as { status?: number } | null)?.status;
  if (verb === "rename" && status === 409) return "Another chat already has that name. Pick a different one.";
  return e instanceof Error && e.message ? e.message : `Couldn't ${verb} the chat. Try again.`;
}

/** Chats whose title or preview contains every word typed (case-insensitive). Blank query = all. */
export function filterSessions<T extends { title?: string | null; preview?: unknown }>(list: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((s) => {
    const hay = `${s.title ?? ""} ${typeof s.preview === "string" ? s.preview : ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
