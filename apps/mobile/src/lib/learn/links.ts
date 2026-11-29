// Phone-as-camera links (docs/education/CONTRACT.md §2.3, §7): what the Scan button accepts and where deep links go.
// Pure: no React Native imports, unit tested.

/** Web origins of capture links (`/c/<token>`): the site and the web app, production and staging. */
export const CAPTURE_ORIGINS = ["https://tavix.dev", "https://www-staging.vixi.example", "https://app.tavix.dev", "https://app-staging.vixi.example"] as const;
/** Capture tokens are 32 random bytes in base64url (43 chars); accept a little slack for other encodings. */
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

const originOf = (u: string) => {
  const m = /^(https?:\/\/[^/?#]+)/i.exec(u.trim());
  return m ? m[1]!.toLowerCase() : null;
};

/**
 * The capture token in a scanned QR code or an opened link, or null when it isn't a Vixi AI capture link.
 * Accepts `https://tavix.dev/c/<token>` (and staging), the same path on any of `origins` (the mock web origin in tests),
 * the app scheme (`hermes://learn/capture/<token>`, `hermes://c/<token>`) and a bare token.
 */
export function captureTokenFrom(data: string, origins: readonly string[] = []): string | null {
  const s = data.trim();
  if (TOKEN_RE.test(s) && s.length >= 32) return s;
  const allowed = new Set([...CAPTURE_ORIGINS, ...origins].map((o) => originOf(o)).filter(Boolean) as string[]);
  let path: string | null = null;
  const origin = originOf(s);
  if (origin) {
    if (!allowed.has(origin)) return null;
    path = s.slice(origin.length);
  } else {
    const m = /^(?:hermes|tavix):\/\/\/?(.*)$/i.exec(s);
    if (!m) return null;
    path = `/${m[1]!}`;
  }
  path = path.split(/[?#]/)[0]!.replace(/\/+$/, "");
  const m = /^\/(?:c|learn\/capture)\/([^/]+)$/.exec(path);
  if (!m) return null;
  const tok = decodeURIComponent(m[1]!);
  return TOKEN_RE.test(tok) ? tok : null;
}

/** In-app route for a capture token. */
export const captureRoute = (token: string) => `/learn/capture/${encodeURIComponent(token)}`;

/** Expo-router route for a tavix-* chat link (kind + id from parseEduLink). */
export function eduRoute(kind: string, id: string): string | null {
  switch (kind) {
    case "quiz": case "test": return `/learn/quiz/${id}`;
    case "deck": return `/learn/review?deckId=${id}`;
    case "notes": return `/learn/notes/${id}`;
    case "plan": return `/learn/plan/${id}`;
    case "set": return `/learn/set/${id}`;
    // Personal edition: a grading batch opens its review queue from the chat card; there is no assignment page.
    case "assignment": case "batch": return `/learn/grade/${id}`;
    default: return null;
  }
}

/** Join codes: 8 chars from A-Z without I/O and 2-9 (JOIN_CODE_RE); people type them with spaces or dashes. */
export function normalizeJoinCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
}
