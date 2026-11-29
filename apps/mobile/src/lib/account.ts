// Account deletion helpers (App Store guideline 5.1.1(v)): the user confirms by typing their own email.
export const emailConfirms = (typed: string, actual: string | null | undefined): boolean =>
  !!actual && typed.trim().length > 0 && typed.trim().toLowerCase() === actual.trim().toLowerCase();

export const DELETE_ACCOUNT_WARNING =
  "This permanently deletes your Vixi AI account, your Vixi and everything it has stored for you, on every device. It cannot be undone. " +
  "If you pay for a plan, cancel it in Billing first.";

/** Plain-language reason a deletion failed (the server route may not be deployed yet). */
export function deleteAccountError(e: unknown): string {
  const status = (e as { status?: number } | null)?.status;
  if (status === 404 || status === 405) return "Account deletion isn't available from the app yet. Email support@tavix.dev and we'll delete it for you.";
  return e instanceof Error && e.message ? e.message : "Couldn't delete the account. Try again.";
}
