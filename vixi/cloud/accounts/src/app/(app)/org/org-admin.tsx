"use client";

import { useCallback, useEffect, useState } from "react";
import { Field, Notice, Spinner } from "@/components/form-bits";
import { authClient, authErrorMessage } from "@/lib/auth-client";
import type { Policy } from "@/lib/org-policy";
import type { OrgView } from "@/lib/org-view";

type ErrLike = { code?: string | undefined; message?: string | undefined } | null | undefined;

function date(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { year: "numeric", month: "short", day: "numeric" });
}

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" });
}

/** JSON API call; throws the server's message. */
async function api<T>(path: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new Error(data.message ?? "Something went wrong. Try again.");
  return data;
}

/** Runs an action with busy/error state; a Better Auth `{ error }` result or a throw both show. */
function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (key: string, fn: () => Promise<{ error?: ErrLike } | unknown>, after?: () => void) => {
    setBusy(key);
    setError(null);
    try {
      const out = (await fn()) as { error?: ErrLike } | undefined;
      if (out && typeof out === "object" && "error" in out && out.error) {
        setError(authErrorMessage(out.error));
        return false;
      }
      after?.();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(null);
    }
  }, []);
  return { busy, error, setError, run };
}

const reload = () => window.location.reload();
const toAccount = () => window.location.assign("/org");
const roleName = (role: string) => (role.includes("owner") ? "Owner" : role.includes("admin") ? "Admin" : "Member");

/* People */

