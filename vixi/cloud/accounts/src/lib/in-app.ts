/**
 * "Inside the Vixi apps" for the store rules (CONTRACT.md "In-app purchases"): the app's WebView
 * puts `VixiApp` in its user agent, and pages the app opens in an in-app browser (plain Safari or
 * Chrome user agent) carry `?client=vixi-app`, which src/proxy.ts turns into the `vixi_client=app`
 * cookie. Inside the apps, accounts pages offer no Stripe checkout, billing portal or purchase link.
 */

export const IN_APP_COOKIE = "vixi_client";
export const IN_APP_COOKIE_VALUE = "app";
export const IN_APP_QUERY = { key: "client", value: "vixi-app" } as const;
export const IN_APP_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

interface HeaderSource {
  get(name: string): string | null;
}

interface CookieSource {
  get(name: string): { value: string } | undefined;
}

export function isInApp(headers: HeaderSource, cookies?: CookieSource): boolean {
  if (headers.get("user-agent")?.includes("VixiApp")) return true;
  if (cookies) return cookies.get(IN_APP_COOKIE)?.value === IN_APP_COOKIE_VALUE;
  return cookieHeaderHas(headers.get("cookie"));
}

function cookieHeaderHas(header: string | null): boolean {
  if (!header) return false;
  return header.split(";").some((part) => {
    const [name, ...rest] = part.split("=");
    return name?.trim() === IN_APP_COOKIE && rest.join("=").trim() === IN_APP_COOKIE_VALUE;
  });
}
