"use client";

import { useState } from "react";
import { Field, Notice, Spinner } from "@/components/form-bits";
import { authClient, authErrorMessage } from "@/lib/auth-client";
import type { PendingInvite } from "@/lib/org-view";

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function CreateOrg({ emailVerified }: { emailVerified: boolean }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!emailVerified) return <Notice>Confirm your email address first, then come back to start a team.</Notice>;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const slug = slugify(name);
    if (name.trim().length < 2 || !slug) {
      setError("Give the team a name with at least two letters or numbers.");
      return;
    }
    setBusy(true);
    setError(null);
    const { error: err } = await authClient.organization.create({ name: name.trim(), slug, keepCurrentActiveOrganization: false });
    if (err) {
      setError(authErrorMessage(err));
      setBusy(false);
      return;
    }
    window.location.reload();
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4 max-w-md">
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Field label="Team name" name="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required autoComplete="organization" />
      <button type="submit" className="btn btn-primary justify-self-start" disabled={busy}>
        {busy ? <Spinner label="Creating" /> : null} Create team
      </button>
    </form>
  );
}

export function PendingInvites({ invites }: { invites: PendingInvite[] }) {
  return (
    <ul className="divide-y divide-line border border-line rounded-2xl">
      {invites.map((i) => (
        <li key={i.id} className="flex items-center justify-between gap-4 px-4 py-3">
          <div>
            <p className="font-medium">{i.orgName}</p>
            <p className="muted text-[13px]">As {i.role === "admin" ? "an admin" : "a member"}</p>
          </div>
          <a className="btn btn-secondary text-[14px]" href={`/invite/${encodeURIComponent(i.id)}`}>
            View
          </a>
        </li>
      ))}
    </ul>
  );
}
