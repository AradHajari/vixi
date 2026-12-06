/**
 * Who may create an account. `VIXI_ALLOWED_EMAILS` is a comma-separated list of addresses
 * (`ada@example.com`) and domains (`@example.com`); empty or unset, sign-up is open (Vixi Cloud).
 * A self-hosted Vixi sets it to the owner, so nobody else can spend the owner's model key.
 */
export function signUpAllowed(email: string, allowList: string | undefined): boolean {
  const entries = (allowList ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (entries.length === 0) return true;
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at <= 0) return false;
  const domain = address.slice(at);
  return entries.some((entry) => (entry.startsWith("@") ? entry === domain : entry === address));
}
