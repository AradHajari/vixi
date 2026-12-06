"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Field, Notice, Spinner } from "@/components/form-bits";
import { authClient, authErrorMessage } from "@/lib/auth-client";

type Msg = { kind: "error" | "success"; text: string } | null;

function useAction() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const run = async (fn: () => Promise<Msg>) => {
    setBusy(true);
    setMsg(null);
    try {
      setMsg(await fn());
    } catch (err) {
      setMsg({ kind: "error", text: err instanceof Error ? err.message : "Something went wrong." });
    } finally {
      setBusy(false);
    }
  };
  return { busy, msg, run };
}

/** Data fetched on mount, with a reload function; null while the first load runs. */
function useLoaded<T>(fetcher: () => Promise<T>): [T | null, () => Promise<void>] {
  const [value, setValue] = useState<T | null>(null);
  const reload = useCallback(async () => setValue(await fetcher()), [fetcher]);
  useEffect(() => {
    let live = true;
    fetcher().then(
      (v) => live && setValue(v),
      () => live && setValue(null),
    );
    return () => {
      live = false;
    };
  }, [fetcher]);
  return [value, reload];
}

function Message({ msg }: { msg: Msg }) {
  return msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null;
}

export function ProfileForm({ name: initial, email }: { name: string; email: string }) {
  const router = useRouter();
  const [name, setName] = useState(initial);
  const { busy, msg, run } = useAction();
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { error } = await authClient.updateUser({ name: name.trim() });
      if (error) return { kind: "error", text: authErrorMessage(error) };
      router.refresh();
      return { kind: "success", text: "Saved." };
    });
  };
  return (
    <form onSubmit={onSubmit} className="grid gap-4 max-w-[420px]">
      <Message msg={msg} />
      <Field label="Name" name="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required />
      <Field label="Email" name="email" value={email} readOnly disabled hint="Contact support to change your email." />
      <div>
        <button type="submit" className="btn btn-primary" disabled={busy || !name.trim() || name.trim() === initial}>
          Save
        </button>
      </div>
    </form>
  );
}

export function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const { busy, msg, run } = useAction();
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { error } = await authClient.changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: true });
      if (error) return { kind: "error", text: authErrorMessage(error) };
      setCurrent("");
      setNext("");
      return { kind: "success", text: "Password changed. Other devices are signed out." };
    });
  };
  return (
    <form onSubmit={onSubmit} className="grid gap-4 max-w-[420px]">
      <Message msg={msg} />
      <Field label="Current password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
      <Field label="New password" type="password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} />
      <div>
        <button type="submit" className="btn btn-primary" disabled={busy || !current || next.length < 10}>
          Change password
        </button>
      </div>
    </form>
  );
}

interface PasskeyRow {
  id: string;
  name?: string | null;
  createdAt: string | Date;
}