export function MemberList(props: { orgId: string; me: string; canManage: boolean; isOwner: boolean; members: OrgView["members"] }) {
  const { busy, error, run } = useAction();
  return (
    <div className="grid gap-4">
      {error ? <Notice kind="error">{error}</Notice> : null}
      <ul className="divide-y divide-line border border-line rounded-2xl" aria-label="Team members">
        {props.members.map((m) => {
          const self = m.userId === props.me;
          // Admins manage members; only owners touch owners and grant ownership.
          const manageable = props.canManage && !self && (props.isOwner || !m.role.includes("owner"));
          return (
            <li key={m.memberId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="font-medium truncate">
                  {m.name || m.email} {self ? <span className="muted text-[13px]">(you)</span> : null}
                </p>
                <p className="muted text-[13px] truncate">
                  {m.email} · joined {date(m.joinedAt)}
                </p>
              </div>
              {manageable ? (
                <div className="flex items-center gap-2">
                  <label className="sr-only" htmlFor={`role-${m.memberId}`}>
                    Role for {m.email}
                  </label>
                  <select
                    id={`role-${m.memberId}`}
                    className="input py-1 w-auto"
                    value={m.role.includes("owner") ? "owner" : m.role.includes("admin") ? "admin" : "member"}
                    disabled={busy !== null}
                    onChange={(e) =>
                      void run(
                        `role-${m.memberId}`,
                        () => authClient.organization.updateMemberRole({ organizationId: props.orgId, memberId: m.memberId, role: e.target.value as "member" }),
                        reload,
                      )
                    }
                  >
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                    {props.isOwner ? <option value="owner">Owner</option> : null}
                  </select>
                  <button
                    type="button"
                    className="btn btn-ghost text-[14px]"
                    disabled={busy !== null}
                    onClick={() => {
                      if (!window.confirm(`Remove ${m.email} from the team? Their own Vixi stays theirs, without the team's plan and skills.`)) return;
                      void run(`remove-${m.memberId}`, () => authClient.organization.removeMember({ organizationId: props.orgId, memberIdOrEmail: m.memberId }), reload);
                    }}
                  >
                    {busy === `remove-${m.memberId}` ? <Spinner label="Removing" /> : "Remove"}
                  </button>
                </div>
              ) : (
                <span className="muted text-[14px]">{roleName(m.role)}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function InviteForm({ orgId, isOwner }: { orgId: string; isOwner: boolean }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "admin" | "owner">("member");
  const [sent, setSent] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSent(null);
    const to = email.trim();
    const ok = await run("invite", () => authClient.organization.inviteMember({ organizationId: orgId, email: to, role, resend: true }));
    if (ok) {
      setSent(to);
      setEmail("");
      setTimeout(reload, 1200);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4" aria-label="Invite someone">
      <h3 className="font-medium">Invite someone</h3>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {sent ? <Notice kind="success">Invitation sent to {sent}. It&apos;s good for 7 days.</Notice> : null}
      <div className="grid gap-4 sm:grid-cols-[1fr_auto_auto] sm:items-end">
        <Field label="Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
        <div className="field">
          <label htmlFor="invite-role">Role</label>
          <select id="invite-role" className="input" value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
            <option value="member">Member</option>
            <option value="admin">Admin</option>
            {isOwner ? <option value="owner">Owner</option> : null}
          </select>
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy !== null}>
          {busy ? <Spinner label="Sending" /> : null} Send invitation
        </button>
      </div>
    </form>
  );
}

export function InvitationList({ invitations }: { invitations: NonNullable<OrgView["invitations"]> }) {
  const { busy, error, run } = useAction();
  if (invitations.length === 0) return null;
  return (
    <div className="grid gap-3">
      <h3 className="font-medium">Waiting to accept</h3>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <ul className="divide-y divide-line border border-line rounded-2xl" aria-label="Pending invitations">
        {invitations.map((i) => (
          <li key={i.id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div>
              <p className="font-medium">{i.email}</p>
              <p className="muted text-[13px]">
                {roleName(i.role)} · expires {date(i.expiresAt)}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-ghost text-[14px]"
              disabled={busy !== null}
              onClick={() => void run(i.id, () => authClient.organization.cancelInvitation({ invitationId: i.id }), reload)}
            >
              {busy === i.id ? <Spinner label="Withdrawing" /> : "Withdraw"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* Guardrails */

export function PolicyForm(props: { initial: Policy; models: { id: string; label: string }[]; toolsets: { id: string; label: string }[] }) {
  const [policy, setPolicy] = useState<Policy>(props.initial);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const toggle = (key: "allowedModels" | "disabledToolsets", id: string, on: boolean) => {
    setSaved(false);
    setPolicy((p) => ({ ...p, [key]: on ? [...p[key], id] : p[key].filter((x) => x !== id) }));
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaved(false);
    await run("policy", async () => {
      const out = await api<{ policy: Policy }>("/api/org/policy", "PUT", policy);
      setPolicy(out.policy);
      setSaved(true);
    });
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-8" aria-label="Guardrails">
      {error ? <Notice kind="error">{error}</Notice> : null}
      {saved ? <Notice kind="success">Saved. Members&apos; agents are being updated; a sleeping one updates when it next wakes.</Notice> : null}
      <fieldset className="grid gap-2">
        <legend className="font-medium mb-2">Models</legend>
        <p className="muted text-[14px] mb-1">Leave all unchecked to allow every model a member&apos;s plan includes.</p>
        {props.models.map((m) => (
          <label key={m.id} className="flex items-center gap-2">
            <input type="checkbox" checked={policy.allowedModels.includes(m.id)} onChange={(e) => toggle("allowedModels", m.id, e.target.checked)} />
            {m.label}
          </label>
        ))}
      </fieldset>
      <fieldset className="grid gap-2">
        <legend className="font-medium mb-2">Approvals</legend>
        {[
          { v: "", label: "Members choose", hint: "Each member decides when Vixi asks before acting." },
          { v: "smart", label: "At least smart", hint: "Vixi asks before risky actions; members can't turn approvals off." },
          { v: "manual", label: "Always ask", hint: "Vixi asks before every risky action, for everyone." },
        ].map((o) => (
          <label key={o.v || "none"} className="flex items-start gap-2">
            <input
              type="radio"
              name="approvalFloor"
              className="mt-1"
              checked={policy.approvalFloor === o.v}
              onChange={() => {
                setSaved(false);
                setPolicy((p) => ({ ...p, approvalFloor: o.v as Policy["approvalFloor"] }));
              }}
            />
            <span>
              {o.label}
              <span className="muted text-[14px] block">{o.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="grid gap-2">
        <legend className="font-medium mb-2">Turn off for everyone</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {props.toolsets.map((t) => (
            <label key={t.id} className="flex items-center gap-2">
              <input type="checkbox" checked={policy.disabledToolsets.includes(t.id)} onChange={(e) => toggle("disabledToolsets", t.id, e.target.checked)} />
              {t.label}
            </label>
          ))}
        </div>
      </fieldset>
      <button type="submit" className="btn btn-primary justify-self-start" disabled={busy !== null}>
        {busy ? <Spinner label="Saving" /> : null} Save guardrails
      </button>
    </form>
  );
}

/* Team skills */

type Skill = OrgView["skills"][number];

function SkillEditor({ skill, onDone }: { skill: Skill | null; onDone: () => void }) {
  const [name, setName] = useState(skill?.name ?? "");
  const [description, setDescription] = useState(skill?.description ?? "");
  const [body, setBody] = useState(skill?.body ?? "");
  const { busy, error, run } = useAction();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const input = { name: name.trim(), description: description.trim(), body };
    await run(
      "save",
      () => (skill ? api(`/api/org/skills/${skill.id}`, "PUT", input) : api("/api/org/skills", "POST", input)),
      reload,
    );
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4 border border-line rounded-2xl p-4" aria-label={skill ? `Edit ${skill.name}` : "New team skill"}>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Field
        label="Name"
        value={name}
        onChange={(e) => setName(e.target.value.toLowerCase())}
        hint="Lowercase words joined by hyphens, like expense-reports."
        pattern="[a-z0-9]+(-[a-z0-9]+)*"
        minLength={2}
        maxLength={64}
        required
      />
      <Field
        label="When to use it"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        hint="One sentence. Vixi reads this to decide when the skill applies."
        minLength={10}
        maxLength={300}
        required
      />
      <div className="field">
        <label htmlFor="skill-body">Instructions</label>
        <textarea id="skill-body" className="input min-h-48 font-mono text-[14px]" value={body} onChange={(e) => setBody(e.target.value)} required />
      </div>
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary" disabled={busy !== null}>
          {busy ? <Spinner label="Saving" /> : null} {skill ? "Save skill" : "Add skill"}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function SkillsPanel({ initial, canEdit }: { initial: Skill[]; canEdit: boolean }) {
  const [editing, setEditing] = useState<Skill | "new" | null>(null);
  const { busy, error, run } = useAction();
  return (
    <div className="grid gap-4">
      {error ? <Notice kind="error">{error}</Notice> : null}
      {initial.length === 0 && editing === null ? (
        <p className="muted text-[15px]">No team skills yet.{canEdit ? " Add one to teach every member's Vixi how your team works." : ""}</p>
      ) : null}
      {initial.length > 0 ? (
        <ul className="divide-y divide-line border border-line rounded-2xl" aria-label="Team skills">
          {initial.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="font-medium">{s.name}</p>
                <p className="muted text-[13px]">{s.description}</p>
              </div>
              {canEdit ? (
                <div className="flex gap-1">
                  <button type="button" className="btn btn-ghost text-[14px]" onClick={() => setEditing(s)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost text-[14px]"
                    disabled={busy !== null}
                    onClick={() => {
                      if (!window.confirm(`Delete the ${s.name} skill for everyone?`)) return;
                      void run(s.id, () => api(`/api/org/skills/${s.id}`, "DELETE"), reload);
                    }}
                  >
                    {busy === s.id ? <Spinner label="Deleting" /> : "Delete"}
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {canEdit && editing !== null ? (
        <SkillEditor key={editing === "new" ? "new" : editing.id} skill={editing === "new" ? null : editing} onDone={() => setEditing(null)} />
      ) : null}
      {canEdit && editing === null ? (
        <button type="button" className="btn btn-secondary justify-self-start" onClick={() => setEditing("new")}>
          Add a team skill
        </button>
      ) : null}
    </div>
  );
}

/* Single sign-on */

type Provider = NonNullable<OrgView["providers"]>[number];

function providerIdFor(domain: string): string {
  return domain
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function DomainCheck({ provider }: { provider: Provider }) {
  const [token, setToken] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const record = `_vixi-sso-${provider.providerId}.${provider.domain}`;
  return (
    <div className="grid gap-3">
      {error ? <Notice kind="error">{error}</Notice> : null}
      {token ? (
        <div className="grid gap-1 text-[14px]">
          <p>Add this TXT record at your DNS provider, then check:</p>
          <p>
            Name: <code className="break-all">{record}</code>
          </p>
          <p>
            Value: <code className="break-all">{token}</code>
          </p>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {!token ? (
          <button
            type="button"
            className="btn btn-secondary text-[14px]"
            disabled={busy !== null}
            onClick={() =>
              void run("token", async () => {
                const out = await authClient.sso.requestDomainVerification({ providerId: provider.providerId });
                if (out.data) setToken(out.data.domainVerificationToken);
                return out;
              })
            }
          >
            {busy === "token" ? <Spinner label="Loading" /> : null} Verify {provider.domain}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary text-[14px]"
            disabled={busy !== null}
            onClick={() => void run("verify", () => authClient.sso.verifyDomain({ providerId: provider.providerId }), reload)}
          >
            {busy === "verify" ? <Spinner label="Checking" /> : null} Check DNS
          </button>
        )}
      </div>
    </div>
  );
}

function RegisterProvider({ orgId }: { orgId: string }) {
  const [kind, setKind] = useState<"oidc" | "saml">("oidc");
  const [domain, setDomain] = useState("");
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [entryPoint, setEntryPoint] = useState("");
  const [cert, setCert] = useState("");
  const { busy, error, run } = useAction();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const d = domain.trim().toLowerCase();
    const providerId = providerIdFor(d);
    const origin = window.location.origin;
    await run(
      "register",
      () =>
        authClient.sso.register({
          providerId,
          organizationId: orgId,
          domain: d,
          issuer: issuer.trim(),
          ...(kind === "oidc"
            ? { oidcConfig: { clientId: clientId.trim(), clientSecret: clientSecret.trim(), pkce: true, scopes: ["openid", "email", "profile"] } }
            : {
                samlConfig: {
                  entryPoint: entryPoint.trim(),
                  cert: cert.trim(),
                  callbackUrl: `${origin}/api/auth/sso/saml2/sp/acs/${providerId}`,
                  audience: `${origin}/api/auth/sso/saml2/sp/metadata?providerId=${providerId}`,
                  idpMetadata: { entityID: issuer.trim(), cert: cert.trim() },
                  spMetadata: { entityID: `${origin}/api/auth/sso/saml2/sp/metadata?providerId=${providerId}` },
                  wantAssertionsSigned: true,
                },
              }),
        }),
      reload,
    );
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4 border border-line rounded-2xl p-4" aria-label="Connect an identity provider">
      <h3 className="font-medium">Connect an identity provider</h3>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <fieldset className="flex gap-4">
        <legend className="sr-only">Protocol</legend>
        {(["oidc", "saml"] as const).map((k) => (
          <label key={k} className="flex items-center gap-2">
            <input type="radio" name="sso-kind" checked={kind === k} onChange={() => setKind(k)} /> {k === "oidc" ? "OpenID Connect" : "SAML 2.0"}
          </label>
        ))}
      </fieldset>
      <Field label="Email domain" placeholder="example.com" value={domain} onChange={(e) => setDomain(e.target.value)} required hint="People with this email domain sign in through it." />
      <Field
        label={kind === "oidc" ? "Issuer URL" : "IdP entity ID"}
        type={kind === "oidc" ? "url" : "text"}
        value={issuer}
        onChange={(e) => setIssuer(e.target.value)}
        required
      />
      {kind === "oidc" ? (
        <>
          <Field label="Client ID" value={clientId} onChange={(e) => setClientId(e.target.value)} required autoComplete="off" />
          <Field label="Client secret" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} required autoComplete="off" />
        </>
      ) : (
        <>
          <Field label="IdP sign-in URL" type="url" value={entryPoint} onChange={(e) => setEntryPoint(e.target.value)} required />
          <div className="field">
            <label htmlFor="saml-cert">IdP signing certificate (PEM)</label>
            <textarea id="saml-cert" className="input min-h-32 font-mono text-[13px]" value={cert} onChange={(e) => setCert(e.target.value)} required />
          </div>
        </>
      )}
      <button type="submit" className="btn btn-primary justify-self-start" disabled={busy !== null}>
        {busy ? <Spinner label="Connecting" /> : null} Connect
      </button>
    </form>
  );
}

export function SsoPanel({ orgId, providers, origin }: { orgId: string; providers: Provider[]; origin: string }) {
  const { busy, error, run } = useAction();
  return (
    <div className="grid gap-6">
      {error ? <Notice kind="error">{error}</Notice> : null}
      {providers.length > 0 ? (
        <ul className="grid gap-4" aria-label="Identity providers">
          {providers.map((p) => (
            <li key={p.providerId} className="border border-line rounded-2xl p-4 grid gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium">
                    {p.domain} <span className="muted text-[13px]">· {p.type === "saml" ? "SAML" : "OIDC"}</span>
                  </p>
                  <p className="muted text-[13px] break-all">{p.issuer}</p>
                </div>
                <span className={p.domainVerified ? "text-[14px]" : "muted text-[14px]"}>{p.domainVerified ? "Active" : "Domain not verified yet"}</span>
              </div>
              <p className="muted text-[13px] break-all">
                {p.type === "saml" ? "ACS URL: " : "Redirect URI: "}
                <code>
                  {origin}
                  {p.type === "saml" ? `/api/auth/sso/saml2/sp/acs/${p.providerId}` : `/api/auth/sso/callback/${p.providerId}`}
                </code>
              </p>
              {!p.domainVerified ? <DomainCheck provider={p} /> : null}
              <button
                type="button"
                className="btn btn-ghost text-[14px] justify-self-start"
                disabled={busy !== null}
                onClick={() => {
                  if (!window.confirm(`Disconnect single sign-on for ${p.domain}? People can still sign in with email.`)) return;
                  void run(p.providerId, () => authClient.sso.deleteProvider({ providerId: p.providerId }), reload);
                }}
              >
                {busy === p.providerId ? <Spinner label="Disconnecting" /> : "Disconnect"}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted text-[15px]">
          Not set up. After you connect a provider, prove you own the email domain with a DNS record; then anyone signing in with that domain joins
          this team.
        </p>
      )}
      <RegisterProvider orgId={orgId} />
    </div>
  );
}

/* Billing */

export function BillingPanel({ billing, members, canBuy }: { billing: NonNullable<OrgView["billing"]>; members: number; canBuy: boolean }) {
  const [interval, setInterval] = useState<"month" | "year">("month");
  const { busy, error, run } = useAction();
  const go = (key: string, path: string, body?: unknown) =>
    void run(key, async () => window.location.assign((await api<{ url: string }>(path, "POST", body)).url));
  if (!billing.enabled) return <Notice>The Team plan isn&apos;t available on this server yet.</Notice>;
  return (
    <div className="grid gap-4">
      {error ? <Notice kind="error">{error}</Notice> : null}
      {billing.status ? (
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-medium">
              Team plan · {billing.seats ?? members} {(billing.seats ?? members) === 1 ? "seat" : "seats"}
              {billing.status === "past_due" ? <span className="text-danger"> · payment overdue</span> : null}
            </p>
            {billing.renews ? (
              <p className="muted text-[14px]">
                {billing.cancelAtPeriodEnd ? "Ends" : "Renews"} {date(billing.renews)}
              </p>
            ) : null}
          </div>
          <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={() => go("portal", "/api/org/billing/portal")}>
            {busy === "portal" ? <Spinner label="Opening" /> : null} Manage billing
          </button>
        </div>
      ) : canBuy ? (
        <div className="flex flex-wrap items-center gap-4">
          <fieldset className="flex gap-4">
            <legend className="sr-only">Billing period</legend>
            {(["month", "year"] as const).map((i) => (
              <label key={i} className="flex items-center gap-2">
                <input type="radio" name="team-interval" checked={interval === i} onChange={() => setInterval(i)} /> {i === "month" ? "Monthly" : "Yearly"}
              </label>
            ))}
          </fieldset>
          <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => go("checkout", "/api/org/billing/checkout", { interval })}>
            {busy === "checkout" ? <Spinner label="Opening" /> : null} Get Team for {members} {members === 1 ? "member" : "members"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* Activity */

interface AuditEvent {
  id: string;
  action: string;
  createdAt: string;
  actor: { id: string; email: string; name: string } | null;
  data: Record<string, unknown> | null;
}

const ACTIONS: Record<string, string> = {
  "auth.sign_in": "signed in",
  "org.created": "created the team",
  "org.updated": "changed the team's details",
  "org.deleted": "deleted the team",
  "member.invited": "invited",
  "member.invitation_cancelled": "withdrew the invitation for",
  "member.invitation_rejected": "declined an invitation",
  "member.joined": "joined",
  "member.removed": "removed",
  "member.left": "left the team",
  "member.role_changed": "changed the role of",
  "sso.provider_registered": "connected single sign-on for",
  "sso.provider_updated": "changed single sign-on for",
  "sso.provider_deleted": "disconnected single sign-on for",
  "sso.domain_verified": "verified the domain",
  "scim.connected": "connected directory sync (SCIM)",
  "scim.token_rotated": "created a new directory sync token",
  "scim.token_revoked": "revoked a directory sync token",
  "scim.disconnected": "disconnected directory sync",
  "policy.updated": "changed the guardrails",
  "team_skill.created": "added the team skill",
  "team_skill.updated": "edited the team skill",
  "team_skill.deleted": "deleted the team skill",
  "billing.team_checkout": "started a Team plan checkout",
  "billing.team_subscription": "Team plan is now",
  "billing.seats": "Team plan seats changed to",
  "agent.policy_applied": "agent took on the current guardrails",
};

type Pick = (k: string) => string;

const prefixed = (word: string, value: string) => (value ? `${word} ${value}` : "");
const field = (k: string) => (pick: Pick) => pick(k);

/** What follows each action's verb in the log line, from the event's data. */
const DETAILS: Record<string, (pick: Pick) => string> = {
  "auth.sign_in": (pick) => prefixed("with", pick("method")),
  "member.invited": field("email"),
  "member.invitation_cancelled": field("email"),
  "member.removed": (pick) => [pick("memberEmail"), prefixed("via", pick("via"))].filter(Boolean).join(" "),
  "member.role_changed": (pick) => [pick("memberEmail"), prefixed("to", pick("role"))].filter(Boolean).join(" "),
  "member.joined": (pick) => prefixed("via", pick("via")),
  "sso.provider_registered": (pick) => pick("domain") || pick("provider"),
  "sso.provider_updated": (pick) => pick("domain") || pick("provider"),
  "sso.provider_deleted": (pick) => pick("domain") || pick("provider"),
  "sso.domain_verified": (pick) => pick("domain") || pick("provider"),
  "team_skill.created": field("skill"),
  "team_skill.updated": field("skill"),
  "team_skill.deleted": field("skill"),
  "billing.team_subscription": field("status"),
  "billing.seats": field("seats"),
  "agent.policy_applied": field("memberEmail"),
};

function detail(e: AuditEvent): string {
  const d = e.data ?? {};
  const pick = (k: string) => (typeof d[k] === "string" || typeof d[k] === "number" ? String(d[k]) : "");
  const describe = Object.hasOwn(DETAILS, e.action) ? DETAILS[e.action] : undefined;
  return describe ? describe(pick) : "";
}

export function AuditLog() {
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [more, setMore] = useState(false);
  const { busy, error, run } = useAction();
  const load = useCallback(
    (before?: string) =>
      run("load", async () => {
        const q = new URLSearchParams({ limit: "50", ...(before ? { before } : {}) });
        const out = await api<{ events: AuditEvent[] }>(`/api/org/audit?${q}`, "GET");
        setEvents((xs) => (before && xs ? [...xs, ...out.events] : out.events));
        setMore(out.events.length === 50);
      }),
    [run],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (error && !events) return <Notice kind="error">{error}</Notice>;
  if (!events) return <Spinner label="Loading activity" />;
  if (events.length === 0) return <p className="muted text-[15px]">Nothing yet.</p>;
  return (
    <div className="grid gap-3">
      <ul className="divide-y divide-line border border-line rounded-2xl text-[14px]" aria-label="Activity log">
        {events.map((e) => (
          <li key={e.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-4 py-2" data-action={e.action}>
            <span>
              <span className="font-medium">{e.action === "agent.policy_applied" ? "A member's" : (e.actor?.name || e.actor?.email || "Vixi")}</span>{" "}
              {ACTIONS[e.action] ?? e.action} {detail(e)}
            </span>
            <time className="muted" dateTime={e.createdAt}>
              {when(e.createdAt)}
            </time>
          </li>
        ))}
      </ul>
      {more ? (
        <button
          type="button"
          className="btn btn-ghost justify-self-start text-[14px]"
          disabled={busy !== null}
          onClick={() => void load(events[events.length - 1]?.createdAt)}
        >
          {busy ? <Spinner label="Loading" /> : null} Older
        </button>
      ) : null}
    </div>
  );
}

/* Leave or delete */

export function LeaveOrDelete({ orgId, orgName, isOwner, sole }: { orgId: string; orgName: string; isOwner: boolean; sole: boolean }) {
  const { busy, error, run } = useAction();
  return (
    <div className="grid gap-4">
      {error ? <Notice kind="error">{error}</Notice> : null}
      <p className="muted text-[15px]">
        {isOwner && sole
          ? "You're the only one here. Deleting the team removes its skills, guardrails and sign-on settings; your own Vixi stays."
          : "Your own Vixi stays yours, without the team's plan, skills and guardrails."}
      </p>
      <div className="flex flex-wrap gap-2">
        {!sole ? (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy !== null}
            onClick={() => {
              if (!window.confirm(`Leave ${orgName}?`)) return;
              void run("leave", () => authClient.organization.leave({ organizationId: orgId }), toAccount);
            }}
          >
            {busy === "leave" ? <Spinner label="Leaving" /> : null} Leave team
          </button>
        ) : null}
        {isOwner ? (
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy !== null}
            onClick={() => {
              if (!window.confirm(`Delete ${orgName} for everyone? This can't be undone.`)) return;
              void run("delete", () => authClient.organization.delete({ organizationId: orgId }), toAccount);
            }}
          >
            {busy === "delete" ? <Spinner label="Deleting" /> : null} Delete team
          </button>
        ) : null}
      </div>
    </div>
  );
}
