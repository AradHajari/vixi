"use client";
// Sign-in methods and your data: set/change password, confirm your email from this session, "Download your data".
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { HermesApiError, SESSION_ACTIVITY, type DataExport, type SessionActivity } from "@hermes/client";
import { firstChatDone, isCompletedChat, markFirstChatDone } from "../../lib/first-chat";
import Link from "../../platform/router";
import { serverSendsMail } from "../../lib/edition";
import { errorMessage } from "../../lib/hermes";
import { dispositionName, saveBlob } from "../../lib/save-blob";
import { useLocale, useT } from "../i18n/provider";
import { ErrorBox, Modal, Spinner } from "../ui";
import { useAppClient, useAppInstance, useAppToast } from "./app-root";
import { Icon } from "./icons";
import { Row } from "./pages-ui";
import { usePasskeyStepUp } from "./payments";
import { passwordRules, passwordValid } from "./password-rules";

const codeInput = "input st-code";
const onlyDigits = (v: string) => v.replace(/\D/g, "").slice(0, 6);

/** `methods` of a 403 reauth_required (which proofs the server would accept). */
function reauthMethods(e: unknown): string[] | null {
  if (!(e instanceof HermesApiError) || e.code !== "reauth_required") return null;
  const d = e.details ?? ((e.body?.error as { details?: Record<string, unknown> } | undefined)?.details);
  return Array.isArray(d?.methods) ? (d!.methods as string[]) : [];
}

/**
 * Set or change the password. Proof, in order of what the person has: the current password, an emailed code, or a
 * passkey; a recent sign-in on this device needs none (the server decides, and says which ways work if it wants one).
 */
export function PasswordModal({ open, onClose, cleared = false }: { open: boolean; onClose: () => void; cleared?: boolean }) {
  const t = useT("app.settings.password");
  const common = useT("app.common");
  const { client, user, setUser } = useAppClient();
  const { toast } = useAppToast();
  const stepUp = usePasskeyStepUp();
  const has = !!user.hasPassword;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [useCode, setUseCode] = useState(false);
  const [code, setCode] = useState("");
  const [devCode, setDevCode] = useState<string | null>(null);
  const [methods, setMethods] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setShow(false); setCurrent(""); setNext(""); setUseCode(false); setCode(""); setDevCode(null); setMethods(null); setErr(null); setBusy(false);
  }, [open]);

  async function sendCode() {
    setErr(null);
    try {
      const r = await client.sendReauthCode("password");
      setUseCode(true); setCode(""); setDevCode(r.devCode ?? null);
    } catch (e) { setErr(errorMessage(e)); }
  }

  async function save(proof: { current?: string; code?: string; proof?: unknown }) {
    setBusy(true); setErr(null);
    try {
      setUser(await client.setPassword(next, proof));
      toast(t("saved"), "success");
      onClose();
    } catch (e) {
      const m = reauthMethods(e);
      if (m) setMethods(m);
      setErr(errorMessage(e));
    } finally { setBusy(false); }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!passwordValid(next) || busy) return;
    void save(useCode ? { code: code.trim() } : has && current ? { current } : {});
  }

  async function withPasskey() {
    if (!passwordValid(next)) return;
    setErr(null);
    let proof: unknown;
    try { proof = await stepUp(); } catch (e) { setErr(e instanceof Error ? e.message : t("passkeyFailed")); return; }
    await save({ proof });
  }

  const offerPasskey = !!methods?.includes("passkey");
  const rules = passwordRules(next);
  const proofMissing = useCode && code.length !== 6;
  const canSave = passwordValid(next) && !proofMissing;
  const why = !canSave && !busy ? (proofMissing && passwordValid(next) ? t("needCode") : t("disabledWhy")) : null;
  return (
    <Modal
      open={open} size="sm" onClose={() => !busy && onClose()} title={has ? t("changeTitle") : t("setTitle")}
      description={cleared ? t("clearedLead") : has ? t("hintSet") : t("hintNone")}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>{common("cancel")}</button>
        <button type="submit" form="password-form" className="btn btn-primary" data-testid="password-save" disabled={busy || !canSave} aria-describedby={why ? "pw-why" : undefined}>{busy && <Spinner />}{t("save")}</button>
      </>}
    >
      <form id="password-form" onSubmit={submit} data-testid="password-modal">
        {/* Hidden username for password managers. */}
        <input type="email" autoComplete="username" value={user.email} readOnly hidden />
        {has && !useCode && (
          <>
            <label htmlFor="pw-current" className="label">{t("current")}</label>
            <input id="pw-current" className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} data-testid="password-current" />
          </>
        )}
        {useCode && (
          <>
            <p className="field-help mb-3 mt-0">{t("codeSent", { email: user.email })}</p>
            <label htmlFor="pw-code" className="label">{t("code")}</label>
            <input id="pw-code" className={codeInput} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(onlyDigits(e.target.value))} data-testid="password-code" />
            {devCode && <p className="field-help font-mono" data-testid="dev-code">{devCode}</p>}
          </>
        )}
        {!useCode && (has || methods) && (
          <button type="button" className="link mt-2 text-fs-13" data-testid="password-use-code" onClick={() => void sendCode()}>{t("useCode")}</button>
        )}
        <label htmlFor="pw-new" className="label mt-4">{t("new")}</label>
        <div className="relative">
          <input id="pw-new" className="input pe-12" type={show ? "text" : "password"} autoComplete="new-password" maxLength={200} value={next} onChange={(e) => setNext(e.target.value)} aria-describedby="pw-rules" data-testid="password-new" />
          <button type="button" className="icon-btn st-reveal" aria-label={show ? t("hide") : t("show")} aria-pressed={show} onClick={() => setShow((v) => !v)} data-testid="password-reveal">
            <Icon name="eye" className="" />
            <span aria-hidden className="st-reveal-slash" />
          </button>
        </div>
        <ul id="pw-rules" className="st-rules" aria-label={t("requirements")} data-testid="password-rules">
          {([["length", rules.length, t("reqLength")], ["mix", rules.mix, t("reqMix")]] as const).map(([k, ok, label]) => (
            <li key={k} data-ok={ok}>
              <span aria-hidden className="st-rule-mark"><Icon name="check" strokeWidth={3} className="" /></span>
              {label}
            </li>
          ))}
        </ul>
        {why && <p id="pw-why" className="field-help mt-3" data-testid="password-why">{why}</p>}
        {offerPasskey && (
          <button type="button" className="btn btn-secondary btn-block mt-3" disabled={busy || !passwordValid(next)} onClick={() => void withPasskey()} data-testid="password-passkey">
            <Icon name="key" className="size-4" />{t("usePasskey")}
          </button>
        )}
        {err && <div className="mt-3"><ErrorBox>{err}</ErrorBox></div>}
      </form>
    </Modal>
  );
}

