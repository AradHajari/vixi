"use client";
// "You're invited" cards: invites addressed to the signed-in person's verified email (GET /v1/invites/mine), joined in
// one tap with no email link. Shown on /app/work when there's no org yet and on /app/work/join without a token; the app
// shell's Work entry shows a dot while any are waiting.
import { useRouter } from "../../platform/router";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { HermesClient, MyInvite } from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { useApp } from "../app/app-root";
import { Glyph } from "./glyphs";
import { Btn, ROLE_LABEL, until } from "./kit";
import { setOrg } from "./org";
import { useNeedsEmailVerify, VerifyEmailCard } from "./verify-email";
import { useT } from "../i18n/provider";

// ---- store: one fetch per signed-in user, shared by every card list and the shell's dot.
let state: { uid: string | null; invites: MyInvite[] | null } = { uid: null, invites: null };
let inflight: Promise<void> | null = null;
/** "Not now" hides an invite for this session only (the invite itself stays). */
const dismissed = new Set<string>();
const subs = new Set<() => void>();
const emit = () => { state = { ...state }; for (const f of subs) f(); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export function loadMyInvites(client: HermesClient, uid: string, force = false): Promise<void> {
  if (!force && state.uid === uid && (state.invites || inflight)) return inflight ?? Promise.resolve();
  if (state.uid !== uid) { state = { uid, invites: null }; dismissed.clear(); }
  inflight = client.work.myInvites().then(
    (invites) => { if (state.uid === uid) state = { uid, invites }; },
    () => { if (state.uid === uid) state = { uid, invites: [] }; },
  ).finally(() => { inflight = null; emit(); });
  return inflight;
}

/** Invites waiting for the signed-in person (minus "Not now"); null while loading. Pass `enabled=false` to skip the fetch. */
export function useMyInvites(enabled = true): MyInvite[] | null {
  const { client, user } = useApp();
  const snap = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => { if (enabled) void loadMyInvites(client, user.id); }, [client, user.id, enabled]);
  if (!enabled || snap.uid !== user.id || !snap.invites) return null;
  return snap.invites.filter((i) => !dismissed.has(i.id));
}

/** Where to land after joining (same as the email link's join page). */
export const afterJoinPath = (kind: string, viewer: boolean) => (kind === "school" ? "/app" : viewer ? "/app/work/ask" : "/app/work");

export function PendingInvites({ variant = "page" }: { variant?: "page" | "join" }) {
  const t = useT("app.work.pendingInvites");
  const { client, user } = useApp();
  const router = useRouter();
  const needsVerify = useNeedsEmailVerify();
  const invites = useMyInvites(!needsVerify);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; msg: string } | null>(null);
  // Invites are only listed for a confirmed address: confirm it here, then the list loads.
  if (needsVerify) return <div className={variant === "join" ? "" : "mb-8"}><VerifyEmailCard onVerified={() => loadMyInvites(client, user.id, true)} /></div>;
  if (!invites) return variant === "join" ? <div className="skel mx-auto mt-6 h-[76px] w-full rounded-2xl" aria-hidden /> : null;
  if (!invites.length) return variant === "join" ? <p className="page-lead mx-auto" data-testid="no-invites">{t("none", { email: user.email })}</p> : null;

  async function join(i: MyInvite) {
    setBusy(i.id); setError(null);
    try {
      const cur = await client.work.acceptMyInvite(i.id);
      setOrg(cur);
      void loadMyInvites(client, user.id, true);
      router.push(afterJoinPath(cur.org.kind, !cur.permissions.includes("chat.personal")));
    } catch (e) { setError({ id: i.id, msg: errorMessage(e) }); } finally { setBusy(null); }
  }

  return (
    <section aria-label={t("title")} className={variant === "join" ? "mt-6 text-start" : "mb-8"} data-testid="pending-invites">
      {variant === "page" && <p className="label">{t("title")}</p>}
      <ul className="group">
        {invites.map((i) => (
          <li key={i.id} className="group-row flex-wrap sm:flex-nowrap" data-testid="my-invite">
            <span className="tile"><Glyph name="briefcase" /></span>
            <div className="min-w-0 flex-1 basis-[200px]">
              <p className="group-title">{i.inviterName ? t("body", { inviter: i.inviterName, org: i.orgName }) : t("bodyNoInviter", { org: i.orgName })}</p>
              <p className="group-detail">{t("asRole", { role: (ROLE_LABEL[i.role] ?? i.role).toLowerCase(), when: until(i.expiresAt) })}</p>
              {error?.id === i.id && <p className="field-help text-danger-text mt-1" role="alert">{error.msg}</p>}
            </div>
            <div className="flex items-center gap-2">
              <Btn kind="ghost" size="sm" disabled={!!busy} onClick={() => { dismissed.add(i.id); emit(); }}>{t("notNow")}</Btn>
              <Btn kind="primary" size="sm" busy={busy === i.id} disabled={!!busy && busy !== i.id} onClick={() => void join(i)}>{t("join")}</Btn>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
