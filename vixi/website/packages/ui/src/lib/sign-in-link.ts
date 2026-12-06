// Where a signed-out /app page sends you: the sign-in page, with the page you were on as `next` (path, query and hash),
// so an invite link (?token=…) or a deep link into a section (/app/settings#usage) survives the trip (QA #95).

export function signInHref(here: { pathname?: string | null; search?: string; hash?: string }, reason?: "signed_out"): string {
  const next = `${here.pathname || "/app"}${here.search ?? ""}${here.hash ?? ""}`;
  return `/signin?next=${encodeURIComponent(next)}${reason ? `&reason=${reason}` : ""}`;
}
