"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { continueAfterSignIn, Field, Notice, Spinner } from "@/components/form-bits";
import { SocialButtons } from "@/components/social-buttons";
import { authClient, authErrorMessage } from "@/lib/auth-client";

type Mode = "password" | "code-email" | "code-enter" | "sso";

export function SignInForm({ next, google, apple, signUpHref }: { next: string; google: boolean; apple: boolean; signUpHref: string }) {
  const [mode, setMode] = useState<Mode>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }

  const onPassword = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { data, error: err } = await authClient.signIn.email({ email, password, callbackURL: next });
      if (err) {
        setError(authErrorMessage(err));
        return;
      }
      continueAfterSignIn(data, next);
    });
  };

  const onSendCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { error: err } = await authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" });
      if (err) {
        setError(authErrorMessage(err));
        return;
      }
      setInfo(`We sent a 6-digit code to ${email}.`);
      setMode("code-enter");
    });
  };

  const onCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { data, error: err } = await authClient.signIn.emailOtp({ email, otp: otp.trim() });
      if (err) {
        setError(authErrorMessage(err));
        return;
      }
      continueAfterSignIn(data, next);
    });
  };

  const onSso = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { data, error: err } = await authClient.signIn.sso({ email: email.trim(), callbackURL: next, errorCallbackURL: "/sign-in?sso=failed" });
      if (err) {
        setError(err.code === "NO_PROVIDER_FOUND" || err.status === 404 ? "Your organization hasn't set up single sign-on for that email." : authErrorMessage(err));
        return;
      }
      continueAfterSignIn(data, next);
    });
  };

  const onPasskey = () =>
    run(async () => {
      const res = await authClient.signIn.passkey();
      if (res?.error) {
        setError(authErrorMessage(res.error));
        return;
      }
      continueAfterSignIn(res?.data, next);
    });

  return (
    <div className="grid gap-5">
      {error ? <Notice kind="error">{error}</Notice> : null}
      {info && mode === "code-enter" ? <Notice>{info}</Notice> : null}

      {mode === "password" ? (
        <form onSubmit={onPassword} className="grid gap-4" noValidate>
          <Field label="Email" type="email" name="email" autoComplete="username webauthn" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Field
            label="Password"
            type="password"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <div className="flex justify-end -mt-1">
            <Link href="/reset-password" className="link text-[14px]">
              Forgot password?
            </Link>
          </div>
          <button type="submit" className="btn btn-primary btn-block" disabled={busy || !email || !password}>
            {busy ? <Spinner label="Signing in" /> : null} Sign in
          </button>
        </form>
      ) : null}

      {mode === "code-email" ? (
        <form onSubmit={onSendCode} className="grid gap-4" noValidate>
          <Field label="Email" type="email" name="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <button type="submit" className="btn btn-primary btn-block" disabled={busy || !email}>
            {busy ? <Spinner label="Sending" /> : null} Email me a code
          </button>
        </form>
      ) : null}

      {mode === "code-enter" ? (
        <form onSubmit={onCode} className="grid gap-4" noValidate>
          <Field
            label="6-digit code"
            name="otp"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={6}
            required
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
          />
          <button type="submit" className="btn btn-primary btn-block" disabled={busy || otp.length !== 6}>
            {busy ? <Spinner label="Checking" /> : null} Sign in
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setMode("code-email")}>
            Use a different email
          </button>
        </form>
      ) : null}

      {mode === "sso" ? (
        <form onSubmit={onSso} className="grid gap-4" noValidate>
          <Field label="Work email" type="email" name="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <button type="submit" className="btn btn-primary btn-block" disabled={busy || !email}>
            {busy ? <Spinner label="Continuing" /> : null} Continue with single sign-on
          </button>
        </form>
      ) : null}

      <div className="divider">or</div>

      <div className="grid gap-3">
        <button type="button" className="btn btn-secondary btn-block" onClick={() => void onPasskey()} disabled={busy}>
          Sign in with a passkey
        </button>
        {mode === "password" ? (
          <button type="button" className="btn btn-secondary btn-block" onClick={() => setMode("code-email")}>
            Email me a sign-in code
          </button>
        ) : (
          <button type="button" className="btn btn-secondary btn-block" onClick={() => setMode("password")}>
            Sign in with password
          </button>
        )}
        {mode !== "sso" ? (
          <button type="button" className="btn btn-secondary btn-block" onClick={() => setMode("sso")}>
            Sign in with single sign-on
          </button>
        ) : null}
        <SocialButtons google={google} apple={apple} callbackURL={next} disabled={busy} onError={setError} />
      </div>

      <p className="text-center text-[15px] muted mt-2">
        New to Vixi AI?{" "}
        <Link href={signUpHref as "/sign-up"} className="link">
          Create an account
        </Link>
      </p>
    </div>
  );
}
