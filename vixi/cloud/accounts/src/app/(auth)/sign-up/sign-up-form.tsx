"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { continueAfterSignIn, Field, Notice, Spinner } from "@/components/form-bits";
import { SocialButtons } from "@/components/social-buttons";
import { authClient, authErrorMessage } from "@/lib/auth-client";

export function SignUpForm({ google, apple, next, signInHref }: { google: boolean; apple: boolean; next: string; signInHref: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tooShort = password.length > 0 && password.length < 10;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { data, error: err } = await authClient.signUp.email({ name: name.trim(), email: email.trim(), password, callbackURL: next });
      if (err) {
        setError(authErrorMessage(err));
        return;
      }
      // With email verification on there is no session yet: show the check-your-inbox step.
      if (data && "token" in data && data.token) continueAfterSignIn(data, next);
      else router.push(`/verify?email=${encodeURIComponent(email.trim())}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-5">
      {error ? <Notice kind="error">{error}</Notice> : null}
      <form onSubmit={onSubmit} className="grid gap-4" noValidate>
        <Field label="Name" name="name" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} />
        <Field label="Email" type="email" name="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field
          label="Password"
          type="password"
          name="password"
          autoComplete="new-password"
          required
          minLength={10}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint="At least 10 characters."
          error={tooShort ? "Use at least 10 characters." : null}
        />
        <button type="submit" className="btn btn-primary btn-block" disabled={busy || !name || !email || password.length < 10}>
          {busy ? <Spinner label="Creating account" /> : null} Create account
        </button>
      </form>
      {google || apple ? <div className="divider">or</div> : null}
      <div className="grid gap-3">
        <SocialButtons google={google} apple={apple} callbackURL={next} disabled={busy} onError={setError} />
      </div>
      <p className="text-[13px] muted text-center">
        By creating an account you agree to the{" "}
        <a className="link" href="https://tavix.dev/terms">
          Terms
        </a>{" "}
        and{" "}
        <a className="link" href="https://tavix.dev/privacy">
          Privacy Policy
        </a>
        .
      </p>
      <p className="text-center text-[15px] muted">
        Already have an account?{" "}
        <Link href={signInHref as "/sign-in"} className="link">
          Sign in
        </Link>
      </p>
    </div>
  );
}
