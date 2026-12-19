"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Field, Notice, Spinner } from "@/components/form-bits";
import { authClient, authErrorMessage } from "@/lib/auth-client";

export function RequestReset() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setState("busy");
    setError(null);
    const { error: err } = await authClient.requestPasswordReset({ email, redirectTo: "/reset-password" });
    if (err) {
      setError(authErrorMessage(err));
      setState("idle");
      return;
    }
    setState("sent");
  };
  if (state === "sent") {
    return (
      <div className="grid gap-4">
        <Notice kind="success">If there&apos;s an account for {email}, a reset link is on its way. It works for one hour.</Notice>
        <Link href="/sign-in" className="btn btn-secondary btn-block">
          Back to sign in
        </Link>
      </div>
    );
  }
  return (
    <form onSubmit={onSubmit} className="grid gap-4" noValidate>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Field label="Email" type="email" name="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      <button type="submit" className="btn btn-primary btn-block" disabled={state === "busy" || !email}>
        {state === "busy" ? <Spinner label="Sending" /> : null} Send reset link
      </button>
      <Link href="/sign-in" className="btn btn-ghost">
        Back to sign in
      </Link>
    </form>
  );
}

export function SetNewPassword({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setState("busy");
    setError(null);
    const { error: err } = await authClient.resetPassword({ newPassword: password, token });
    if (err) {
      setError(authErrorMessage(err));
      setState("idle");
      return;
    }
    setState("done");
  };
  if (state === "done") {
    return (
      <div className="grid gap-4">
        <Notice kind="success">Your password is changed.</Notice>
        <Link href="/sign-in" className="btn btn-primary btn-block">
          Sign in
        </Link>
      </div>
    );
  }
  return (
    <form onSubmit={onSubmit} className="grid gap-4" noValidate>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Field
        label="New password"
        type="password"
        name="password"
        autoComplete="new-password"
        minLength={10}
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        hint="At least 10 characters."
      />
      <button type="submit" className="btn btn-primary btn-block" disabled={state === "busy" || password.length < 10}>
        {state === "busy" ? <Spinner label="Saving" /> : null} Save password
      </button>
    </form>
  );
}
