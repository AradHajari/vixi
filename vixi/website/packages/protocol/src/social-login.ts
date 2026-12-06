// "Continue with Google / Apple" next to a website password (QA-160). Many sites sign people in with a social account, so
// no password exists. The user signs in on the real site themselves in the Vixi browser view (takeover) and Vixi keeps that
// browser session; Vixi never sees the social account's password. Data only: add a site by adding a row.

export const SOCIAL_PROVIDERS = ["google", "apple", "facebook", "microsoft"] as const;
export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number];
export const SOCIAL_PROVIDER_NAMES: Record<SocialProvider, string> = { google: "Google", apple: "Apple", facebook: "Facebook", microsoft: "Microsoft" };

/** Offered on every site. */
export const DEFAULT_SOCIAL_PROVIDERS: readonly SocialProvider[] = ["google", "apple"];

/** Registrable domain -> EXTRA providers shown after Google and Apple, which every site gets (a site that lacks one just
 *  lands the user on its own sign-in page, where they choose). Order = button order. */
export const SITE_SOCIAL_PROVIDERS: Record<string, readonly SocialProvider[]> = {
  "instacart.com": ["google", "apple", "facebook"],
  "uber.com": ["google", "apple", "facebook"],
  "ubereats.com": ["google", "apple", "facebook"],
  "doordash.com": ["google", "apple", "facebook"],
  "lyft.com": ["google", "apple", "facebook"],
  "airbnb.com": ["google", "apple", "facebook"],
  "spotify.com": ["google", "apple", "facebook"],
  "pinterest.com": ["google", "apple", "facebook"],
  "linkedin.com": ["google", "apple"],
  "zoom.us": ["google", "apple", "facebook", "microsoft"],
  "canva.com": ["google", "apple", "facebook", "microsoft"],
  "notion.so": ["google", "apple"],
  "dropbox.com": ["google", "apple"],
  "slack.com": ["google", "apple"],
};

function hostOf(site: string): string {
  const s = site.trim().toLowerCase();
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, ""); } catch { return s; }
}

/** The social sign-ins to offer for a site (a host or an origin): Google and Apple always, then the map's extras for it or a parent domain. */
export function socialProvidersFor(site: string | null | undefined): SocialProvider[] {
  const host = hostOf(site ?? "");
  if (!host) return [];
  const parts = host.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const row = SITE_SOCIAL_PROVIDERS[parts.slice(i).join(".")];
    if (row) return [...new Set([...DEFAULT_SOCIAL_PROVIDERS, ...row])];
  }
  return [...DEFAULT_SOCIAL_PROVIDERS];
}

export function isSocialProvider(v: unknown): v is SocialProvider {
  return typeof v === "string" && (SOCIAL_PROVIDERS as readonly string[]).includes(v);
}

/** How the user signs in to a saved site: a password, a social account, or their own browser sign-in (Saved site logins card). */
export type SiteLoginMethod = "password" | SocialProvider | "browser";
export interface SiteLoginRow { id: string; site: string; method: SiteLoginMethod; savedAt: string; hasSession: boolean }

/** A website typed on the Connections card -> its host ("https://www.Instacart.com/login" -> "instacart.com"); "" if it is not one. */
export function siteHostFromInput(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (!s || /\s/.test(s)) return "";
  let host = "";
  try { host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, ""); } catch { return ""; }
  return /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?\.[a-z]{2,}$/.test(host) ? host : "";
}

/** Known sites matching what the user has typed so far (for suggestions): hosts of the map that start with or contain it. */
export function siteSuggestions(raw: string, limit = 6): string[] {
  const q = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "");
  const all = Object.keys(SITE_SOCIAL_PROVIDERS);
  if (!q) return all.slice(0, limit);
  return [...all.filter((h) => h.startsWith(q)), ...all.filter((h) => !h.startsWith(q) && h.includes(q))].slice(0, limit);
}
