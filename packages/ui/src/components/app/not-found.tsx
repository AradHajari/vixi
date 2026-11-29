"use client";
// An app URL that matches no page: Vixi drooping, what happened in one line, one way out (to Chat).
import Link from "../../platform/router";
import { Vixi } from "../brand/mascot";
import { useT } from "../i18n/provider";

export function AppNotFound() {
  const t = useT("app.common");
  const nav = useT("app.nav");
  return (
    <div className="app-scroll">
      <div className="page flex min-h-full flex-col items-center justify-center text-center" data-testid="app-not-found">
        <Vixi state="error" size={112} />
        <h1 className="page-title mt-6 !text-fs-24 !leading-[30px]">{t.has("notFoundTitle") ? t("notFoundTitle") : "Page not found"}</h1>
        <p className="mt-2 max-w-[40ch] text-fs-15 leading-[22px] text-muted">{t("notFound")}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Link href="/app" className="btn btn-primary">{t.has("notFoundAction") ? t("notFoundAction") : nav("items.chat")}</Link>
        </div>
      </div>
    </div>
  );
}
