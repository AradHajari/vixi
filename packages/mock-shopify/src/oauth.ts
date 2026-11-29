import { createHmac, timingSafeEqual } from "node:crypto";
import { MOCK_SHOP } from "./util.js";

export function oauthHmac(params: Record<string, string>, clientSecret: string): string {
  const message = Object.keys(params).filter((k) => k !== "hmac").sort().map((k) => `${k}=${params[k]}`).join("&");
  return createHmac("sha256", clientSecret).update(message).digest("hex");
}

export function verifyOAuthHmac(params: Record<string, string>, clientSecret: string): boolean {
  const given = params.hmac ?? "";
  const want = oauthHmac(params, clientSecret);
  return given.length === want.length && timingSafeEqual(Buffer.from(given), Buffer.from(want));
}

export interface MockOAuthInstall { code: string; params: Record<string, string>; query: string; searchParams: URLSearchParams }

/** Fabricates the query string Shopify appends to the redirect_uri after the merchant approves the install. */
export function mockOAuthInstall(opts: { clientSecret: string; state: string; shop?: string; code?: string; timestamp?: number; host?: string }): MockOAuthInstall {
  const code = opts.code ?? `mockcode_${Math.abs(hash(opts.state + (opts.shop ?? MOCK_SHOP))).toString(16)}`;
  const params: Record<string, string> = {
    code,
    host: opts.host ?? Buffer.from(`${opts.shop ?? MOCK_SHOP}/admin`).toString("base64"),
    shop: opts.shop ?? MOCK_SHOP,
    state: opts.state,
    timestamp: String(opts.timestamp ?? Math.floor(Date.now() / 1000)),
  };
  params.hmac = oauthHmac(params, opts.clientSecret);
  const searchParams = new URLSearchParams(params);
  return { code, params, query: searchParams.toString(), searchParams };
}

function hash(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return h;
}
