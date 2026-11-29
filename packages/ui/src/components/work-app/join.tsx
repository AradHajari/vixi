"use client";
// /app/work/join?token=… : accept an invite from the email link. Without a token: the invites waiting for this account.
import { useRouter, useSearchParams } from "../../platform/router";
import { useState } from "react";
import { HermesApiError } from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { useApp } from "../app/app-root";
import { Glyph } from "./glyphs";
import { Btn, BtnLink, ROLE_LABEL } from "./kit";
import { setOrg, useOrgState } from "./org";
import { PendingInvites } from "./pending-invites";
import { VerifyEmailCard } from "./verify-email";
import { useT } from "../i18n/provider";

export function JoinOrg() {
  const t = useT("app.work.join");
  const token = useSearchParams()?.get("token") ?? "";
  const { client, user, signOut } = useApp();
  const router = useRouter();
  const s = useOrgState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ msg: string; wrongEmail: string | null; verify: boolean } | null>(null);
  const [joined, setJoined] = useState<{ org: string; role: string; viewer: boolean; school: boolean } | null>(null);
  async function accept() {
    setBusy(true); setError(null);
    try {
      const cur = await client.work.acceptInvite(token);
      setOrg(cur);
      setJoined({ org: cur.org.name, role: ROLE_LABEL[cur.membership.role] ?? cur.membership.role, viewer: !cur.permissions.includes("chat.personal"), school: cur.org.kind === "school" });
    } catch (e) {
      // "This invite is for x@y" (details.email): offer to switch accounts and come straight back to this link.
      // not_verified (a password sign-up): confirm the address with a code right here, then accept again.
      const api = e instanceof HermesApiError && e.status === 403 ? e : null;
      const wrong = api?.code === "forbidden" && typeof api.details?.email === "string" ? api.details.email : null;
      setError({ msg: errorMessage(e), wrongEmail: wrong, verify: api?.code === "not_verified" });
    } finally { setBusy(false); }
  }
  async function switchAccount() {
    await signOut(`/app/work/join?token=${encodeURIComponent(token)}`);
  }
  return (
    <div className="wk-scroll">
      <div className="page vx-route text-center" data-testid="join">
        <span className="tile tile-lg mx-auto"><Glyph name={joined ? "check" : "briefcase"} /></span>
        {joined ? <>
          <h1 className="page-title mt-4">{t("welcome", { org: joined.org })}</h1>
          {joined.school ? <>
            <p className="page-lead mx-auto">{t("joinedSchool", { role: joined.role.toLowerCase() })}</p>
            <div className="mt-6 flex justify-center"><Btn kind="primary" onClick={() => router.push("/app")}>{t("openApp")}</Btn></div>
          </> : <>
            <p className="page-lead mx-auto">{t(joined.viewer ? "joinedViewer" : "joinedMember", { role: joined.role.toLowerCase() })}</p>
            <div className="mt-6 flex justify-center"><Btn kind="primary" onClick={() => router.push(joined.viewer ? "/app/work/ask" : "/app/work")}>{joined.viewer ? t("ask") : t("openWorkspace")}</Btn></div>
          </>}
        </> : !token ? (s.cur ? <>
          <h1 className="page-title mt-4">{t("already.title", { org: s.cur.org.name })}</h1>
          <div className="mt-6 flex justify-center"><BtnLink href="/app/work" kind="primary">{t("already.open", { org: s.cur.org.name })}</BtnLink></div>
        </> : <>
          <h1 className="page-title mt-4">{t("noToken.title")}</h1>
          <PendingInvites variant="join" />
        </>) : s.cur ? <>
          <h1 className="page-title mt-4">{t("already.title", { org: s.cur.org.name })}</h1>
          <p className="page-lead mx-auto">{t("already.body", { org: s.cur.org.name })}</p>
          <div className="mt-6 flex justify-center"><BtnLink href="/app/work" kind="primary">{t("already.open", { org: s.cur.org.name })}</BtnLink></div>
        </> : <>
          <h1 className="page-title mt-4">{t("invite.title")}</h1>
          <p className="page-lead mx-auto">{t.rich("invite.body", { email: user.email, b: (x) => <span className="font-medium text-text">{x}</span> })}</p>
          {error && (error.verify ? <VerifyEmailCard reason="accept" onVerified={accept} /> : error.wrongEmail ? (
            <div className="card p-4 mt-5 text-start" role="alert" data-testid="wrong-account">
              <p className="font-medium">{t("wrongAccount.title", { email: error.wrongEmail })}</p>
              <p className="text-fs-13 text-muted mt-1">{t("wrongAccount.body", { email: user.email })}</p>
              <div className="mt-4 flex justify-end"><Btn kind="primary" size="sm" onClick={() => void switchAccount()}>{t("wrongAccount.switch")}</Btn></div>
            </div>
          ) : <p className="error-box mt-5 text-start" role="alert">{error.msg}</p>)}
          {!error?.verify && <div className="mt-6 flex justify-center"><Btn kind="primary" busy={busy || s.status === "loading"} onClick={accept}>{t("invite.accept")}</Btn></div>}
        </>}
      </div>
    </div>
  );
}
