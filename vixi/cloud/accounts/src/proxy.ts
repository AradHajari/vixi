import { NextResponse, type NextRequest } from "next/server";
import { IN_APP_COOKIE, IN_APP_COOKIE_MAX_AGE, IN_APP_COOKIE_VALUE } from "@/lib/in-app";

/**
 * Remembers that pages are being shown inside the Vixi apps' in-app browser: a page opened with
 * `?client=vixi-app` sets the `vixi_client=app` cookie (src/lib/in-app.ts), and this request
 * already sees it. The matcher limits it to page requests that carry the query.
 */
export function proxy(req: NextRequest): NextResponse {
  const headers = new Headers(req.headers);
  const cookie = `${IN_APP_COOKIE}=${IN_APP_COOKIE_VALUE}`;
  headers.set("cookie", headers.get("cookie") ? `${headers.get("cookie")}; ${cookie}` : cookie);
  const res = NextResponse.next({ request: { headers } });
  res.cookies.set(IN_APP_COOKIE, IN_APP_COOKIE_VALUE, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: IN_APP_COOKIE_MAX_AGE,
  });
  return res;
}

// Static literals only (Next reads this at build time); keep in step with IN_APP_QUERY.
export const config = {
  matcher: [
    {
      source: "/((?!api/|_next/|\\.well-known/).*)",
      has: [{ type: "query", key: "client", value: "vixi-app" }],
    },
  ],
};
