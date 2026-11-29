// Chats tab search: the local title/preview filter merged with the instance's full-text hits (client.searchSessions).
// Local matches come first (instant, and they still work offline), then chats only the message text matched. A hit for
// a chat the list does not have yet still shows, from the hit's own title, and opens that chat.
import type { Session, SessionSearchHit } from "@hermes/client";
import { filterSessions } from "./sessionEdit";

/** A row in the search results: the chat, plus the matched message text when the server found one. */
export type SearchRow = Session & { snippet?: string };

/** Full-text search runs from two typed characters. */
export const searchable = (query: string) => query.trim().length >= 2;

/** `hits` null = no server answer (not searched yet, offline, or the call failed): the local filter alone. */
export function mergeSearch(all: Session[], query: string, hits: SessionSearchHit[] | null): SearchRow[] {
  const local = filterSessions(all, query);
  if (!hits?.length) return local;
  const snippetOf = new Map<string, string>();
  for (const h of hits) if (h.snippet && !snippetOf.has(h.sessionId)) snippetOf.set(h.sessionId, h.snippet);
  const withSnippet = (s: Session): SearchRow => (snippetOf.has(s.id) ? { ...s, snippet: snippetOf.get(s.id) } : s);
  const rows = local.map(withSnippet);
  const shown = new Set(rows.map((s) => s.id));
  const byId = new Map(all.map((s) => [s.id, s]));
  for (const h of hits) {
    if (shown.has(h.sessionId)) continue;
    shown.add(h.sessionId);
    const known = byId.get(h.sessionId);
    rows.push(known ? withSnippet(known) : { id: h.sessionId, title: h.title, ...(h.lastActive !== null ? { last_active: h.lastActive } : {}), ...(h.snippet ? { snippet: h.snippet } : {}) });
  }
  return rows;
}
