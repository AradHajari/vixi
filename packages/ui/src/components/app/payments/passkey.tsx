"use client";
import Link, { useRouter } from "../../../platform/router";
import { useCallback, useEffect, useRef, useState } from "react";
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import type { Payment } from "@hermes/client";
import { brandCopy } from "../../../lib/format";
import { useT } from "../../i18n/provider";
import { passkeyErrorText } from "../../../lib/payments";
import { errorMessage, webDeviceName } from "../../../lib/hermes";
import { hasInPlaceMethod, reauthMethodsOf } from "../../../lib/reauth-methods";
import { ErrorBox, Modal, Spinner } from "../../ui";
import { useAppClient, useAppToast } from "../app-root";
import { Icon } from "../icons";
import { StepUpPanel } from "../step-up";
import { PM_TOAST, useMoney } from "../payments";
import { methodText } from "./card-parts";

/** Create a passkey for this browser (WebAuthn, user verification required). Throws user-facing errors. A `reauth` error
 *  carries `methods`: the ways to confirm it's you IN PLACE (password, emailed code, Google; see StepUpPanel), after which
 *  calling this again succeeds; no sign-out. */
export function usePasskeyRegistration() {
  const { client } = useAppClient();
  const t = useT("app.payments.passkey");
  return useCallback(async () => {
    if (!browserSupportsWebAuthn()) throw new PasskeyError("unsupported", t("unsupported"));
    let optionsJSON: PublicKeyCredentialCreationOptionsJSON;
    try {
      optionsJSON = (await client.passkeyRegisterOptions(webDeviceName())) as unknown as PublicKeyCredentialCreationOptionsJSON;
    } catch (e) {
      const methods = reauthMethodsOf(e);
      if (!methods) throw new PasskeyError("failed", errorMessage(e));
      const reauth = () => new PasskeyError("reauth", hasInPlaceMethod(methods) ? t("reauth") : t("reauthSignIn"), methods);
      // Not signed in recently: an existing passkey can vouch (step-up); otherwise the person confirms in place (or, last resort, signs in again).
      const existing = methods.includes("passkey") ? await client.passkeys().catch(() => []) : [];
      if (!existing.length) throw reauth();
      try {
        const stepUp = (await client.request<Record<string, unknown>>("api", "/v1/passkeys/step-up/options", { method: "POST", json: {} })) as unknown as PublicKeyCredentialRequestOptionsJSON;
        const proof = await startAuthentication({ optionsJSON: stepUp });
        optionsJSON = (await client.request<Record<string, unknown>>("api", "/v1/passkeys/register/options", { method: "POST", json: { name: webDeviceName(), proof } })) as unknown as PublicKeyCredentialCreationOptionsJSON;
      } catch {
        throw reauth();
      }
    }
    let response;
    try { response = await startRegistration({ optionsJSON }); } catch (e) { throw new PasskeyError("failed", passkeyErrorText(e, "create")); }
    try { return await client.passkeyRegisterVerify(response); } catch (e) {
      const methods = reauthMethodsOf(e);
      if (methods) throw new PasskeyError("reauth", hasInPlaceMethod(methods) ? t("reauth") : t("reauthShort"), methods);
      throw new PasskeyError("failed", errorMessage(e));
    }
  }, [client, t]);
}
/**
 * A passkey step-up assertion (POST /v1/passkeys/step-up/options, then the browser's passkey sheet): the `proof` that
 * sensitive account changes accept instead of a recent sign-in. Throws PasskeyError (cancelled, unsupported, none).
 */
export function usePasskeyStepUp() {
  const { client } = useAppClient();
  const t = useT("app.payments.passkey");
  return useCallback(async (): Promise<Record<string, unknown>> => {
    if (!browserSupportsWebAuthn()) throw new PasskeyError("unsupported", t("unsupported"));
    const optionsJSON = (await client.request<Record<string, unknown>>("api", "/v1/passkeys/step-up/options", { method: "POST", json: {} })) as unknown as PublicKeyCredentialRequestOptionsJSON;
    try { return (await startAuthentication({ optionsJSON })) as unknown as Record<string, unknown>; } catch (e) { throw new PasskeyError("failed", passkeyErrorText(e, "approve")); }
  }, [client, t]);
}
export class PasskeyError extends Error {
  /** `methods` (reauth only): the ways control accepts to confirm it's you (see `reauthMethodsOf`). */
  constructor(public kind: "unsupported" | "reauth" | "failed", message: string, public methods: string[] = []) { super(message); }
}

