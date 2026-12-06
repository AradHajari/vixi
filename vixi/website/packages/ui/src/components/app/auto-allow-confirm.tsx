"use client";
// Allowing something new in Settings → Auto mode needs the person to confirm it's them (docs/AUTO-MODE.md rule 4): control
// answers 403 reauth_required with the ways this account has (`details.methods`): a passkey, Google (accounts without a
// password: QA-013), the password, and always a code emailed to the account. One dialog for that, shared by Settings → Auto
// mode and the approval card's "Allow in Auto from now on" (useAllowInAuto), so the agent can never loosen its own
// permissions: the person confirms it's them.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { autoAllowed, type AutoAction, type AutoAllow, type Settings } from "@hermes/protocol";
import { browserSupportsWebAuthn, startAuthentication, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { currentAutoAllow, saveAutoAllow, withAction, type AutoAllowProof, type ConfirmMethod } from "../../lib/auto-allow";
import { errorMessage } from "../../lib/hermes";
import { safeOpenUrl } from "../../lib/safe-open";
import { getHost } from "../../platform/host";
import { useT } from "../i18n/provider";
import { ErrorBox, Modal, Spinner } from "../ui";
import { useApp } from "./app-root";
import { Icon } from "./icons";

/** PATCH /v1/settings for the allow-list (with an optional proof that the person is here). */
export function useAutoAllowApi() {
  const { client } = useApp();
  return useMemo(() => ({ patch: (body: object) => client.request<Settings>("api", "/v1/settings", { method: "PATCH", json: body }) }), [client]);
}

const GOOGLE_POLL_MS = 2000;
/** The Google confirmation link lives 10 minutes (control services/reauth.ts); stop waiting after that. */
const GOOGLE_WAIT_MS = 10 * 60_000;

/** The confirm-it's-you dialog for `pending` (null = closed), offering `methods`. `onSaved` gets the saved settings. */
export function AutoAllowConfirm({ pending, prev, methods, onClose, onSaved }: {
  pending: AutoAllow | null; prev: AutoAllow; methods: readonly ConfirmMethod[]; onClose: () => void; onSaved: (s: Settings) => void;
}) {
  const t = useT("app.settings.autoMode");
  const { client } = useApp();
  const api = useAutoAllowApi();
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [google, setGoogle] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const passkey = methods.includes("passkey") && typeof window !== "undefined" && browserSupportsWebAuthn();

  function close() { setPassword(""); setCode(""); setCodeSent(false); setGoogle(false); setErr(null); onClose(); }

  const save = useCallback(async (proof?: AutoAllowProof): Promise<boolean> => {
    if (!pending) return false;
    setBusy(true); setErr(null);
    try {
      const r = await saveAutoAllow(api, prev, pending, proof);
      if (r.ok) { setPassword(""); setCode(""); setCodeSent(false); setGoogle(false); onSaved(r.settings); return true; }
      setErr("confirm" in r ? t("confirm.notConfirmed") : errorMessage(r.error));
      return false;
    } finally { setBusy(false); }
  }, [api, onSaved, pending, prev, t]);

  // Google: the confirmation runs in a popup (web) or the system browser (apps). This device counts as confirmed once it is
  // done, so poll for that, then save with no proof.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    if (!google || !pending) return;
    let stop = false;
    const until = Date.now() + GOOGLE_WAIT_MS;
    const id = setInterval(() => {
      if (Date.now() > until) { stop = true; clearInterval(id); setGoogle(false); setErr(t("confirm.notConfirmed")); return; }
      void client.request<{ recent?: boolean }>("api", "/v1/me/reauth").then(async (r) => {
        if (stop || !r.recent) return;
        stop = true; clearInterval(id);
        if (!(await saveRef.current())) setGoogle(false);
      }).catch(() => undefined);
    }, GOOGLE_POLL_MS);
    return () => { stop = true; clearInterval(id); };
  }, [client, google, pending, t]);

  async function withGoogle() {
    setErr(null);
    // Open the popup before awaiting so the browser does not block it; the installed apps use the system browser.
    const inApp = getHost().kind !== "web";
    const popup = inApp ? null : window.open("about:blank", "vixi-confirm", "popup,width=520,height=700");
    if (popup) popup.opener = null;   // the pages it shows never need this window
    try {
      const { url } = await client.request<{ url: string }>("api", "/v1/me/reauth/google/start", { method: "POST", json: {} });
      const safe = safeOpenUrl(url);
      if (!safe) throw new Error(t("confirm.notConfirmed"));
      if (popup && !popup.closed) popup.location.href = safe;
      else void getHost().openExternal(safe);
      setGoogle(true);
    } catch (e) { popup?.close(); setErr(errorMessage(e)); }
  }

  async function withPasskey() {
    setErr(null);
    let proof: unknown;
    try {
      const optionsJSON = (await client.request<Record<string, unknown>>("api", "/v1/passkeys/step-up/options", { method: "POST", json: {} })) as unknown as PublicKeyCredentialRequestOptionsJSON;
      proof = await startAuthentication({ optionsJSON });
    } catch { setErr(t("confirm.noPasskey")); return; }
    await save({ proof });
  }

  async function sendCode() {
    setErr(null); setBusy(true);
    try { await client.request("api", "/v1/me/reauth-code", { method: "POST", json: { purpose: "auto" } }); setCodeSent(true); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  }

  function withPassword(e: FormEvent) {
    e.preventDefault();
    if (password) void save({ password });
  }
  function withCode(e: FormEvent) {
    e.preventDefault();
    if (code.length === 6) void save({ code });
  }

  return (
    <Modal
      open={!!pending} onClose={close} size="sm" title={t("confirm.title")} description={t("confirm.description")}
      footer={<button type="button" className="btn btn-ghost" onClick={close}>{t("confirm.cancel")}</button>}
    >
      <div className="grid gap-4">
        {err && <ErrorBox>{err}</ErrorBox>}
        {passkey && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void withPasskey()} data-testid="auto-confirm-passkey">
            {busy ? <Spinner /> : <Icon name="lock" className="size-4" />}{t("confirm.passkey")}
          </button>
        )}
        {methods.includes("google") && (
          <div className="grid gap-2">
            <button type="button" className={passkey ? "btn btn-secondary" : "btn btn-primary"} disabled={busy || google} onClick={() => void withGoogle()} data-testid="auto-confirm-google">
              {google ? <Spinner /> : <Icon name="lock" className="size-4" />}{t("confirm.google")}
            </button>
            {google && <p className="text-fs-13 text-muted" aria-live="polite">{t("confirm.googleWaiting")}</p>}
          </div>
        )}
        {methods.includes("password") && (
          <form onSubmit={withPassword} className="grid gap-2">
            <label htmlFor="auto-confirm-pw" className="label">{t("confirm.password")}</label>
            <input id="auto-confirm-pw" type="password" autoComplete="current-password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} data-testid="auto-confirm-password" />
            <button type="submit" className="btn btn-secondary" disabled={busy || !password}>{t("confirm.withPassword")}</button>
          </form>
        )}
        {methods.includes("email_code") && (codeSent ? (
          <form onSubmit={withCode} className="grid gap-2">
            <label htmlFor="auto-confirm-code" className="label">{t("confirm.code")}</label>
            <p className="text-fs-13 text-muted">{t("confirm.codeSent")}</p>
            <input
              id="auto-confirm-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="input" value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} data-testid="auto-confirm-code"
            />
            <button type="submit" className="btn btn-secondary" disabled={busy || code.length !== 6}>{t("confirm.withCode")}</button>
          </form>
        ) : (
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void sendCode()} data-testid="auto-confirm-send-code">{t("confirm.sendCode")}</button>
        ))}
      </div>
    </Modal>
  );
}

