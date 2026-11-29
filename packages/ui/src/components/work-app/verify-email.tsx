"use client";
// "Confirm your email" card: invites only open for a proven address, and a password sign-up never proved it. Sends a
// 6-digit code (POST /v1/auth/email/verify/start) and confirms it in place (POST /v1/auth/email/verify), keeping the session
// and password, then calls `onVerified` (the join screens retry the accept / reload the invite list).
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { errorMessage } from "../../lib/hermes";
import { useApp } from "../app/app-root";
import { Glyph } from "./glyphs";
import { Btn } from "./kit";
import { useT } from "../i18n/provider";

// Users confirmed in this tab: the app shell's `user` was loaded before the code was entered.
const confirmed = new Set<string>();
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** True when the signed-in address still needs confirming (false when unknown, e.g. an older server). */
export function useNeedsEmailVerify(): boolean {
  const { user } = useApp();
  const done = useSyncExternalStore(subscribe, () => confirmed.has(user.id), () => confirmed.has(user.id));
  return user.emailVerified === false && !done;
}

export function VerifyEmailCard({ onVerified, reason = "invites" }: { onVerified: () => void | Promise<void>; reason?: "invites" | "accept" }) {
  const t = useT("app.work.verifyEmail");
  const { client, user } = useApp();
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [devCode, setDevCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true); setError(null);
    try {
      const r = await client.sendVerifyEmailCode();
      if (r.verified) { finish(); return; }
      setSent(true); setCode(""); setDevCode(r.devCode ?? null);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  function finish() {
    confirmed.add(user.id);
    for (const f of subs) f();
    void onVerified();
  }
  async function confirm(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await client.verifyEmail(code); finish(); } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }

  return (
    <div className="card p-4 mt-5 text-start" data-testid="verify-email">
      <div className="flex items-start gap-3">
        <span className="tile"><Glyph name="mail" /></span>
        <div className="min-w-0 flex-1">
          <p className="font-medium">{t("title")}</p>
          <p className="text-fs-13 text-muted mt-1">{sent ? t.rich("sent", { email: user.email, b: (x) => <span className="font-medium text-text">{x}</span> }) : t(reason === "accept" ? "bodyAccept" : "body", { email: user.email })}</p>
        </div>
      </div>
      {sent ? (
        <form onSubmit={confirm} className="mt-4 flex flex-wrap items-center gap-2">
          <label htmlFor="verify-code" className="sr-only">{t("code")}</label>
          <input id="verify-code" className="input min-w-0 flex-1 basis-[140px] text-center font-mono tracking-[0.3em]" inputMode="numeric" autoComplete="one-time-code"
            pattern="[0-9]{6}" maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} aria-invalid={!!error} />
          <Btn kind="primary" type="submit" busy={busy} disabled={code.length !== 6}>{t("confirm")}</Btn>
          <Btn kind="ghost" size="sm" disabled={busy} onClick={() => void send()}>{t("resend")}</Btn>
        </form>
      ) : (
        <div className="mt-4 flex justify-end"><Btn kind="primary" size="sm" busy={busy} onClick={() => void send()} data-testid="verify-email-send">{t("send")}</Btn></div>
      )}
      {devCode && <p className="mt-2 text-xs text-warn" data-testid="dev-code">{t("devCode", { code: devCode })}</p>}
      {error && <p className="field-help text-danger-text mt-2" role="alert">{error}</p>}
    </div>
  );
}