export function PasskeysCard() {
  const { busy, msg, run } = useAction();
  const fetchItems = useCallback(async () => {
    const { data } = await authClient.passkey.listUserPasskeys();
    return (data as PasskeyRow[] | null) ?? [];
  }, []);
  const [items, load] = useLoaded(fetchItems);
  const add = () =>
    run(async () => {
      const res = await authClient.passkey.addPasskey({ name: deviceLabel() });
      if (res?.error) return { kind: "error", text: authErrorMessage(res.error) };
      await load();
      return { kind: "success", text: "Passkey added." };
    });
  const remove = (id: string) =>
    run(async () => {
      const { error } = await authClient.passkey.deletePasskey({ id });
      if (error) return { kind: "error", text: authErrorMessage(error) };
      await load();
      return null;
    });
  return (
    <div className="grid gap-4">
      <Message msg={msg} />
      {items === null ? (
        <Spinner />
      ) : items.length === 0 ? (
        <p className="muted text-[15px]">No passkeys yet.</p>
      ) : (
        <ul className="divide-y divide-line border border-line rounded-2xl">
          {items.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-4 px-4 py-3">
              <div>
                <p className="font-medium">{p.name || "Passkey"}</p>
                <p className="muted text-[13px]">Added {new Date(p.createdAt).toLocaleDateString()}</p>
              </div>
              <button type="button" className="btn btn-ghost text-[14px]" disabled={busy} onClick={() => void remove(p.id)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void add()}>
          Add a passkey
        </button>
      </div>
    </div>
  );
}

function deviceLabel(): string {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad/.test(ua) ? "iPhone or iPad" : /Mac/.test(ua) ? "Mac" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : "This device";
  return os;
}

interface SessionRow {
  id: string;
  token: string;
  userAgent?: string | null;
  ipAddress?: string | null;
  createdAt: string | Date;
  updatedAt: string | Date;
}

function describeAgent(ua: string | null | undefined): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "macOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

export function SessionsCard({ currentSessionId }: { currentSessionId: string }) {
  const { busy, msg, run } = useAction();
  const fetchItems = useCallback(async () => {
    const { data } = await authClient.listSessions();
    return (data as SessionRow[] | null) ?? [];
  }, []);
  const [items, load] = useLoaded(fetchItems);
  const revoke = (token: string) =>
    run(async () => {
      const { error } = await authClient.revokeSession({ token });
      if (error) return { kind: "error", text: authErrorMessage(error) };
      await load();
      return null;
    });
  const revokeOthers = () =>
    run(async () => {
      const { error } = await authClient.revokeOtherSessions();
      if (error) return { kind: "error", text: authErrorMessage(error) };
      await load();
      return { kind: "success", text: "Signed out everywhere else." };
    });
  return (
    <div className="grid gap-4">
      <Message msg={msg} />
      {items === null ? (
        <Spinner />
      ) : (
        <ul className="divide-y divide-line border border-line rounded-2xl">
          {items.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-4 px-4 py-3">
              <div>
                <p className="font-medium">
                  {describeAgent(s.userAgent)}
                  {s.id === currentSessionId ? <span className="ml-2 text-[12px] px-2 py-0.5 rounded-full bg-mist muted">This device</span> : null}
                </p>
                <p className="muted text-[13px]">
                  Last active {new Date(s.updatedAt).toLocaleString()}
                  {s.ipAddress ? ` · ${s.ipAddress}` : ""}
                </p>
              </div>
              {s.id === currentSessionId ? null : (
                <button type="button" className="btn btn-ghost text-[14px]" disabled={busy} onClick={() => void revoke(s.token)}>
                  Sign out
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {items && items.length > 1 ? (
        <div>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void revokeOthers()}>
            Sign out everywhere else
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function KeepAwake({ allowed, enabled: initial }: { allowed: boolean; enabled: boolean }) {
  const [enabled, setEnabled] = useState(initial && allowed);
  const { busy, msg, run } = useAction();
  const toggle = () =>
    run(async () => {
      const res = await fetch("/api/me/agent/keep-awake", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: !enabled }),
      });
      const body = (await res.json().catch(() => ({}))) as { keepAwake?: boolean; message?: string };
      if (!res.ok) return { kind: "error", text: body.message ?? "Couldn't change that." };
      setEnabled(Boolean(body.keepAwake));
      return { kind: "success", text: body.keepAwake ? "Vixi will stay awake." : "Vixi will rest when idle." };
    });
  return (
    <div className="grid gap-4">
      <Message msg={msg} />
      <label className="flex items-center justify-between gap-6 max-w-[520px]">
        <span>
          <span className="font-medium block">Keep Vixi awake</span>
          <span className="muted text-[14px]">{allowed ? "Uses no extra allowance." : "Available on Pro."}</span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Keep Vixi awake"
          disabled={busy || !allowed}
          onClick={() => void toggle()}
          className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${enabled ? "bg-ink" : "bg-line"}`}
        >
          <span className={`inline-block size-5 rounded-full bg-paper shadow transition-transform ${enabled ? "translate-x-6" : "translate-x-1"}`} />
        </button>
      </label>
    </div>
  );
}

export function DangerZone() {
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const { busy, msg, run } = useAction();
  const start = () =>
    run(async () => {
      const { error } = await authClient.deleteUser({ callbackURL: "/sign-in?deleted=1" });
      if (error) return { kind: "error", text: authErrorMessage(error) };
      setConfirming(false);
      return { kind: "success", text: "Check your email to confirm. Nothing is deleted until you open the link." };
    });
  return (
    <div className="grid gap-4 max-w-[480px]">
      <Message msg={msg} />
      {confirming ? (
        <div className="grid gap-3">
          <Field label='Type "delete" to confirm' value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          <div className="flex gap-3">
            <button type="button" className="btn btn-danger" disabled={busy || typed.trim().toLowerCase() !== "delete"} onClick={() => void start()}>
              Email me a confirmation link
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div>
          <button type="button" className="btn btn-secondary text-danger" onClick={() => setConfirming(true)}>
            Delete my account
          </button>
        </div>
      )}
    </div>
  );
}
