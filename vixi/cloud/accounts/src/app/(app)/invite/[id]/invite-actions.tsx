"use client";

import { useState } from "react";
import { Notice, Spinner } from "@/components/form-bits";
import { authClient, authErrorMessage } from "@/lib/auth-client";

export function InviteActions({ invitationId }: { invitationId: string }) {
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);
  const act = async (kind: "accept" | "decline") => {
    setBusy(kind);
    setError(null);
    const { error: err } =
      kind === "accept" ? await authClient.organization.acceptInvitation({ invitationId }) : await authClient.organization.rejectInvitation({ invitationId });
    if (err) {
      setError(authErrorMessage(err));
      setBusy(null);
      return;
    }
    if (kind === "accept") window.location.assign("/org");
    else {
      setDeclined(true);
      setBusy(null);
    }
  };
  if (declined) return <Notice>Invitation declined.</Notice>;
  return (
    <div className="grid gap-4">
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="flex gap-2">
        <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => void act("accept")}>
          {busy === "accept" ? <Spinner label="Joining" /> : null} Join the team
        </button>
        <button type="button" className="btn btn-ghost" disabled={busy !== null} onClick={() => void act("decline")}>
          {busy === "decline" ? <Spinner label="Declining" /> : null} Decline
        </button>
      </div>
    </div>
  );
}
