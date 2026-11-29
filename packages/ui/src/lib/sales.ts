// Sales contact shared by the website (/trust, /pricing, /for/schools) and the app (plan locks, seat top-ups that need
// a contract). The mailbox must exist before those pages go live (see the ENT-E4.3 report).
export const SALES_EMAIL = "sales@tavix.dev";

/** mailto: link with a subject (the subject is localized by the caller). */
export const mailto = (to: string, subject?: string) => `mailto:${to}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`;

/** mailto: the sales team with a subject. */
export const salesMailto = (subject: string) => mailto(SALES_EMAIL, subject);
