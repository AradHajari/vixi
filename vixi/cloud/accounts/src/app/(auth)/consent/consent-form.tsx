"use client";

import { useState } from "react";
import { Notice } from "@/components/form-bits";
import { authClient, authErrorMessage } from "@/lib/auth-client";

export function ConsentForm({ scope }: { scope: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decide = async (accept: boolean) => {
    setBusy(true);
    setError(null);
    const { data, error: err } = await authClient.oauth2.consent({ accept, scope });
    if (err) {
      setError(authErrorMessage(err));
      setBusy(false);
      return;
    }
    const url = (data as { url?: string } | null)?.url;
    if (url) window.location.assign(url);
  };
  return (
    <div className="grid gap-3">
      {error ? <Notice kind="error">{error}</Notice> : null}
      <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={() => void decide(true)}>
        Allow
      </button>
      <button type="button" className="btn btn-secondary btn-block" disabled={busy} onClick={() => void decide(false)}>
        Don&apos;t allow
      </button>
    </div>
  );
}
