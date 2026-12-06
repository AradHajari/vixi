/**
 * Hosts and links (vixi/CONTRACT.md). Every outbound URL the site uses lives here or in lib/downloads.ts.
 */
export const SITE_URL = "https://tavix.dev";
/** Accounts, sign in / sign up, billing; "Get Vixi" goes here. */
export const APP_URL = "https://app.tavix.dev";
export const SIGN_IN_URL = APP_URL;
export const SIGN_UP_URL = APP_URL;
/** Vixi's source (this fork of Hermes Agent). */
export const REPO_URL = "https://github.com/AradHajari/vixi";
export const RELEASES_URL = `${REPO_URL}/releases/latest`;
/** Upstream project Vixi is built on (MIT). Text credit only: never its logo. */
export const UPSTREAM_NAME = "Hermes Agent";
export const UPSTREAM_AUTHOR = "Nous Research";
export const UPSTREAM_URL = "https://github.com/NousResearch/hermes-agent";
export const SUPPORT_EMAIL = "support@tavix.dev";
export const PRIVACY_EMAIL = "privacy@tavix.dev";
export const SECURITY_EMAIL = "security@tavix.dev";

/** Absolute URL for a site path. */
export const abs = (path: string) => new URL(path, SITE_URL).toString();
