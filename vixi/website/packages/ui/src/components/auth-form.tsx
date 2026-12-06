"use client";
import Link from "./i18n/link";
import { useRouter, useSearchParams } from "../platform/router";
import { getHost } from "../platform/host";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, startAuthentication, WebAuthnAbortService, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { formatPlanPrice, planDef, PUBLIC_PLANS, type BillingInterval, type PlanId, type RegistrationMode } from "@hermes/protocol";
import { HermesApiError } from "@hermes/client";
import { errorMessage, getHermes, needsUpdate, type Hermes } from "../lib/hermes";
import { authErrorField, authErrorKey, countdown, isFullEmail, retryAfterSec, type AuthErrorKey, type AuthField } from "../lib/auth-errors";
import { authNext, isInviteNext, personalPlan, switchQuery, workIntent } from "../lib/work-intent";
import { ServerControl } from "./server-picker";
import { Vixi } from "./brand/vixi";
import { useLocalizedHref, useT } from "./i18n/provider";
import { OAUTH_EDU_ROLE_KEY, PICKABLE_ROLES, finishAuth, forRedirect, roleFromParams, type PickableRole } from "../lib/edu-signup";
import { PasswordInput } from "./password-input";
import { usePlanCopy } from "./plan-cards";
import { ErrorBox, Spinner } from "./ui";
import { Seg } from "./app/pages-ui";
import "./auth.css";
import { passkeyErrorText } from "../lib/payments";

export const OAUTH_NEXT_KEY = "hermes.oauth.next";

// Kept here for the payments e2e and older imports; the rules live in lib/work-intent.ts.
export { signupNext } from "../lib/work-intent";

/** Plan at sign-up: it decides the next step (Free goes straight in, a paid plan starts its trial with a card), so it stays, compact, under the fields. */
function PlanChoice({ plan, interval, onChange }: { plan: PlanId; interval: BillingInterval; onChange: (p: PlanId) => void }) {
  const f = useT("auth.form");
  const { t, copy } = usePlanCopy();
  const d = planDef(plan);
  const level = copy(plan).intelligence;
  return (
    <div>
      <p className="label" id="plan-label">{f("plan")}</p>
      <Seg<PlanId> label={f("plan")} value={plan} onChange={onChange} options={PUBLIC_PLANS.map((p) => ({ value: p.id, label: p.name, testid: `signup-plan-${p.id}` }))} />
      <p className="au-choice-line" data-testid="signup-plan-summary">
        {plan === "free"
          ? f("planFree", { level })
          : f("planTrial", { level, price: formatPlanPrice(d.prices[interval]), period: interval === "month" ? t("perMonth") : t("perYear") })}
      </p>
    </div>
  );
}

/** "I'm a student / a teacher", preselected from ?for= (education landing pages). */
function RoleChoice({ role, onChange }: { role: PickableRole; onChange: (r: PickableRole) => void }) {
  const e = useT("auth").sub("edu");
  return (
    <div data-testid="signup-role">
      <p id="role-label" className="label">{e("choice")}</p>
      <Seg<PickableRole> label={e("choice")} value={role} onChange={onChange} options={PICKABLE_ROLES.map((r) => ({ value: r, label: e(`role.${r}`), testid: `signup-role-${r}` }))} />
    </div>
  );
}

const GoogleGlyph = () => (
  <svg viewBox="0 0 18 18" aria-hidden>
    <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
    <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
    <path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z" />
    <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
  </svg>
);
const AppleGlyph = () => (
  <svg viewBox="0 0 18 18" aria-hidden><path fill="currentColor" d="M13.1 9.5c0-1.9 1.5-2.8 1.6-2.9-.9-1.3-2.2-1.4-2.7-1.5-1.1-.1-2.2.7-2.8.7-.6 0-1.5-.7-2.5-.6-1.3 0-2.5.7-3.1 1.9-1.3 2.3-.3 5.7 1 7.6.6.9 1.4 1.9 2.4 1.9 1 0 1.3-.6 2.5-.6s1.5.6 2.5.6 1.7-.9 2.3-1.9c.7-1 1-2.1 1-2.1s-2.2-.8-2.2-3.1zM11.3 3.8c.5-.6.9-1.5.8-2.4-.8 0-1.7.5-2.3 1.200-.5.6-.9 1.5-.8 2.3.9.1 1.8-.4 2.3-1.1z" /></svg>
);
/** The tick of a password rule: a ring that draws its check once the rule is met. */
const RuleTick = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="8" cy="8" r="6.5" /><path d="M5.2 8.3l1.9 1.9 3.7-4" /></svg>
);

