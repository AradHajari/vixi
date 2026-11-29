// Account deletion from Settings. The client calls DELETE /v1/me (HermesClient.deleteAccount); the production control
// service does not have that route yet (docs/handoffs/release-blockers.md), so a 404 / 405 / 501 means "ask support".
import { uiText } from "./ui-text";

export const DELETE_SUPPORT_COPY = "Deleting your account isn’t available in the app yet. Email support@tavix.dev from your account email and we’ll delete it.";

/** The confirmation is typing the account email (case-insensitive, trimmed). */
export const emailMatches = (typed: string, email: string) => !!typed.trim() && typed.trim().toLowerCase() === email.trim().toLowerCase();

export type DeleteOutcome = { kind: "unsupported"; message: string } | { kind: "error"; message: string };

/** Maps a failed delete to what the sheet shows. `message` is the server's own text for real errors. */
export function deleteOutcome(err: unknown): DeleteOutcome {
  const status = typeof err === "object" && err && "status" in err ? Number((err as { status: unknown }).status) : NaN;
  if (status === 404 || status === 405 || status === 501) return { kind: "unsupported", message: uiText("accountDelete.unsupported", DELETE_SUPPORT_COPY) };
  return { kind: "error", message: err instanceof Error ? err.message : uiText("accountDelete.failed", "Couldn’t delete the account.") };
}
