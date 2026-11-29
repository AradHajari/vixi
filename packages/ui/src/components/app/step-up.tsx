"use client";
// "Confirm it's you" IN PLACE, inside the dialog that needs it (adding or removing a passkey): the account password, a code
// emailed to the account, or Google. Nothing navigates and nobody is signed out, so the chat and a pending payment approval
// stay exactly where they were; `onConfirmed` runs once control recorded the confirmation for this device (control
// POST /v1/me/reauth/confirm and /v1/me/reauth/google/start; docs/PAYMENTS.md "Passkey step-up").
import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "../../lib/hermes";
import { safeOpenUrl } from "../../lib/safe-open";
import { getHost } from "../../platform/host";
import { useT } from "../i18n/provider";
import { ErrorBox, Spinner } from "../ui";
import { useApp } from "./app-root";
import { Icon } from "./icons";

const GOOGLE_POLL_MS = 2000;
/** The Google confirmation link lives 10 minutes (control services/reauth.ts); stop waiting after that. */
const GOOGLE_WAIT_MS = 10 * 60_000;

export function StepUpPanel({ methods, onConfirmed, onPasskey, busy: outerBusy = false }: {
  methods: readonly string[];
  /** The confirmation is recorded; `via` is how. Google resolves with no click (a popup finished), the others on the click. */
  onConfirmed: (via: "password" | "email_code" | "google") => void;
  /** When set and `methods` has "passkey": a "Confirm with a passkey" button that runs this (it must throw or resolve). */
  onPasskey?: () => Promise<void>;
  busy?: boolean;
}) {
  const t = useT("app.payments.stepUp");
  const { client } = useApp();
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [google, setGoogle] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const done = useRef(onConfirmed);
  done.current = onConfirmed;
  const disabled = busy || outerBusy;

  // Google runs in a popup (web) or the system browser (apps); this device counts as confirmed once it is done: poll for it.
  useEffect(() => {
    if (!google) return;
    let stop = false;
    const until = Date.now() + GOOGLE_WAIT_MS;
    const id = setInterval(() => {
      if (Date.now() > until) { stop = true; clearInterval(id); setGoogle(false); setErr(t("notConfirmed")); return; }
      void client.reauthRecent().then((recent) => {
        if (stop || !recent) return;
        stop = true; clearInterval(id); setGoogle(false);
        done.current("google");
      }).catch((e: unknown) => { console.warn("[step-up] reauth poll error:", e); });
    }, GOOGLE_POLL_MS);
    return () => { stop = true; clearInterval(id); };
  }, [client, google, t]);

  async function confirm(proof: { password: string } | { code: string }) {
    setBusy(true); setErr(null);
    try {
      const r = await client.confirmIdentity(proof);
      setPassword(""); setCode("");
      done.current(r.via);
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  async function withGoogle() {
    setErr(null);
    // Open the popup before awaiting so the browser does not block it; the installed apps use the system browser.
    const inApp = getHost().kind !== "web";
    const popup = inApp ? null : window.open("about:blank", "vixi-confirm", "popup,width=520,height=700");
    if (popup) popup.opener = null;
    try {
      const { url } = await client.startGoogleReauth();
      const safe = safeOpenUrl(url);
      if (!safe) throw new Error(t("notConfirmed"));
      if (popup && !popup.closed) popup.location.href = safe; else void getHost().openExternal(safe);
      setGoogle(true);
    } catch (e) { popup?.close(); setErr(errorMessage(e)); }
  }
  async function sendCode() {
    setErr(null); setBusy(true);
    try { const r = await client.sendReauthCode("passkey"); setCodeSent(true); setDevCode(r.devCode ?? null); }
    catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  async function withPasskey() {
    if (!onPasskey) return;
    setErr(null); setBusy(true);
    try { await onPasskey(); } catch (e) { setErr(e instanceof Error ? e.message : t("notConfirmed")); } finally { setBusy(false); }
  }

  const has = (m: string) => methods.includes(m);
  const submitPw = (e: FormEvent) => { e.preventDefault(); if (password && !disabled) void confirm({ password }); };
  const submitCode = (e: FormEvent) => { e.preventDefault(); if (code.length === 6 && !disabled) void confirm({ code }); };

  return (
    <div className="grid gap-3" data-testid="step-up">
      {err && <ErrorBox>{err}</ErrorBox>}
      {onPasskey && has("passkey") && (
        <button type="button" className="btn btn-primary" disabled={disabled} onClick={() => void withPasskey()} data-testid="step-up-passkey">
          {busy ? <Spinner /> : <Icon name="key" className="size-4" />}{t("passkey")}
        </button>
      )}
      {has("password") && (
        <form onSubmit={submitPw} className="grid gap-2">
          <label htmlFor="step-up-pw" className="label">{onPasskey && has("passkey") ? t("password") : t("passwordFirst")}</label>
          <input id="step-up-pw" type="password" autoComplete="current-password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} data-testid="step-up-password" />
          <button type="submit" className="btn btn-primary" disabled={disabled || !password} data-testid="step-up-confirm-password">{busy && <Spinner />}{t("withPassword")}</button>
        </form>
      )}
      {has("google") && (
        <div className="grid gap-2">
          <button type="button" className="btn btn-secondary" disabled={disabled || google} onClick={() => void withGoogle()} data-testid="step-up-google">
            {google ? <Spinner /> : <Icon name="lock" className="size-4" />}{t("google")}
          </button>
          {google && <p className="text-fs-13 text-muted" aria-live="polite">{t("googleWaiting")}</p>}
        </div>
      )}
      {has("email_code") && (codeSent ? (
        <form onSubmit={submitCode} className="grid gap-2">
          <label htmlFor="step-up-code" className="label">{t("code")}</label>
          <p className="text-fs-13 text-muted">{t("codeSent")}</p>
          <input
            id="step-up-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="input" value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} data-testid="step-up-code"
          />
          {devCode && <p className="field-help font-mono" data-testid="dev-code">{devCode}</p>}
          <button type="submit" className="btn btn-secondary" disabled={disabled || code.length !== 6} data-testid="step-up-confirm-code">{busy && <Spinner />}{t("withCode")}</button>
        </form>
      ) : (
        <button type="button" className={has("password") || has("google") || (onPasskey && has("passkey")) ? "btn btn-secondary" : "btn btn-primary"} disabled={disabled} onClick={() => void sendCode()} data-testid="step-up-send-code">{t("sendCode")}</button>
      ))}
    </div>
  );
}