/** Settings → Account: Password and Passkeys rows (every way to sign in, together). */
export function SignInMethodRows({ onPassword }: { onPassword: () => void }) {
  const t = useT("app.settings.password");
  const { user } = useAppClient();
  return (
    <>
      <Row id="password" icon="lock" title={t("title")} detail={user.hasPassword ? t("rowSet") : t("rowNone")}>
        <button type="button" className="btn btn-secondary btn-sm" data-testid="password-open" onClick={onPassword}>{user.hasPassword ? t("change") : t("set")}</button>
      </Row>
      <Row icon="key" href="/app/payments#passkeys" title={t("passkeys")} detail={t("passkeysHint")} testid="settings-passkeys-link" />
    </>
  );
}

const DISMISS_KEY = "vixi:verify-email-dismissed";

/**
 * A password account whose address was never confirmed: confirming it from this (password) session keeps the password.
 * Without it, the first email-code or Google sign-in would remove the password (pre-hijack defence). Optional, dismissible.
 */
export function VerifyEmailBanner() {
  const t = useT("app.verifyEmail");
  const common = useT("app.common");
  const { client, user, setUser } = useAppClient();
  const { toast } = useAppToast();
  const { onEvent } = useAppInstance();
  const [hidden, setHidden] = useState(() => { try { return sessionStorage.getItem(DISMISS_KEY) === user.id; } catch { return false; } });
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [devCode, setDevCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // QA-147: not before the first finished chat (onboarding and the first reply come first).
  const [chatted, setChatted] = useState(() => firstChatDone(user.id));
  useEffect(() => {
    if (chatted) return;
    return onEvent(SESSION_ACTIVITY, (b) => { if (isCompletedChat(b as SessionActivity)) { markFirstChatDone(user.id); setChatted(true); } });
  }, [chatted, onEvent, user.id]);
  if (hidden || !chatted || user.emailVerified !== false || !user.hasPassword || !serverSendsMail()) return null;

  async function send() {
    setErr(null); setCode(""); setOpen(true);
    try { const r = await client.verifyEmailStart(); setDevCode(r.devCode ?? null); } catch (e) { setErr(errorMessage(e)); }
  }
  async function confirm(e: FormEvent) {
    e.preventDefault();
    if (code.length !== 6) return;
    setBusy(true); setErr(null);
    try { setUser(await client.verifyEmail(code)); setOpen(false); toast(t("done"), "success"); }
    catch (x) { setErr(errorMessage(x)); }
    finally { setBusy(false); }
  }
  const dismiss = () => { setHidden(true); try { sessionStorage.setItem(DISMISS_KEY, user.id); } catch { /* storage blocked */ } };
  return (
    <>
      <div role="status" className="app-banner" data-testid="verify-email-banner">
        <Icon name="info" className="size-3.5 shrink-0 text-iris" />
        <span className="min-w-0">{t("banner")}</span>
        <button type="button" className="link shrink-0 whitespace-nowrap font-medium" onClick={() => void send()} data-testid="verify-email-send">{t("send")}</button>
        <button type="button" className="icon-btn size-8 -my-1 ms-1" aria-label={t("dismiss")} title={t("dismiss")} onClick={dismiss}><Icon name="x" className="" /></button>
      </div>
      <Modal
        open={open} size="sm" onClose={() => !busy && setOpen(false)} title={t("title")} description={t("description", { email: user.email })}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)} disabled={busy}>{common("cancel")}</button>
          <button type="submit" form="verify-email-form" className="btn btn-primary" disabled={busy || code.length !== 6} data-testid="verify-email-confirm">{busy && <Spinner />}{t("confirm")}</button>
        </>}
      >
        <form id="verify-email-form" onSubmit={confirm}>
          <label htmlFor="verify-code" className="label">{t("code")}</label>
          <input id="verify-code" className={codeInput} inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus data-autofocus value={code} onChange={(e) => setCode(onlyDigits(e.target.value))} data-testid="verify-email-code" />
          {devCode && <p className="field-help font-mono" data-testid="dev-code">{devCode}</p>}
          <button type="button" className="link mt-2 text-fs-13" onClick={() => void send()}>{t("resend")}</button>
          {err && <div className="mt-3"><ErrorBox>{err}</ErrorBox></div>}
        </form>
      </Modal>
    </>
  );
}

