"use client";
import Link from "./i18n/link";
import { useRouter, useSearchParams } from "../platform/router";
import { useEffect, useRef, useState } from "react";
import { errorMessage, getHermes, needsUpdate } from "../lib/hermes";
import { safeNext } from "../lib/format";
import { safeDetail } from "../lib/safe-detail";
import { OAUTH_EDU_ROLE_KEY, finishAuth, isPickableRole } from "../lib/edu-signup";
import type { EduProfileRole } from "@hermes/protocol";
import { OAUTH_NEXT_KEY } from "./auth-form";
import { useT } from "./i18n/provider";
import { ErrorBox, Orb, Spinner } from "./ui";

/**
 * Landing page for Google and enterprise SSO sign-in: the API redirects here with a one-time `exchange` code
 * (5 min, single use), or with `error` when the sign-in was refused (shown as a quoted detail, never as our own message).
 */
export function OAuthCallback() {
  const router = useRouter();
  const t = useT("auth.callback");
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  // `?error=` is attacker-controllable (anyone can link to this page): it is only ever shown as a plain, quoted detail.
  const [detail, setDetail] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // React strict mode runs effects twice; the exchange code is single use.
    started.current = true;
    const exchange = params.get("exchange");
    const failed = params.get("error");
    // An empty stored next = chat.
    let explicitNext: string | null = null;
    let role: EduProfileRole | null = null;
    let mode: "signin" | "signup" = "signin";
    try {
      const n = sessionStorage.getItem(OAUTH_NEXT_KEY);
      explicitNext = n ? safeNext(n) : null;
      const [m, r] = (sessionStorage.getItem(OAUTH_EDU_ROLE_KEY) ?? "").split(":");
      if (isPickableRole(r)) { role = r; mode = m === "signup" ? "signup" : "signin"; }
      sessionStorage.removeItem(OAUTH_NEXT_KEY); sessionStorage.removeItem(OAUTH_EDU_ROLE_KEY);
    } catch { /* storage blocked */ }
    if (failed) { window.history.replaceState(null, "", "/auth/callback"); setDetail(safeDetail(failed)); setError(t("failed")); return; }
    if (!exchange) { setError(t("missingCode")); return; }
    // Drop the code from the address bar and history before using it.
    window.history.replaceState(null, "", "/auth/callback");
    getHermes()
      .then(async (h) => { await h.client.oauthExchange(exchange); return finishAuth(h.client, { role, mode, explicitNext }); })
      .then((to) => router.replace(to), (e) => setError(errorMessage(e)));
  }, [params, router, t]);

  return (
    <div className="w-full max-w-[400px] text-center">
      <div className="mb-6 flex flex-col items-center">
        <Orb size={44} />
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">{error ? t("failed") : t("signingIn")}</h1>
      </div>
      {error ? (
        <div className="space-y-4">
          {detail ? <p className="text-sm text-muted" data-testid="callback-detail">“{detail}”</p>
            : <ErrorBox onRetry={needsUpdate(error) ? () => location.assign("/signin") : undefined}>{error}</ErrorBox>}
          <Link href="/signin" className="btn btn-primary w-full">{t("back")}</Link>
        </div>
      ) : (
        <div className="flex justify-center"><Spinner /></div>
      )}
    </div>
  );
}
