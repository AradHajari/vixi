// Mock of POST /v1/feedback (problem reports sent from the apps by shake-to-report). In memory; never use in production.
// Contract (docs/handoffs/trust-server-todo.md): signed in; `note` 1..2000 chars; `env` object of short strings/booleans;
// optional `screenshot` {mime: image/jpeg|image/png, base64 <= 2 MB}; Idempotency-Key (= body.id) makes a repeat a no-op.

export interface StoredFeedback { id: string; userId: string; at: string; note: string; env: Record<string, unknown>; screenshotBytes: number; kind: "problem" | "content"; messageId: string | null }
type Result = { id: string; created: boolean } | { error: string; message: string; status: number };

const MAX_NOTE = 2000;
const MAX_B64 = 2_000_000;
const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
/** Anything that looks like a credential is refused rather than stored. */
const SECRET_RE = /bearer\s+[a-z0-9._~+/=-]{8,}|eyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}|\bsk[-_][a-z0-9_-]{12,}/i;

export function createFeedback() {
  const byId = new Map<string, StoredFeedback>();
  return {
    accept(userId: string, idemHeader: string | string[] | undefined, b: Record<string, unknown>): Result {
      const id = typeof b.id === "string" ? b.id : "";
      if (!ID_RE.test(id)) return { status: 400, error: "invalid", message: "id must be 6-64 letters, digits, - or _." };
      const idem = Array.isArray(idemHeader) ? idemHeader[0] : idemHeader;
      if (idem !== undefined && idem !== id) return { status: 400, error: "invalid", message: "Idempotency-Key must equal id." };
      const key = `${userId}:${id}`;
      if (byId.has(key)) return { id, created: false };
      const kind = b.kind === "content" ? "content" : "problem";
      const messageId = typeof b.messageId === "string" ? b.messageId : "";
      // "Report this answer": the message id is enough; the note is optional (the user's own words, never the answer text).
      if (kind === "content" && (!messageId || messageId.length > 128)) return { status: 400, error: "invalid", message: "messageId is required." };
      const note = typeof b.note === "string" ? b.note.trim() : "";
      if (!note && kind !== "content") return { status: 400, error: "invalid", message: "Tell us what went wrong." };
      if (note.length > MAX_NOTE) return { status: 400, error: "invalid", message: `Keep it under ${MAX_NOTE} characters.` };
      if (!b.env || typeof b.env !== "object" || Array.isArray(b.env)) return { status: 400, error: "invalid", message: "env is required." };
      const env = b.env as Record<string, unknown>;
      for (const [k, v] of Object.entries(env)) {
        if (!(typeof v === "boolean" || v === null || (typeof v === "string" && v.length <= 200))) return { status: 400, error: "invalid", message: `env.${k} must be a short string or boolean.` };
      }
      if (SECRET_RE.test(note) || SECRET_RE.test(JSON.stringify(env))) return { status: 400, error: "contains_secret", message: "The report looks like it contains a credential. Remove it and try again." };
      let bytes = 0;
      if (kind === "content" && b.screenshot !== undefined) return { status: 400, error: "invalid", message: "No screenshot with an answer report." };
      if (b.screenshot !== undefined) {
        const sh = b.screenshot as { mime?: unknown; base64?: unknown } | null;
        if (!sh || typeof sh !== "object" || (sh.mime !== "image/jpeg" && sh.mime !== "image/png") || typeof sh.base64 !== "string" || !/^[A-Za-z0-9+/=]+$/.test(sh.base64)) {
          return { status: 400, error: "invalid", message: "screenshot must be a base64 JPEG or PNG." };
        }
        if (sh.base64.length > MAX_B64) return { status: 413, error: "too_large", message: "The screenshot is too large." };
        bytes = Math.floor((sh.base64.length * 3) / 4);
      }
      byId.set(key, { id, userId, at: new Date().toISOString(), note, env, screenshotBytes: bytes, kind, messageId: kind === "content" ? messageId : null });
      return { id, created: true };
    },
    list: (userId: string) => [...byId.values()].filter((f) => f.userId === userId),
  };
}