const mb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`);

/** Settings → Privacy and help → "Download your data" (account, activity, payments, files, chats, memory in one zip). */
export function DataExportRow() {
  const t = useT("app.settings.data");
  const locale = useLocale();
  const { client } = useAppClient();
  const { toast } = useAppToast();
  const { onEvent } = useAppInstance();
  const [rec, setRec] = useState<DataExport | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => client.dataExport().then(setRec, () => setRec(null)), [client]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => onEvent("account_export", (b) => {
    const r = b as DataExport;
    if (!r || typeof r.id !== "string") return;
    setRec(r);
    if (r.state === "ready") toast(t("toastReady"), "success");
  }), [onEvent, toast, t]);
  // Missed the event (socket down)? Check now and then while preparing.
  useEffect(() => {
    if (rec?.state !== "preparing") return;
    const i = setInterval(() => void load(), 15_000);
    return () => clearInterval(i);
  }, [rec?.state, load]);

  async function request() {
    setBusy(true); setErr(null);
    try { setRec(await client.requestDataExport()); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  async function download() {
    if (!rec) return;
    setBusy(true); setErr(null);
    try {
      const res = await client.downloadDataExport(rec.id);
      await saveBlob(dispositionName(res.headers.get("content-disposition"), "vixi-ai-data.zip"), await res.blob());
    } catch (e) {
      if (e instanceof HermesApiError && e.status === 404) void load();
      setErr(errorMessage(e));
    } finally { setBusy(false); }
  }

  const description = rec?.state === "ready" && rec.expiresAt
    ? <>{t("hint")} · {t("readyUntil", { date: new Date(rec.expiresAt).toLocaleDateString(locale, { month: "short", day: "numeric" }) })}</>
    : rec?.state === "failed" ? <span className="text-danger-text">{t("failed")}</span>
    : t("hint");
  return (
    <>
      <Row id="data" icon="download" wrap title={t("title")} detail={description}>
        {rec === undefined ? <Spinner />
          : rec?.state === "preparing" ? <span className="status" data-testid="data-export-preparing"><Spinner />{t("preparing")}</span>
          : rec?.state === "ready" ? (
            <>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void request()} data-testid="data-export-again">{t("again")}</button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void download()} data-testid="data-export-download">{busy ? <Spinner /> : <Icon name="download" className="size-4" />}{t("download", { size: mb(rec.size ?? 0) })}</button>
            </>
          )
          : <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void request()} data-testid="data-export-request">{busy && <Spinner />}{rec?.state === "failed" ? t("retry") : t("request")}</button>}
      </Row>
      {err && <div className="px-4 pb-4"><ErrorBox>{err}</ErrorBox></div>}
    </>
  );
}
