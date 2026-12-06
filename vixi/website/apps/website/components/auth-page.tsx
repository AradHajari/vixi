/**
 * The sign-in / sign-up page body. AuthForm reads the query (?next, ?for, ?plan…), so on these prerendered pages it
 * renders only in the browser; the Suspense fallback is its header (Vixi, title, sub) rendered on the server with
 * the same classes, so the largest text paints with the HTML instead of after hydration (LCP) and nothing above the
 * form moves when the form replaces it (CLS). The query-specific titles (?for=student, work plans) swap in on hydration.
 */
import { Suspense } from "react";
import { AuthForm } from "@vixi/ui/components/auth-form";
import { Vixi } from "@vixi/ui/components/brand/vixi";
import { NextSearchParams } from "@/components/next-search-params";
import { getT } from "@/lib/i18n/server";

export async function AuthHeadFallback({ mode }: { mode: "signin" | "signup" }) {
  const t = await getT(`auth.${mode}`);
  return (
    <div className="au" data-testid="auth-fallback">
      <div className="au-card">
        <header className="au-head">
          <Vixi state="wave" size={88} priority />
          <h1 className="au-title">{t("title")}</h1>
          <p className="au-sub">{t("sub")}</p>
        </header>
      </div>
    </div>
  );
}

export function AuthPage({ mode }: { mode: "signin" | "signup" }) {
  return (
    <Suspense fallback={<AuthHeadFallback mode={mode} />}>
      <NextSearchParams><AuthForm mode={mode} /></NextSearchParams>
    </Suspense>
  );
}
