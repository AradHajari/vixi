"use client";

import type { InputHTMLAttributes, ReactNode } from "react";
import { useId } from "react";

export function Field({
  label,
  hint,
  error,
  ...input
}: { label: string; hint?: ReactNode; error?: string | null } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="input"
        aria-invalid={error ? true : undefined}
        aria-describedby={[hint ? hintId : "", error ? errId : ""].filter(Boolean).join(" ") || undefined}
        {...input}
      />
      {hint ? (
        <p id={hintId} className="muted text-[13px]">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errId} className="text-[13px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function Notice({ kind = "info", children }: { kind?: "info" | "error" | "success"; children: ReactNode }) {
  const cls = kind === "error" ? "notice notice-error" : kind === "success" ? "notice notice-success" : "notice";
  return (
    <div className={cls} role={kind === "error" ? "alert" : "status"} aria-live="polite">
      {children}
    </div>
  );
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <svg className="animate-spin" width="16" height="16" viewBox="0 0 24 24" fill="none" role="img" aria-label={label}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/** After a sign-in: follow the OIDC continuation when there is one, else go to `next`. */
export function continueAfterSignIn(data: unknown, next: string): void {
  const d = data as { redirect?: boolean; url?: string } | null | undefined;
  if (d?.redirect && typeof d.url === "string" && d.url) {
    window.location.assign(d.url);
    return;
  }
  window.location.assign(next);
}
