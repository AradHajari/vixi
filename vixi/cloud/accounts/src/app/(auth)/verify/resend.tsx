"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Field, Notice, Spinner } from "@/components/form-bits";
import { authClient, authErrorMessage } from "@/lib/auth-client";

export function ResendVerification({ initialEmail }: { initialEmail: string }) {
  const [email, setEmail] = useState(initialEmail);
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setState("busy");
    setError(null);
    const { error: err } = await authClient.sendVerificationEmail({ email, callbackURL: "/" });
    if (err) {
      setError(authErrorMessage(err));
      setState("idle");
      return;
    }
    setState("sent");
  };

  return (
    <div className="grid gap-4">
      {error ? <Notice kind="error">{error}</Notice> : null}
      {state === "sent" ? <Notice kind="success">Sent. The new link replaces the old one.</Notice> : null}
      <form onSubmit={onSubmit} className="grid gap-4" noValidate>
        {initialEmail ? null : (
          <Field label="Email" type="email" name="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        )}
        <button type="submit" className="btn btn-secondary btn-block" disabled={state === "busy" || !email}>
          {state === "busy" ? <Spinner label="Sending" /> : null} Send the link again
        </button>
      </form>
      <p className="text-center text-[15px] muted">
        Wrong address?{" "}
        <Link href="/sign-up" className="link">
          Start over
        </Link>
      </p>
    </div>
  );
}
