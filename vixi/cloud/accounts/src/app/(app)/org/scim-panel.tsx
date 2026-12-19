"use client";

import { useCallback, useState } from "react";
import { Notice, Spinner } from "@/components/form-bits";
import type { ScimStatus } from "@/lib/scim-admin";

/** Directory sync (SCIM) on the organization page: owners and admins only. */

function date(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { year: "numeric", month: "short", day: "numeric" });
}

async function call<T>(body: unknown): Promise<T> {
  const res = await fetch("/api/org/scim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new Error(data.message ?? "Something went wrong. Try again.");
  return data;
}

function Copyable({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="grid gap-1">
      <span className="muted text-[13px]">{label}</span>
      <div className="flex flex-wrap items-center gap-3">
        <code className="break-all text-[14px]">{value}</code>
        <button
          type="button"
          className="btn btn-ghost text-[14px]"
          onClick={() => {
            void navigator.clipboard.writeText(value).then(() => setCopied(true));
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

export function ScimPanel({ initial }: { initial: ScimStatus }) {
  const [status, setStatus] = useState<ScimStatus>(initial);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = useCallback(async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, []);

  const withToken = (action: "connect" | "rotate") =>
    act(action, async () => {
      const out = await call<{ token: string; status: ScimStatus }>({ action });
      setToken(out.token);
      setStatus(out.status);
    });

  const active = status.credentials.filter((c) => c.status === "active");
  return (
    <div className="grid gap-6">
      {error ? <Notice kind="error">{error}</Notice> : null}
      {token ? (
        <Notice kind="success">
          <div className="grid gap-2">
            <span>Copy this token into your identity provider now. It won&apos;t be shown again.</span>
            <Copyable label="Token" value={token} />
          </div>
        </Notice>
      ) : null}
      {!status.connection ? (
        <>
          <p className="muted text-[15px]">
            Not connected. With directory sync, your identity provider (Okta, Microsoft Entra ID, Google, JumpCloud and others) adds people to this
            team and removes them when they leave, signing them out of Vixi everywhere. Owners are never removed by the directory.
          </p>
          <button type="button" className="btn btn-primary justify-self-start" disabled={busy !== null} onClick={() => void withToken("connect")}>
            {busy === "connect" ? <Spinner label="Connecting" /> : "Connect directory sync"}
          </button>
        </>
      ) : (
        <>
          <Copyable label="SCIM base URL" value={status.baseUrl} />
          <ul className="grid gap-3" aria-label="Directory sync tokens">
            {status.credentials.map((c) => (
              <li key={c.credentialId} className="border border-line rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="text-[14px]">
                  <p className="font-medium">
                    Token created {date(c.createdAt)} <span className="muted">· {c.status}</span>
                  </p>
                  <p className="muted text-[13px]">
                    {c.status === "active" ? `Expires ${date(c.expiresAt)}` : null}
                    {c.lastUsedAt ? ` · last used ${date(c.lastUsedAt)}` : c.status === "active" ? " · not used yet" : null}
                  </p>
                </div>
                {c.status === "active" ? (
                  <button
                    type="button"
                    className="btn btn-ghost text-[14px]"
                    disabled={busy !== null}
                    onClick={() => {
                      const last = active.length === 1;
                      const msg = last
                        ? "Revoke the only token? Directory sync stops until you create a new one; everyone stays in the team."
                        : "Revoke this token? Your identity provider must be using the newer one.";
                      if (!window.confirm(msg)) return;
                      void act(c.credentialId, async () => {
                        setStatus((await call<{ status: ScimStatus }>({ action: "revoke", credentialId: c.credentialId })).status);
                      });
                    }}
                  >
                    {busy === c.credentialId ? <Spinner label="Revoking" /> : "Revoke"}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="btn btn-ghost" disabled={busy !== null || active.length >= 2} onClick={() => void withToken("rotate")}>
              {busy === "rotate" ? <Spinner label="Creating" /> : "New token"}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy !== null}
              onClick={() => {
                if (!window.confirm("Disconnect directory sync? Everyone the directory added or manages leaves the team (owners stay). To stop syncing but keep everyone, revoke the tokens instead.")) return;
                void act("disconnect", async () => {
                  setToken(null);
                  setStatus((await call<{ status: ScimStatus }>({ action: "disconnect" })).status);
                });
              }}
            >
              {busy === "disconnect" ? <Spinner label="Disconnecting" /> : "Disconnect"}
            </button>
          </div>
          <p className="muted text-[13px]">
            A new token works alongside the current one (two at most), so you can switch your identity provider over, then revoke the old one.
            Tokens last a year.
          </p>
        </>
      )}
    </div>
  );
}