/** What the tab remembers of a half-done sign-in: the address, the name and the step. Never a password or a code. */
const DRAFT_KEY = "vixi.auth.draft";
type Draft = { mode: "signin" | "signup"; method: "password" | "code" | "reset"; email: string; name: string; sentTo: string | null; sentAt: number };
function readDraft(): Draft | null {
  try {
    const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "null") as Partial<Draft> | null;
    return d && typeof d.email === "string" && typeof d.name === "string" && typeof d.sentAt === "number" ? (d as Draft) : null;
  } catch { return null; }
}
function writeDraft(d: Draft | null) {
  try { if (d) sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d)); else sessionStorage.removeItem(DRAFT_KEY); } catch { /* storage blocked: nothing is remembered */ }
}
/** An emailed code lives 10 minutes on the server; after that the step would only lead to "expired". */
const CODE_LIFE_MS = 10 * 60_000;
/** After a code goes out, "Send a new code" rests this long: the email needs a moment, and sends are limited per address. */
const RESEND_REST_MS = 30_000;

/** Sign-up on a self-hosted server that does not take everyone. (Its own component: the website has no app.* strings.) */
function JoinNote({ mode }: { mode: RegistrationMode | undefined }) {
  const t = useT("app.selfHosted.join");
  if (mode !== "single-user" && mode !== "invite-only") return null;
  return <p role="note" className="au-note" data-testid="join-note">{t(mode === "single-user" ? "closedNote" : "inviteNote")}</p>;
}

/** Which per-address limit a 429 counted down (the password and email-code limits are separate on the server). */
type WaitKind = "password" | "code";
/** The inputs an error can sit under: the server's fields plus the reset step's new password. */
type FormField = AuthField | "new-password";
type FormErrorKey = AuthErrorKey | "passwordMissing";

