"use client";
/**
 * First run of a self-hosted server (`needsSetup`): setup code, owner account, who can join, an AI provider, then chat.
 * Everything typed here stays in component state and goes out once, in POST /v1/setup/init. Nothing is stored or logged.
 */
import { HermesApiError, invalidFields, isFullEmail } from "@hermes/client";
import type { LlmProvider, RegistrationMode } from "@hermes/protocol";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { errorMessage, getHermes, type Hermes } from "../lib/hermes";
import { llmInput, LLM_PROVIDERS, type LlmDraft } from "../lib/llm-providers";
import { clearSetupToken, parseSetupToken, setupToken } from "../lib/setup-token";
import { useRouter } from "../platform/router";
import { VixiMark } from "./brand/logo";
import { useT } from "./i18n/provider";
import { JoinMode } from "./join-mode";
import { LlmFields } from "./llm-fields";
import { PasswordInput } from "./password-input";
import { ServerControl } from "./server-picker";
import { ErrorBox, Spinner } from "./ui";
import "./auth.css";

/** Dispatched on `window` when a setup link was pasted into an open tab. */
export const SETUP_LINK_EVENT = "vixi:setup-link";

/** Shows the wizard instead of `children` (the sign-in form) while a self-hosted server has no owner. */
export function SetupGate({ children }: { children: ReactNode }) {
  const [h, setH] = useState<Hermes | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    let live = true;
    // Unreachable: the sign-in form says so and offers Retry.
    getHermes().then((x) => {
      if (!live) return;
      if (!x.config?.needsSetup) clearSetupToken();
      setH(x);
    }, () => undefined);
    return () => { live = false; };
  }, []);
  if (!done && h?.config?.edition === "self-hosted" && h.config.needsSetup && !h.client.signedIn) {
    return <SetupWizard h={h} onAlreadySetUp={() => { clearSetupToken(); if (h.config) h.config.needsSetup = false; setDone(true); }} />;
  }
  // Opened from the installer's link: no flash of the sign-in form before the wizard.
  if (!h && setupToken()) return <div className="au flex justify-center py-16"><Spinner /></div>;
  return <>{children}</>;
}

type Step = "token" | "account" | "join" | "model";
const STEPS: Step[] = ["token", "account", "join", "model"];
/** A field an error can point at, and the input that carries it. */
type Field = "token" | "name" | "email" | "password";
const FIELD_ID: Record<Field, string> = { token: "setup-token", name: "name", email: "email", password: "password" };

