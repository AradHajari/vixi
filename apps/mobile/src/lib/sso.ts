// "Continue with SSO" (CONTRACT §2 "Sign-in"): discover the org by email, open its IdP in the system browser, and come
// back through the same exchange Google sign-in uses (POST /v1/auth/oauth/exchange), here via tavix://auth/callback.
import * as WebBrowser from "expo-web-browser";
import { deviceKey, deviceName, hermes, platform } from "./hermes";
import { parseAuthReturn, SSO_RETURN_URL, ssoAppStartUrl, workApi, type SsoDiscovery } from "./work";

const api = workApi(hermes);
export const ssoDiscover = (email: string): Promise<SsoDiscovery> => api.ssoDiscover(email);

// The exchange is single use; the auth session result and the /auth/callback route may both see it.
const inflight = new Map<string, Promise<void>>();
export function completeSsoExchange(exchange: string): Promise<void> {
  let p = inflight.get(exchange);
  if (!p) {
    p = hermes.oauthExchange(exchange).then(() => undefined);
    inflight.set(exchange, p);
    p.catch(() => inflight.delete(exchange));
  }
  return p;
}

export type SsoOutcome = { ok: true } | { ok: false; cancelled?: boolean; message: string };

/** Opens the IdP; resolves once the session is saved (or with why not). */
export async function signInWithSso(d: SsoDiscovery, email: string): Promise<SsoOutcome> {
  if (!d.sso || !d.startUrl) return { ok: false, message: "Your company doesn't use single sign-on with Vixi AI." };
  const k = await deviceKey();
  const url = ssoAppStartUrl(d.startUrl, { platform, name: deviceName, publicKey: k.publicKey }, email);
  const r = await WebBrowser.openAuthSessionAsync(url, SSO_RETURN_URL);
  if (r.type !== "success") return { ok: false, cancelled: true, message: "Sign-in was cancelled." };
  const { exchange, error } = parseAuthReturn(r.url);
  if (error) return { ok: false, message: error };
  if (!exchange) return { ok: false, message: "Your company's sign-in didn't finish. Try again." };
  try {
    await completeSsoExchange(exchange);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Sign-in link expired. Try again." };
  }
}

/** "Continue with Google" (A3): the same app-return flow as SSO. The server starts Google with `app: true`, so it finishes at tavix://auth/callback. */
export async function signInWithGoogle(): Promise<SsoOutcome> {
  let url: string;
  try { url = (await hermes.oauthStart("google", { app: true })).url; }
  catch (e) { return { ok: false, message: e instanceof Error ? e.message : "Couldn't start Google sign-in. Try again." }; }
  const r = await WebBrowser.openAuthSessionAsync(url, SSO_RETURN_URL);
  if (r.type !== "success") return { ok: false, cancelled: true, message: "Sign-in was cancelled." };
  const { exchange, error } = parseAuthReturn(r.url);
  if (error) return { ok: false, message: error };
  if (!exchange) return { ok: false, message: "Google sign-in didn't finish. Try again." };
  try {
    await completeSsoExchange(exchange);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Sign-in link expired. Try again." };
  }
}