export function AuthForm({ mode }: { mode: "signin" | "signup" }) {
  const router = useRouter();
  const host = getHost();
  const t = useT("auth");
  const f = t.sub("form");
  const params = useSearchParams();
  const work = workIntent(params);
  const e = t.sub("edu");
  // Education sign-ups (/signup?for=student|teacher): a role instead of a plan. Schools (?for=school) go to sales.
  const localize = useLocalizedHref();
  const away = forRedirect(params.get("for"));
  const [role, setRole] = useState<PickableRole | null>(() => (work ? null : roleFromParams(params.get("for"))));
  const [plan, setPlan] = useState<PlanId>(() => personalPlan(params));
  const interval: BillingInterval = params.get("interval") === "year" ? "year" : "month";
  const [h, setH] = useState<Hermes | null>(null);
  // A self-hosted server has no plans, company sign-in or Vixi Cloud terms, and may not take new accounts.
  const selfHosted = h?.config?.edition === "self-hosted";
  const next = authNext(mode, params, work || role || selfHosted ? "free" : plan);
  const invite = isInviteNext(next);
  const closed = selfHosted && h?.config?.registrationMode === "single-user";
  const plans = !selfHosted && !!h?.config?.plans;
  const [loadError, setLoadError] = useState<string | null>(null);
  // "reset" (Forgot password?) is a sub-state of Password, reached from the link, not a third toggle.
  const [method, setMethod] = useState<"password" | "code" | "sso" | "reset">(invite && mode === "signup" ? "code" : "password");
  const [newPassword, setNewPassword] = useState("");
  /** The last error was a failed password sign-in: offer "Reset password" right in it. */
  const [loginFailed, setLoginFailed] = useState(false);
  const signedOut = mode === "signin" && params.get("reason") === "signed_out";
  // Settings → Delete account lands here with ?deleted=1: say it worked instead of a bare sign-in form.
  const accountDeleted = mode === "signin" && params.get("deleted") === "1";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Inline email check: a half-typed address is flagged once the field is left (not on every keystroke), in the words the submit check uses.
  const [emailLeft, setEmailLeft] = useState(false);
  const [code, setCode] = useState("");
  // The address the last code went to (normalized). The code step stays across method switches: the code in the inbox
  // is still good, so only "Use a different email" / "Send a new code" ask for another.
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The one input the error is about: it alone gets aria-invalid + focus, and typing in it clears the error.
  const [field, setFieldError] = useState<FormField | null>(null);
  /** Sign-up refused because the address has an account: the error under Email links to sign in. */
  const [taken, setTaken] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  /** A refused password or code is selected along with the focus, so typing replaces it. */
  const selectOnFocus = useRef(false);
  // A 429 with retryAfterSec (per-address code or password limit): the send buttons count down instead of failing again.
  // Keyed by address and by kind: a password lockout says "or sign in with an emailed code", so it must not block codes.
  const [wait, setWait] = useState<{ email: string; kind: WaitKind; until: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!wait) return;
    const iv = setInterval(() => { const n = Date.now(); setNow(n); if (n >= wait.until) setWait(null); }, 1000);
    return () => clearInterval(iv);
  }, [wait]);
  const waitFor = (kind: WaitKind) => (wait && wait.kind === kind && wait.email === email.trim().toLowerCase() ? Math.max(0, Math.ceil((wait.until - now) / 1000)) : 0);
  const codeStep = (method === "code" || method === "reset") && codeSentTo !== null && codeSentTo === email.trim().toLowerCase();
  const waitLeft = waitFor("code");
  // Entering a code already sent stays possible during a send limit; sending (or a password try) waits.
  const submitWait = method === "password" ? waitFor("password") : (method === "code" || method === "reset") && !codeStep ? waitLeft : 0;

  useEffect(() => {
    if (away) { router.replace(localize(away)); return; }
    getHermes().then((x) => {
      // Already signed in (or just signed up: this effect re-runs on re-render): same destination as `done`.
      if (x.client.signedIn) { void finishAuth(x.client, { role, mode: "signin", explicitNext: next }).then((to) => router.replace(to)); return; }
      setH(x);
      if (!x.config) setLoadError(f("unreachable"));
    }, (e) => setLoadError(errorMessage(e)));
  }, [router, next, f]);

  useEffect(() => {
    const el = field ? document.getElementById(field) : null;
    if (!(el instanceof HTMLInputElement)) return;
    el.focus();
    if (selectOnFocus.current) el.select();
    selectOnFocus.current = false;
  }, [field, error]);

  // The tab remembers the address, the name and the step (sessionStorage), so switching between sign in and sign up, a
  // reload or coming back never asks for them twice, and a code already in the inbox still has its field.
  const [restored, setRestored] = useState(false);
  const sentAt = useRef(0);
  useEffect(() => {
    const d = readDraft();
    if (d) {
      if (d.email) setEmail(d.email);
      if (d.name) setName(d.name);
      const live = !!d.sentTo && d.sentTo === d.email.trim().toLowerCase() && Date.now() - d.sentAt < CODE_LIFE_MS;
      if (d.mode === mode && (d.method === "code" || (d.method === "reset" && live))) {
        setMethod(d.method);
        if (live) { setCodeSentTo(d.sentTo); sentAt.current = d.sentAt; }
      }
    }
    setRestored(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!restored) return;
    writeDraft({ mode, method: method === "sso" ? "password" : method, email, name, sentTo: codeSentTo, sentAt: sentAt.current });
  }, [restored, mode, method, email, name, codeSentTo]);
  // With a mouse and keyboard the first empty field is ready to type in. Not on touch: the keyboard would cover the form.
  useEffect(() => {
    if (!restored || document.activeElement !== document.body || !window.matchMedia("(pointer: fine)").matches) return;
    const inputs = [...(formRef.current?.querySelectorAll<HTMLInputElement>("input.input") ?? [])];
    (inputs.find((i) => !i.value) ?? inputs[0])?.focus();
  }, [restored]);

  const features = h?.config?.features;
  // No email codes on this deployment: fall back to the password form (the method toggle is hidden then).
  useEffect(() => { if (features?.magicLinkEmail === false && method === "code") setMethod("password"); }, [features?.magicLinkEmail, method]);
  // Saves the education role on the learner profile (best-effort), then goes to `next`.
  const done = async () => { writeDraft(null); if (h) router.replace(await finishAuth(h.client, { role, mode, explicitNext: next })); };

  const clearError = () => { setError(null); setFieldError(null); setTaken(false); };
  const failWith = (k: FormErrorKey, at?: FormField) => {
    const input = at ?? (k === "passwordMissing" ? "password" : authErrorField(k));
    selectOnFocus.current = k === "wrongPassword" || k === "codeWrong";
    setTaken(k === "emailTaken" && mode === "signup");
    setError(f(`errors.${k}`));
    setFieldError(input);
  };
  /** Known auth errors in plain words (auth.form.errors); anything else as errorMessage() words it. */
  const showError = (err: unknown, kind?: WaitKind) => {
    const ra = kind ? retryAfterSec(err) : null;
    if (ra && kind) { const n = Date.now(); setNow(n); setWait({ email: email.trim().toLowerCase(), kind, until: n + ra * 1000 }); }
    const k = authErrorKey(err, { mode });
    // "That email has an account" is about the Email field; in the reset step the password in question is the new one.
    if (k) failWith(k, k === "emailTaken" ? "email" : method === "reset" && authErrorField(k) === "password" ? "new-password" : undefined);
    else { setError(errorMessage(err)); setFieldError(null); setTaken(false); }
  };
  /** Typing in the field an error points at clears that error. */
  const edited = (input: FormField) => { if (field === input) clearError(); };
  /** A code went out: remember when (the step survives a reload while the code lives) and rest the send buttons. */
  const codeSent = (r: { devCode?: string }) => {
    const n = Date.now();
    sentAt.current = n;
    setNow(n);
    setWait({ email: email.trim().toLowerCase(), kind: "code", until: n + RESEND_REST_MS });
    setCode("");
    setDevCode(r.devCode ?? null);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!h || busy || submitWait) return;
    clearError();
    setLoginFailed(false);
    // Every check answers under its field, in the page's language (the form is noValidate: no browser bubbles), before
    // any request (and before spending the per-address code limit). "name@example" (no TLD) is refused like the server does.
    if (!codeStep && !isFullEmail(email)) { failWith("emailInvalid"); return; }
    if (method === "password" && mode === "signup" && password.length < 8) { failWith("passwordShort"); return; }
    if (method === "password" && !password) { failWith("passwordMissing"); return; }
    if (codeStep && code.length !== 6) { failWith("codeFormat"); return; }
    if (method === "reset" && codeStep && newPassword.length < 8) { failWith("passwordShort", "new-password"); return; }
    setBusy(true);
    try {
      if (method === "sso") {
        await sso();
      } else if (method === "password") {
        if (mode === "signup") await h.client.signup(email.trim(), password, name.trim());
        else {
          try { await h.client.login(email.trim(), password); } catch (err) {
            if (err instanceof HermesApiError && err.status === 401) setLoginFailed(true);
            throw err;
          }
        }
        await done();
      } else if (method === "reset" && codeStep) {
        await h.client.resetPassword(email.trim(), code.trim(), newPassword);
        await done();
      } else if (!codeStep) {
        const r = await h.client.magicStart(email.trim());
        codeSent(r);
        setCodeSentTo(email.trim().toLowerCase());
        setResent(false);
      } else {
        await h.client.magicVerify(email.trim(), code.trim(), mode === "signup" ? name.trim() || undefined : undefined);
        await done();
      }
    } catch (err) {
      // Members of an org that enforces SSO (and new people on its domains) must use it: offer it right away.
      if (err instanceof HermesApiError && err.code === "sso_required") { setMethod("sso"); setFieldError(null); setError(f("sso.required")); }
      else showError(err, method === "password" ? "password" : method === "code" || method === "reset" ? "code" : undefined);
    } finally {
      setBusy(false);
    }
  }

  /** Explicit "Send a new code" (e.g. the first one expired). Codes already sent keep working until they expire. */
  async function resend() {
    if (!h || busy || waitLeft) return;
    clearError();
    setBusy(true);
    try {
      const r = await h.client.magicStart(email.trim());
      codeSent(r);
      setResent(true);
    } catch (err) {
      showError(err, "code");
    } finally {
      setBusy(false);
    }
  }

  /** Enterprise SSO: GET /v1/sso/discover by email domain, then a full-page trip through the company's identity
   *  provider. It finishes at /auth/callback like Google, which continues to `next`. */
  async function sso() {
    if (!h) return;
    const addr = email.trim().toLowerCase();
    const d = await h.client.ssoDiscover(addr);
    if (!d.sso) { setError(f("sso.none", { domain: addr.split("@")[1] ?? addr })); setFieldError("email"); return; }
    try { sessionStorage.setItem(OAUTH_NEXT_KEY, next); } catch { /* storage blocked: land on /app */ }
    await leave(await h.client.ssoStartUrl(d.slug, addr, d.startUrl, { app: !!host.authSession }));
  }
  // Reselecting the current method does nothing; switching keeps a sent sign-in code (and what was typed of it). The
  // password reset is its own flow: entering or leaving it starts over.
  const setMode = (m: "password" | "code" | "sso" | "reset") => {
    if (m === method) return;
    if (m === "reset" || method === "reset") { setCodeSentTo(null); setResent(false); setCode(""); setDevCode(null); setNewPassword(""); }
    setMethod(m); clearError(); setLoginFailed(false);
  };

  // The sixth digit finishes the step by itself (typed, pasted or filled from the message): sign-in goes; a reset moves
  // on to the new password. Each code is tried once this way, so a wrong one waits for the person.
  const autoTried = useRef("");
  useEffect(() => {
    if (!codeStep || code.length !== 6 || busy || autoTried.current === code) return;
    autoTried.current = code;
    if (method === "code") formRef.current?.requestSubmit();
    else document.getElementById("new-password")?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, codeStep, method]);

  /** Enter in a filled field moves to the next empty one; on the last (or with nothing left to fill) it submits. */
  const enterNext = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || !(e.target instanceof HTMLInputElement) || !e.target.value) return;
    const inputs = [...e.currentTarget.querySelectorAll<HTMLInputElement>("input.input")];
    const next = inputs.slice(inputs.indexOf(e.target) + 1).find((i) => !i.value);
    if (next) { e.preventDefault(); next.focus(); }
  };
  /** Back to the email step of a code flow, with the address ready to fix. */
  const toEmail = useRef(false);
  const otherEmail = () => { toEmail.current = true; setCodeSentTo(null); setResent(false); setCode(""); setDevCode(null); clearError(); };
  useEffect(() => {
    const el = !codeStep && toEmail.current ? document.getElementById("email") : null;
    toEmail.current = false;
    if (el instanceof HTMLInputElement) { el.focus(); el.select(); }
  }, [codeStep]);

  // ---- Passkey sign-in (web only: the installed apps have no associated domain for passkeys yet) ----
  const passkeysOn = mode === "signin" && !!features?.passkeys && host.kind === "web" && typeof window !== "undefined" && browserSupportsWebAuthn();
  // Conditional UI: saved passkeys show up in the email field's autofill. It runs only while that field is on screen
  // (Password, or Email code before the code is sent): simplewebauthn throws at once when no "webauthn" input exists.
  // A browser keeps one WebAuthn request at a time, so the request is re-armed (autofillGen) when it ends without
  // signing in: its timeout or a dismissal (NotAllowedError), a passkey the server refused, or the passkey button
  // replacing it (the button re-arms it once its own ceremony is over). Re-arms back off and stop after a few rounds,
  // since each one costs a rate-limited options request. The background request never shows its own errors: only a
  // passkey the person actually picked can produce a message.
  const autofillOn = passkeysOn && (method === "password" || method === "code") && !codeStep;
  const [autofillGen, setAutofillGen] = useState(0);
  const autofillRounds = useRef(0);
  const modalRef = useRef(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  useEffect(() => {
    if (!autofillOn || !h) return;
    let live = true;
    let rearm: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      if (!live || modalRef.current || autofillRounds.current >= 5) return;
      const wait = 1000 * 2 ** autofillRounds.current++;
      rearm = setTimeout(() => { if (live) setAutofillGen((g) => g + 1); }, wait);
    };
    void (async () => {
      if (!(await browserSupportsWebAuthnAutofill().catch(() => false)) || !live) return;
      let optionsJSON: PublicKeyCredentialRequestOptionsJSON;
      try { optionsJSON = (await h.client.passkeySignInOptions()) as unknown as PublicKeyCredentialRequestOptionsJSON; }
      catch { return; } // server unreachable or rate-limited: the button still works, and the next visit tries again
      if (!live) return;
      let response: Awaited<ReturnType<typeof startAuthentication>>;
      try { response = await startAuthentication({ optionsJSON, useBrowserAutofill: true }); }
      catch (err) {
        // Timed out or dismissed: offer the autofill again. Anything else (aborted by the button, no field, unsupported): stop quietly.
        if ((err as { name?: string } | null)?.name === "NotAllowedError") again();
        return;
      }
      if (!live) return;
      setBusy(true);
      try {
        await h.client.passkeySignIn(response);
        await done();
        return;
      } catch (err) { if (live) passkeyError(err); } finally { if (live) setBusy(false); }
      again(); // the picked passkey was refused: let them pick another
    })();
    return () => { live = false; clearTimeout(rearm); WebAuthnAbortService.cancelCeremony(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autofillOn, h, autofillGen]);

  function passkeyError(err: unknown) {
    const name = (err as { name?: string } | null)?.name ?? "";
    const code = (err as { code?: string } | null)?.code ?? "";
    // Cancelled, timed out or replaced by the button (simplewebauthn aborts the autofill request): nothing to say.
    if (name === "NotAllowedError" || name === "AbortError" || code === "ERROR_CEREMONY_ABORTED") return;
    if (err instanceof HermesApiError) { setError(errorMessage(err)); return; }
    if (name === "SecurityError" || name === "NotSupportedError" || code === "ERROR_INVALID_DOMAIN" || code === "ERROR_INVALID_RP_ID") { setError(passkeyErrorText(err, "approve")); return; }
    setError(f("passkeyFailed"));
  }

  async function passkey() {
    if (!h || passkeyBusy) return;
    clearError();
    setLoginFailed(false);
    modalRef.current = true;
    setPasskeyBusy(true);
    try {
      // Offline or rate-limited before any passkey was asked for: say that, not "your passkey couldn't be used".
      const options = await h.client.passkeySignInOptions().catch((err: unknown) => { showError(err); return null; });
      if (options) {
        const response = await startAuthentication({ optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON });
        setBusy(true);
        await h.client.passkeySignIn(response);
        await done();
        return;
      }
    } catch (err) { passkeyError(err); } finally { modalRef.current = false; setBusy(false); setPasskeyBusy(false); }
    setAutofillGen((g) => g + 1); // not signed in: put the passkeys back in the email field's autofill
  }

  /** Browser: navigate away. Installed app: run the sign-in in the system browser and come back through its deep link. */
  async function leave(url: string) {
    writeDraft(null);
    if (!host.authSession) { window.location.assign(url); return; }
    const back = new URL(await host.authSession(url));
    router.replace(`/auth/callback?${back.searchParams.toString()}`);
  }

  async function oauth(provider: "google" | "apple") {
    if (!h) return;
    setError(null);
    try {
      const { url } = await h.client.oauthStart(provider, { app: !!host.authSession });
      try {
        sessionStorage.setItem(OAUTH_NEXT_KEY, next);
        if (role) sessionStorage.setItem(OAUTH_EDU_ROLE_KEY, `${mode}:${role}`); else sessionStorage.removeItem(OAUTH_EDU_ROLE_KEY);
      } catch { /* storage blocked: land on /app */ }
      await leave(url);
    } catch (err) {
      showError(err);
    }
  }

  const invalidProps = (input: FormField) => (error && field === input ? { "aria-invalid": true, "aria-describedby": "auth-error" } as const : {});

  const title = work ? t(`work.${mode}Title`) : mode === "signup" && role ? e(`title.${role}`) : t(`${mode}.title`);
  const sub = work ? t("work.sub") : mode === "signup" && role ? e(`sub.${role}`) : mode === "signup" && plans ? t("signup.subPlans") : t(`${mode}.sub`);

  /** The error under the field it is about (the one that also carries aria-invalid). */
  const fieldError = (input: FormField) => error && field === input ? (
    <p id="auth-error" role="alert" className="field-error">
      {taken ? f.rich("errors.emailTakenLink", { link: (c) => <Link className="link" data-testid="signin-instead" href={`/signin${switchQuery(params)}`}>{c}</Link> }) : error}
      {loginFailed && method === "password" && features?.magicLinkEmail !== false && (
        <> <button type="button" className="link" data-testid="reset-link" onClick={() => setMode("reset")}>{f("resetLink")}</button></>
      )}
    </p>
  ) : null;
  // Is the field the error points at on screen? Then the error sits under it; otherwise it shows above the button.
  const fieldOnScreen: Record<FormField, boolean> = { name: mode === "signup" && method !== "sso" && !codeStep, email: !codeStep, password: method === "password", code: codeStep, "new-password": method === "reset" && codeStep };
  const inlineError = !!error && !!field && fieldOnScreen[field];
  const oauthShown = method !== "sso" && method !== "reset" && !codeStep && (!!features?.google || !!features?.apple);
  const submitLabel = method === "sso" ? f("sso.submit") : (method === "code" || method === "reset") && !codeStep ? f("sendCode")
    : method === "reset" ? f("reset.submit") : mode === "signup" && plan !== "free" && !selfHosted ? f("continueTrial") : t(`${mode}.submit`);

  /** A password field with its eye and Caps Lock line (password-input.tsx). */
  const passwordField = (id: "password" | "new-password", value: string, set: (v: string) => void, props: { autoComplete: string; placeholder?: string; describedBy?: string }) => (
    <PasswordInput
      id={id} name={id} required {...invalidProps(id)} maxLength={id === "new-password" ? 200 : undefined} autoComplete={props.autoComplete} enterKeyHint="go" placeholder={props.placeholder}
      value={value} onValue={(v) => { set(v); edited(id); }}
      {...(props.describedBy && !(error && field === id) ? { "aria-describedby": props.describedBy } : {})}
    />
  );

  return (
    <div className="au">
      <div className="au-card">
      <header className="au-head">
        <Vixi state="wave" size={88} priority />
        {work && <p className="au-eyebrow" data-testid="work-intent">{t("work.eyebrow", { plan: t(`work.plans.${work.tier}`) })}</p>}
        <h1 className="au-title">{method === "reset" ? f("reset.title") : title}</h1>
        {/* One line under the title. Once a code is out it says so (and is the code field's description), instead of a second paragraph in the form. */}
        <p
          className="au-sub" key={codeStep ? "code" : method === "reset" ? "reset" : method === "sso" ? "sso" : "main"} id={codeStep ? "code-sent" : undefined} role={codeStep ? "status" : undefined}
          data-testid={codeStep && resent ? "code-resent" : method === "reset" ? "reset-password" : method === "sso" ? "sso-help" : undefined}
        >
          {codeStep ? f.rich(resent ? "codeResent" : "codeSent", { email: email.trim(), strong: (c) => <strong className="font-medium text-text">{c}</strong> })
            : method === "reset" ? f("reset.sub") : method === "sso" ? f("sso.help") : sub}
        </p>
      </header>
      <div className="au-stack">
        {loadError && <ErrorBox onRetry={() => location.reload()} retryLabel={f("retry")}>{loadError}</ErrorBox>}
        {invite && <p role="note" className="au-note" data-testid="invite-note">{f("invite")}</p>}
        {mode === "signup" && selfHosted && <JoinNote mode={h?.config?.registrationMode} />}
        {signedOut && !invite && <p role="note" className="au-note" data-testid="signed-out-note">{f("signedOut")}</p>}
        {accountDeleted && !invite && <p role="status" className="au-note" data-testid="account-deleted-note">{f.has("accountDeleted") ? f("accountDeleted") : "Your account and its data were deleted."}</p>}
        {/* Until /v1/config answers, the Google button is held in place (same size, invisible), so the fields below do not jump. */}
        {!h && !loadError && mode === "signup" && method !== "sso" && method !== "reset" && (
          <div className="au-oauth invisible" aria-hidden inert data-testid="signup-oauth-placeholder">
            <button type="button" tabIndex={-1} className="btn btn-secondary btn-lg btn-block">{f("google")}</button>
            <p className="rule-or mt-2">{f("or")}</p>
          </div>
        )}
        {oauthShown && (
          <div className="au-oauth">
            {features?.google && <button type="button" className="btn btn-secondary btn-lg btn-block" onClick={() => oauth("google")}><GoogleGlyph />{f("google")}</button>}
            {features?.apple && <button type="button" className="btn btn-secondary btn-lg btn-block" onClick={() => oauth("apple")}><AppleGlyph />{f("apple")}</button>}
            <p className="rule-or mt-2">{f("or")}</p>
          </div>
        )}
        <form ref={formRef} onSubmit={submit} onKeyDown={enterNext} className="au-stack" noValidate>
          {method !== "sso" && method !== "reset" && features?.magicLinkEmail !== false && (
            // Two toggle buttons (not tabs: there are no tab panels, the form below changes in place).
            <div role="group" aria-label={f("method")} className="seg" style={{ ["--n" as string]: 2, ["--i" as string]: method === "code" ? 1 : 0 }}>
              <span aria-hidden className="seg-thumb" />
              {(["password", "code"] as const).map((m) => (
                <button key={m} type="button" aria-pressed={method === m} className="seg-opt" onClick={() => setMode(m)}>
                  {m === "password" ? f("password") : f("emailCode")}
                </button>
              ))}
            </div>
          )}
          {mode === "signup" && method !== "sso" && !codeStep && (
            <div>
              <label htmlFor="name" className="label">{f("name")}</label>
              <input id="name" name="name" {...invalidProps("name")} className="input" autoComplete="name" autoCapitalize="words" enterKeyHint="next" maxLength={80} value={name} onChange={(e) => { setName(e.target.value); edited("name"); }} placeholder={f("namePlaceholder")} />
              {fieldError("name")}
            </div>
          )}
          {!codeStep && (
            <div>
              <label htmlFor="email" className="label">{f("email")}</label>
              <input id="email" name="email" type="email" inputMode="email" required {...invalidProps("email")} className="input" autoComplete={autofillOn ? "username webauthn" : "email"} autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint={method === "password" ? "next" : "go"} value={email} onChange={(e) => { setEmail(e.target.value); edited("email"); }} onBlur={() => setEmailLeft(true)} placeholder={f("emailPlaceholder")} dir="ltr" />
              {fieldError("email")}
              {emailLeft && email.trim() !== "" && !isFullEmail(email) && !(error && field === "email") && <p className="field-error" id="email-hint" data-testid="email-inline-error">{f("errors.emailInvalid")}</p>}
            </div>
          )}
          {method === "password" && (
            // "Forgot password?" shows in the label's row but follows the field in the page: Tab goes Email, Password.
            <div className="au-field au-pw">
              <label htmlFor="password" className="label">{f("password")}</label>
              {passwordField("password", password, setPassword, { autoComplete: mode === "signup" ? "new-password" : "current-password", placeholder: mode === "signup" ? undefined : f("passwordCurrent"), describedBy: mode === "signup" ? "password-hint" : undefined })}
              {mode === "signin" && features?.magicLinkEmail !== false && (
                <button type="button" className="au-quiet au-forgot" data-testid="forgot-password" onClick={() => setMode("reset")}>{f("forgot")}</button>
              )}
              {fieldError("password")}
              {/* The rule stays in view and ticks itself once it is met. */}
              {mode === "signup" && !(error && field === "password") && <p className="au-rule" id="password-hint" data-testid="password-hint" data-ok={password.length >= 8}><RuleTick />{f("passwordNew")}</p>}
            </div>
          )}
          {codeStep && (
            <div className="au-field">
              <label htmlFor="code" className="label">{f("code")}</label>
              {/* No maxLength: a pasted "123 456" or "123-456" must arrive whole before the digits are picked out. */}
              <input
                id="code" name="code" required aria-describedby="code-sent" {...invalidProps("code")} inputMode="numeric" autoComplete="one-time-code" enterKeyHint="go" autoFocus
                className="input au-code" value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); edited("code"); }}
              />
              {fieldError("code")}
              {devCode && <p className="field-help" data-testid="dev-code">{f.rich("devCode", { value: devCode, mono: (c) => <span className="font-mono">{c}</span> })}</p>}
              <div className="au-row">
                <button type="button" className="au-quiet" onClick={otherEmail}>{f("otherEmail")}</button>
                <button type="button" className="au-quiet" data-testid="code-resend" disabled={busy || waitLeft > 0} onClick={() => void resend()}>{f("resend")}{waitLeft > 0 && <span data-testid="code-wait"> · {countdown(waitLeft)}</span>}</button>
              </div>
            </div>
          )}
          {method === "reset" && codeStep && (
            <div className="au-field">
              <label htmlFor="new-password" className="label">{f("reset.newPassword")}</label>
              {passwordField("new-password", newPassword, setNewPassword, { autoComplete: "new-password", describedBy: "new-password-hint" })}
              {fieldError("new-password")}
              {!(error && field === "new-password") && <p className="au-rule" id="new-password-hint" data-ok={newPassword.length >= 8}><RuleTick />{f("passwordNew")}</p>}
            </div>
          )}
          {mode === "signup" && role && method !== "sso" && <RoleChoice role={role} onChange={setRole} />}
          {/* The plan picker keeps its room until /v1/config answers, so the button under it does not jump. */}
          {mode === "signup" && !work && !role && !h && !loadError && <div className="invisible" aria-hidden inert data-testid="signup-plan-placeholder"><PlanChoice plan={plan} interval={interval} onChange={setPlan} /></div>}
          {mode === "signup" && !work && !role && plans && <PlanChoice plan={plan} interval={interval} onChange={setPlan} />}
          {error && !inlineError && (
            <div id="auth-error">
              <ErrorBox onRetry={needsUpdate(error) ? () => location.reload() : undefined}>
                {error}
                {loginFailed && method === "password" && features?.magicLinkEmail !== false && (
                  <> <button type="button" className="link" data-testid="reset-link" onClick={() => setMode("reset")}>{f("resetLink")}</button></>
                )}
              </ErrorBox>
            </div>
          )}
          <div className={mode === "signup" ? "pg-sticky-action" : undefined}>
            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy || !h || submitWait > 0}>
              {busy && <Spinner className="size-4" />}
              {submitLabel}
              {submitWait > 0 && <span data-testid="auth-wait" aria-live="polite"> · {countdown(submitWait)}</span>}
            </button>
          </div>
        </form>
      </div>
      {(method === "reset" || method === "sso") && (
        <div className="au-links">
          {method === "reset"
            ? <button type="button" className="btn btn-ghost btn-sm" data-testid="reset-back" onClick={() => setMode("password")}>{f("reset.back")}</button>
            : <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMode("password")}>{f("sso.back")}</button>}
        </div>
      )}
      {mode === "signin" && method !== "reset" && method !== "sso" && (
        <div className="au-links">
          {passkeysOn && <button type="button" className="btn btn-secondary" data-testid="passkey-signin" disabled={busy || passkeyBusy || !h} onClick={() => void passkey()}>{passkeyBusy && <Spinner className="size-4" />}{f("passkey")}</button>}
          {!selfHosted && <button type="button" className="btn btn-secondary" data-testid="sso-start" onClick={() => setMode("sso")}>{f("sso.button")}</button>}
        </div>
      )}
      </div>
      {!(closed && mode === "signin") && <p className="au-foot">
        {mode === "signup"
          ? t.rich("signup.switch", { link: (c) => <Link className="link" href={`/signin${switchQuery(params)}`}>{c}</Link> })
          : t.rich("signin.switch", { link: (c) => <Link className="link" href={`/signup${switchQuery(params)}`}>{c}</Link> })}
      </p>}
      {mode === "signup" && !selfHosted && <p className="au-foot">{t.rich("signup.agree", { terms: (c) => <Link href="/terms">{c}</Link>, privacy: (c) => <Link href="/privacy">{c}</Link> })}</p>}
      <ServerControl />
    </div>
  );
}