export function SetupWizard({ h, onAlreadySetUp }: { h: Hermes; onAlreadySetUp: () => void }) {
  const router = useRouter();
  const t = useT("app.selfHosted.setup");
  const join = useT("app.selfHosted.join");
  const back = useT("app.selfHosted.server");
  const auth = useT("auth");
  const f = auth.sub("form");
  const [token, setToken] = useState(() => setupToken() ?? "");
  const [step, setStep] = useState<Step>(token ? "account" : "token");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<RegistrationMode>("single-user");
  const [llm, setLlm] = useState<LlmDraft>({ provider: "openai", secret: "", model: "" });
  const [llmError, setLlmError] = useState<"needKey" | "needUrl" | null>(null);
  // An error with a `field` shows under that field; one without (the server is down) shows above the button.
  const [error, setError] = useState<string | null>(null);
  const [field, setField] = useState<Field | null>(null);
  const [refused, setRefused] = useState(0);
  const [complete, setComplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  // Each step replaces the last in place: move focus to its title, so it is read out and Tab starts at the top.
  useEffect(() => { if (first.current) first.current = false; else title.current?.focus(); }, [step]);
  // A refused Continue puts the cursor in the field that is wrong (after the step above, so it wins when the step changed too).
  useEffect(() => { if (refused && field) document.getElementById(FIELD_ID[field])?.focus(); }, [refused]); // eslint-disable-line react-hooks/exhaustive-deps
  const clear = () => { setError(null); setField(null); };
  const refuse = (at: Field, message: string) => { setField(at); setError(message); setRefused((n) => n + 1); };
  /** Said on leaving a field (not only on Continue); never moves the cursor. */
  const note = (at: Field, message: string) => { setField(at); setError(message); };
  const emailProblem = () => (isFullEmail(email) ? null : f("errors.emailInvalid"));
  const passwordProblem = () => (password.length >= 8 ? null : f("errors.passwordShort"));
  const invalid = (at: Field, hint?: string) => (error && field === at ? { "aria-invalid": true, "aria-describedby": "setup-field-error" } as const : hint ? { "aria-describedby": hint } : {});
  const fieldError = (at: Field) => (error && field === at ? <p id="setup-field-error" role="alert" className="field-error">{error}</p> : null);

  useEffect(() => {
    const onLink = () => { const code = setupToken(); if (code) { setToken(code); setStep((s) => (s === "token" ? "account" : s)); } };
    window.addEventListener(SETUP_LINK_EVENT, onLink);
    return () => window.removeEventListener(SETUP_LINK_EVENT, onLink);
  }, []);

  const go = (s: Step) => { clear(); setLlmError(null); setStep(s); };

  async function finish(withModel: boolean) {
    if (busy) return;
    const input = withModel ? llmInput(llm) : null;
    if (typeof input === "string") { setLlmError(input); return; }
    setBusy(true); clear(); setLlmError(null);
    try {
      await h.client.setupInit({ setupToken: token, email: email.trim(), password, ...(name.trim() ? { name: name.trim() } : {}), registrationMode: mode, ...(input ? { llm: input } : {}) });
      clearSetupToken();
      if (h.config) { h.config.needsSetup = false; h.config.registrationMode = mode; }
      router.replace("/app");
    } catch (e) {
      setBusy(false);
      const code = e instanceof HermesApiError ? e.code : null;
      if (code === "setup_complete") { clearSetupToken(); setComplete(true); return; }
      if (code === "bad_setup_token") { clearSetupToken(); setToken(""); setStep("token"); refuse("token", t("errors.badToken")); return; }
      // The server refused part of the account: back on that step, at the first field it named.
      const bad = (["email", "password", "name"] as const).find((x) => invalidFields(e as HermesApiError).includes(x));
      if (bad) { setStep("account"); refuse(bad, bad === "email" ? f("errors.emailInvalid") : bad === "password" ? f("errors.passwordShort") : f("errors.checkFields")); return; }
      setField(null); setError(errorMessage(e));
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (step === "token") {
      const code = parseSetupToken(token);
      if (!code) return;
      setToken(code); go("account");
    } else if (step === "account") {
      const e1 = emailProblem();
      if (e1) { refuse("email", e1); return; }
      const e2 = passwordProblem();
      if (e2) { refuse("password", e2); return; }
      go("join");
    } else if (step === "join") go("model");
    else void finish(true);
  }

  if (complete) {
    return (
      <div className="au" data-testid="setup-complete">
        <header className="au-head"><VixiMark size={40} /><h1 className="au-title">{auth("signin.title")}</h1><p className="au-sub">{t("errors.complete")}</p></header>
        <button type="button" className="btn btn-primary btn-lg btn-block" onClick={onAlreadySetUp}>{auth("signin.submit")}</button>
      </div>
    );
  }

  const n = STEPS.indexOf(step);
  const heading = step === "join" ? join("title") : t(`${step}Title`);
  const lead = step === "join" ? join("sub") : t(`${step}Sub`);
  return (
    <div className="au" data-testid="setup-wizard" data-step={step}>
      <header className="au-head">
        <VixiMark size={40} />
        <p className="au-eyebrow">{t("step", { n: n + 1, total: STEPS.length })}</p>
        <h1 className="au-title outline-none" ref={title} tabIndex={-1}>{heading}</h1>
        <p className="au-sub">{lead}</p>
      </header>
      <form className="au-stack au-step" key={step} onSubmit={submit} noValidate>
        {step === "token" && (
          <div>
            <label htmlFor="setup-token" className="label">{t("token")}</label>
            <input id="setup-token" className="input" type="password" autoComplete="off" data-1p-ignore="true" data-lpignore="true" data-bwignore="true" spellCheck={false} dir="ltr" maxLength={1000} value={token} onChange={(e) => { setToken(e.target.value); clear(); }} {...invalid("token")} />
            {fieldError("token")}
          </div>
        )}
        {step === "account" && (<>
          <div>
            <label htmlFor="name" className="label">{f("name")}</label>
            <input id="name" name="name" className="input" autoComplete="name" autoCapitalize="words" enterKeyHint="next" maxLength={80} value={name} onChange={(e) => { setName(e.target.value); if (field === "name") clear(); }} placeholder={f("namePlaceholder")} {...invalid("name")} />
            {fieldError("name")}
          </div>
          <div>
            <label htmlFor="email" className="label">{f("email")}</label>
            <input
              id="email" name="email" className="input" type="email" inputMode="email" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="next" dir="ltr" maxLength={254}
              value={email} onChange={(e) => { setEmail(e.target.value); if (field === "email") clear(); }} placeholder={f("emailPlaceholder")} {...invalid("email")}
              onBlur={() => { const p = email.trim() ? emailProblem() : null; if (p && !error) note("email", p); }}
            />
            {fieldError("email")}
          </div>
          <div>
            <label htmlFor="password" className="label">{f("password")}</label>
            <PasswordInput
              id="password" name="password" autoComplete="new-password" enterKeyHint="go" maxLength={200} value={password} onValue={(v) => { setPassword(v); if (field === "password") clear(); }} {...invalid("password", "password-hint")}
              onBlur={() => { const p = password ? passwordProblem() : null; if (p && !error) note("password", p); }}
            />
            {/* The rule steps aside while the same thing is said as the error. */}
            {fieldError("password") ?? <p className="field-help" id="password-hint">{f("passwordNew")}</p>}
          </div>
        </>)}
        {step === "join" && <JoinMode value={mode} onChange={setMode} />}
        {step === "model" && (<>
          <div>
            <label htmlFor="llm-provider" className="label">{t("provider")}</label>
            {/* A key typed for one provider is never offered to another. */}
            <select id="llm-provider" className="select w-full" value={llm.provider} onChange={(e) => { setLlm({ provider: e.target.value as LlmProvider, secret: "", model: "" }); setLlmError(null); }}>
              {LLM_PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <LlmFields draft={llm} onChange={(d) => { setLlm(d); setLlmError(null); }} error={llmError} />
        </>)}
        {error && !field && <div data-testid="setup-error"><ErrorBox>{error}</ErrorBox></div>}
        <button type="submit" className="btn btn-primary btn-lg btn-block" data-testid="setup-next" disabled={busy || (step === "token" && !token.trim())}>
          {busy && <Spinner className="size-4" />}{step === "model" ? t("finish") : back("continue")}
        </button>
      </form>
      <div className="au-links">
        {n > 0 && <button type="button" className="btn btn-ghost btn-sm" data-testid="setup-back" disabled={busy} onClick={() => go(STEPS[n - 1]!)}>{back("back")}</button>}
        {step === "model" && <button type="button" className="btn btn-ghost btn-sm" data-testid="setup-skip" disabled={busy} onClick={() => void finish(false)}>{t("skip")}</button>}
      </div>
      {(step === "token" || step === "account") && <ServerControl />}
    </div>
  );
}