/**
 * "Allow in Auto from now on" on an approval card: turns one Auto key on in Settings → Auto mode (asking the person to
 * confirm it's them when control wants a re-auth). `allow` resolves true once the setting is saved, false when they
 * cancelled; render `dialog` once.
 */
export function useAllowInAuto(): { allow: (key: AutoAction) => Promise<boolean>; dialog: ReactNode } {
  const { client, settings, setSettings, instance } = useApp();
  const api = useAutoAllowApi();
  const [pending, setPending] = useState<{ prev: AutoAllow; next: AutoAllow; methods: ConfirmMethod[] } | null>(null);
  const settle = useRef<((ok: boolean) => void) | null>(null);

  // The instance re-reads its settings before `allow` resolves, so the answer that follows ("once") and the agent's next
  // call already see the key on (no second card in the same turn).
  const saved = useCallback(async (s: Settings) => {
    setSettings(s);
    if (instance.status === "running") await client.refreshInstanceSettings().catch(() => undefined);
  }, [client, setSettings, instance.status]);

  const allow = useCallback(async (key: AutoAction): Promise<boolean> => {
    const prev = currentAutoAllow(settings);
    if (autoAllowed(prev, key)) return true;
    const next = withAction(prev, key, true);
    const r = await saveAutoAllow(api, prev, next);
    if (r.ok) { await saved(r.settings); return true; }
    if (!("confirm" in r)) throw r.error;
    settle.current?.(false);
    return new Promise<boolean>((resolve) => { settle.current = resolve; setPending({ prev, next, methods: r.methods }); });
  }, [api, saved, settings]);

  const finish = (ok: boolean) => { settle.current?.(ok); settle.current = null; setPending(null); };
  // Confirmed: the dialog closes now, `allow` resolves once the instance has the new allow-list.
  const confirmed = (s: Settings) => {
    const done = settle.current;
    settle.current = null;
    setPending(null);
    void saved(s).then(() => done?.(true));
  };
  const dialog = (
    <AutoAllowConfirm
      pending={pending?.next ?? null} prev={pending?.prev ?? currentAutoAllow(settings)} methods={pending?.methods ?? []}
      onClose={() => finish(false)} onSaved={confirmed}
    />
  );
  return { allow, dialog };
}