export function PasskeyDialog({ ask, onDone, reloadPasskeys }: { ask: { reason?: string } | null; onDone: (ok: boolean) => void; reloadPasskeys: () => Promise<unknown> }) {
  const { toast } = useAppToast();
  const register = usePasskeyRegistration();
  const t = useT("app.payments.passkey");
  const common = useT("app.common");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<PasskeyError | null>(null);
  useEffect(() => { if (ask) { setError(null); setBusy(false); setCreated(false); setConfirmed(false); } }, [ask]);
  async function create() {
    setBusy(true); setError(null);
    try {
      await register();
      await reloadPasskeys();
      toast(t("added"), "success", PM_TOAST);
      setCreated(true);
    } catch (e) { setError(e instanceof PasskeyError ? e : new PasskeyError("failed", errorMessage(e))); } finally { setBusy(false); }
  }
  // The sign-in was not recent: the person confirms it's them right here (password / emailed code / Google). Password and
  // code are a click, so the passkey sheet opens straight away from it; Google finishes in another window (no click), so
  // the person taps "Create passkey" once more.
  const stepUp = error?.kind === "reauth" && hasInPlaceMethod(error.methods);
  function onConfirmed(via: "password" | "email_code" | "google") {
    setError(null);
    if (via === "google") setConfirmed(true); else void create();
  }
  // After creating it, the approval continues on a fresh click: some browsers (Safari) only run a passkey check
  // straight after a user gesture.
  return (
    <Modal
      open={!!ask} onClose={() => onDone(created)} dismissable={!busy} size="sm"
      title={<span className="flex items-center gap-2"><Icon name="key" className="size-5 text-accent" />{created ? t("ready") : t("setUp")}</span>}
      description={created ? t("nowConfirm") : ask?.reason ?? t("defaultReason")}
      footer={created ? (
        <button type="button" className="btn btn-primary" onClick={() => onDone(true)} data-testid="passkey-continue" autoFocus>{common("continue")}</button>
      ) : <>
        <button type="button" className="btn btn-ghost" onClick={() => onDone(false)} disabled={busy}>{t("notNow")}</button>
        {error?.kind === "reauth"
          ? (!stepUp && <ReauthButton />)
          : <button type="button" className="btn btn-primary" onClick={create} disabled={busy || error?.kind === "unsupported"} data-testid="passkey-create">{busy && <Spinner />}{t("create")}</button>}
      </>}
    >
      <div className="space-y-3 text-sm" data-testid="passkey-dialog">
        {created ? <p className="flex items-center gap-2 text-success"><Icon name="check" className="size-4" />{t("addedForBrowser")}</p> : <ul className="space-y-1.5 text-muted">
          <li className="flex gap-2"><Icon name="check" className="mt-0.5 size-4 shrink-0 text-success" />{t("bullet1")}</li>
          <li className="flex gap-2"><Icon name="check" className="mt-0.5 size-4 shrink-0 text-success" />{t("bullet2")}</li>
        </ul>}
        {confirmed && !created && !error && <p className="flex items-center gap-2 text-success" data-testid="passkey-confirmed"><Icon name="check" className="size-4" />{t("confirmedNote")}</p>}
        {stepUp ? (
          <div className="space-y-3" data-testid="passkey-stepup">
            <p className="text-muted">{error!.message}</p>
            <StepUpPanel methods={error!.methods} onConfirmed={onConfirmed} busy={busy} />
            <ReauthButton variant="link" />
          </div>
        ) : error && <ErrorBox>{error.message}</ErrorBox>}
      </div>
    </Modal>
  );
}

/** Signs this browser out and sends the person to sign in again. The LAST resort (it loses the chat view and any pending
 *  approval): the in-place confirmation (StepUpPanel) comes first, and this stays for SSO accounts and as a way out. */
export function ReauthButton({ next = "/app/payments", variant = "button" }: { next?: string; variant?: "button" | "link" }) {
  const { signOut } = useAppClient();
  const t = useT("app.payments.passkey");
  const router = useRouter();
  return (
    <button
      type="button" className={variant === "link" ? "link text-fs-13" : "btn btn-primary"} data-testid="reauth"
      onClick={async () => { await signOut(); router.replace(`/signin?next=${encodeURIComponent(next)}`); }}
    >
      {t(variant === "link" ? "signInAgainInstead" : "signInAgain")}
    </button>
  );
}

/** Fake-processor 3-D Secure: a simulated bank page (Stripe mode uses Stripe.js handleNextAction instead). */
export function BankDialog({ bank, onDone }: { bank: { p: Payment } | null; onDone: (r: "complete" | "fail" | null) => void }) {
  const t = useT("app.payments.bank");
  const money = useMoney();
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!bank) return;
    const t = setTimeout(() => first.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [bank]);
  const p = bank?.p;
  return (
    <Modal
      open={!!bank} onClose={() => onDone(null)} size="sm"
      title={<span className="flex items-center gap-2"><Icon name="bank" className="size-5 text-accent" />{t("title")}</span>}
      description={t("description")}
      footer={<>
        <button type="button" className="btn btn-ghost hover:text-danger" onClick={() => onDone("fail")} data-testid="bank-fail">{t("fail")}</button>
        <button ref={first} type="button" className="btn btn-primary" onClick={() => onDone("complete")} data-testid="bank-complete">{t("complete")}</button>
      </>}
    >
      {p && (
        <div className="rounded-lg bg-[var(--hover)] p-5 text-sm" data-testid="bank-dialog">
          <p className="text-muted">{t("confirmOf")}</p>
          <p className="mt-1 font-display text-fs-28 font-semibold tracking-[-0.03em] tabular-nums">{money(p.amountMinor, p.currency)}</p>
          <p className="mt-1">{p.method ? t("toWith", { merchant: p.merchant.name, method: methodText(p.method) }) : t("to", { merchant: p.merchant.name })}</p>
        </div>
      )}
    </Modal>
  );
}
