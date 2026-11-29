/**
 * Which link clicks in an installed app (desktop/mobile shell) leave for the system browser: other origins,
 * target=_blank, marketing pages, and downloads from the web origin (installers, the Chrome extension zip), which the
 * webview cannot save. Same-origin downloads (blob:/data: exports, files in the app bundle) stay with the webview.
 * Returns the URL to open externally, or null to let the webview handle the click.
 */
export function externalLinkTarget(
  link: { href: string; download: boolean; target: string },
  page: { href: string; origin: string },
  webOrigin: string,
  isAppPath: (path: string) => boolean,
): string | null {
  const u = new URL(link.href, page.href);
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const sameOrigin = u.origin === page.origin;
  if (sameOrigin && link.download) return null;
  if (sameOrigin && link.target !== "_blank" && isAppPath(u.pathname)) return null;
  return sameOrigin ? new URL(u.pathname + u.search + u.hash, webOrigin).href : u.href;
}

export { OAUTH_HOSTS, isOAuthUrl } from "@hermes/protocol";
