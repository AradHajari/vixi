"use client";
// Admin › Members: seats, people + AI teammates, roles, offboarding, invites.
import Link from "../../../platform/router";
import { useMemo, useState } from "react";
import { HermesApiError, type OrgGroup, type OrgInvite, type OrgMember, type Role } from "@hermes/client";
import { COMPANY_ROLES, ROLE_PERMISSIONS, SEAT_FREE_ROLES, type SeatShortage } from "@hermes/protocol";
import { salesMailto } from "../../../lib/sales";
import { errorMessage } from "../../../lib/hermes";
import { Modal } from "../../ui";
import { Glyph } from "../glyphs";
import { Avatar, Btn, CopyBtn, EmptyState, ErrorState, InviteResultList, LoadingRows, Meter, money, Pill, ROLE_LABEL, Section, until, useAction, useLoad } from "../kit";
import { useSeatTopUp, type SeatQuote } from "../seat-payment";
import { invitePreflight, peopleFromShortage } from "../work-data";
import { useT } from "../../i18n/provider";
import { useWork } from "../org";

interface Data { members: OrgMember[]; invites: OrgInvite[]; groups: OrgGroup[] }

export function MembersSection() {
  const t = useT("app.work.admin.members");
  const c = useT("app.common");
  const { client, cur, can, toast, myId, reload: reloadOrg } = useWork();
  const manage = can("members.manage");
  const state = useLoad<Data>(async () => {
    const [members, groups, invites] = await Promise.all([client.work.members(), client.work.groups(), manage ? client.work.invites() : Promise.resolve([])]);
    return { members, groups, invites };
  }, [client, manage]);
  const [q, setQ] = useState("");
  const [inviting, setInviting] = useState(false);
  const [offboard, setOffboard] = useState<OrgMember | null>(null);
  const { busy, run } = useAction();
  const myRole = cur.membership.role;
  const grantable = (COMPANY_ROLES as readonly Role[]).filter((r) => ROLE_PERMISSIONS[r].every((p) => ROLE_PERMISSIONS[myRole].includes(p)));

  const d = state.data;
  const list = useMemo(() => {
    if (!d) return [];
    const s = q.trim().toLowerCase();
    return d.members.filter((m) => !s || m.name.toLowerCase().includes(s) || m.email.toLowerCase().includes(s))
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "agent" ? 1 : -1));
  }, [d, q]);
  // Addresses the server skips on invite (members, AI teammates, pending invites): not counted against free seats.
  const taken = useMemo(() => new Set([
    ...(d?.members ?? []).filter((m) => m.kind === "agent" || m.status === "active").map((m) => m.email.toLowerCase()),
    ...(d?.invites ?? []).filter((i) => !i.expired).map((i) => i.email.toLowerCase()),
  ]), [d]);
  const groupName = (id: string) => d?.groups.find((g) => g.id === id)?.name;
  const after = async () => { await state.reload(); await reloadOrg(); };

  async function changeRole(m: OrgMember, role: Role) {
    await run(`role-${m.userId}`, async () => {
      await client.work.updateMember(m.userId, { role });
      toast(t("roleChanged", { name: m.name, role: ROLE_LABEL[role]?.toLowerCase() ?? role }), "success");
      await after();
    }, (msg) => toast(msg, "error"));
  }

  const inviteSub = (i: OrgInvite) => {
    const role = ROLE_LABEL[i.role] ?? i.role;
    if (i.expired) return i.invitedByName ? t("pending.expiredBy", { role, name: i.invitedByName }) : role;
    return i.invitedByName ? t("pending.expiresBy", { role, name: i.invitedByName, when: until(i.expiresAt) }) : t("pending.expires", { role, when: until(i.expiresAt) });
  };
  async function resend(i: OrgInvite) {
    await run(`resend-${i.id}`, async () => {
      const r = await client.work.resendInvite(i.id);
      if (r.emailed) toast(t("pending.resent", { email: i.email }), "success");
      else {
        // Not emailed (no provider, or the send failed): put the link on the clipboard and say exactly what happened.
        let copied = false;
        if (r.url) { try { await navigator.clipboard.writeText(r.url); copied = true; } catch { /* clipboard blocked: the row has Copy link */ } }
        const fresh = !!r.url && r.url !== i.url;
        toast(!copied ? t("pending.renewedCopy", { email: i.email }) : fresh ? t("pending.newLinkCopied", { email: i.email }) : t("pending.linkCopiedSend", { email: i.email }), "success");
      }
      await after();
    }, (m) => toast(m, "error"));
  }

  return (
    <>
      <div className="card p-4" data-testid="seats">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="wk-stat-v">{t("seatsUsed", { used: cur.seats.used, total: cur.seats.total })}</p>
            <p className="text-fs-13 text-muted mt-1">{t("seatsFree", { available: cur.seats.available })}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {can("billing.manage") && <Link href="/app/work/admin/billing" className="btn btn-secondary btn-sm">{t("addSeats")}</Link>}
            {manage && <Btn kind="primary" icon="plus" onClick={() => setInviting(true)}>{t("invite.title")}</Btn>}
          </div>
        </div>
        <div className="mt-4"><Meter value={cur.seats.used} max={cur.seats.total} label={t("seatsMeter")} /></div>
      </div>

      <Section title={t("people.title")} sub={d ? t("people.sub", { people: d.members.filter((m) => m.kind === "person").length, agents: d.members.filter((m) => m.kind === "agent").length }) : undefined}
        action={<label className="block w-[min(240px,44vw)]"><span className="sr-only">{t("people.searchLabel")}</span><input className="input" type="search" placeholder={c("search")} value={q} onChange={(e) => setQ(e.target.value)} /></label>}>
        {state.error && !d ? <ErrorState error={state.error} onRetry={state.reload} /> : !d ? <LoadingRows n={6} /> : list.length === 0 ? (
          <EmptyState icon="users" title={t("people.empty.title")}>{t("people.empty.body")}</EmptyState>
        ) : (
          <ul className="group">
            {list.map((m) => (
              <li key={m.userId} className="group-row flex-wrap sm:flex-nowrap" data-testid="member-row">
                <Avatar name={m.name} agent={m.kind === "agent"} tone="violet" />
                <div className="min-w-0 flex-1 basis-[180px]">
                  <p className="group-title flex flex-wrap items-center gap-2">
                    <span className="truncate">{m.name}</span>
                    {m.userId === myId && <Pill>{t("people.you")}</Pill>}
                    {m.kind === "agent" && <Pill tone="accent" icon="bot">{t("people.aiTeammate")}</Pill>}
                    {m.status === "suspended" && <Pill tone="bad">{t("people.suspended")}</Pill>}
                  </p>
                  <p className="group-detail truncate">{m.email}{m.groupIds.length ? ` · ${m.groupIds.map(groupName).filter(Boolean).join(", ")}` : ""}</p>
                </div>
                <div className="flex items-center gap-2">
                  {m.kind === "person" && manage && m.userId !== myId && m.status !== "suspended" && grantable.includes(m.role) ? (
                    <label>
                      <span className="sr-only">{t("people.roleFor", { name: m.name })}</span>
                      <select className="select !min-h-9 !py-1.5 text-fs-13" value={m.role} disabled={busy === `role-${m.userId}`} onChange={(e) => void changeRole(m, e.target.value as Role)}>
                        {grantable.filter((r) => r !== "owner" || myRole === "owner").map((r) => <option key={r} value={r}>{SEAT_FREE_ROLES.includes(r) ? t("people.roleFree", { role: ROLE_LABEL[r] ?? r }) : ROLE_LABEL[r]}</option>)}
                      </select>
                    </label>
                  ) : <Pill>{m.kind === "agent" ? t("people.teammate") : ROLE_LABEL[m.role] ?? m.role}</Pill>}
                  {manage && m.kind === "person" && m.userId !== myId && m.status !== "suspended" && (
                    <Btn kind="ghost" size="sm" aria-label={t("people.removeLabel", { name: m.name })} onClick={() => setOffboard(m)}>{c("remove")}</Btn>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {manage && (
        <Section title={t("pending.title")} sub={t("pending.sub")}>
          {!d ? <LoadingRows n={2} /> : d.invites.length === 0 ? <EmptyState icon="mail" title={t("pending.empty")} /> : (
            <ul className="group">
              {d.invites.map((i) => (
                <li key={i.id} className="group-row flex-wrap sm:flex-nowrap" data-testid="invite-row">
                  <span className="tile"><Glyph name="mail" /></span>
                  <div className="min-w-0 flex-1 basis-[200px]">
                    <p className="group-title flex flex-wrap items-center gap-2">
                      <span className="truncate">{i.email}</span>
                      {i.expired && <Pill tone="warn">{t("pending.expired")}</Pill>}
                    </p>
                    <p className="group-detail">{inviteSub(i)}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    {!i.expired && (
                      <CopyBtn value={i.url} label={t("pending.copyLink", { email: i.email })} title={i.url ? undefined : t("pending.noLink")}
                        onCopied={() => toast(t("pending.linkCopied"), "success")} />
                    )}
                    <Btn kind="ghost" size="sm" busy={busy === `resend-${i.id}`} disabled={!!busy && busy !== `resend-${i.id}`} onClick={() => void resend(i)}>{t("pending.resend")}</Btn>
                    <Btn kind="ghost" size="sm" busy={busy === `inv-${i.id}`} onClick={() => run(`inv-${i.id}`, async () => { await client.work.revokeInvite(i.id); toast(t("pending.revoked"), "success"); await after(); }, (m) => toast(m, "error"))}>{t("pending.revoke")}</Btn>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      <InviteDialog open={inviting} onClose={() => setInviting(false)} groups={d?.groups ?? []} roles={grantable.filter((r) => r !== "owner")} taken={taken} onDone={after} />

      <Modal open={!!offboard} onClose={() => setOffboard(null)} title={t("offboard.title", { name: offboard?.name ?? "" })} size="sm"
        description={t("offboard.description")}
        footer={<>
          <Btn kind="ghost" onClick={() => setOffboard(null)}>{c("cancel")}</Btn>
          <Btn kind="danger" busy={busy === "offboard"} onClick={() => offboard && run("offboard", async () => {
            const r = await client.work.removeMember(offboard.userId);
            toast(r.delegationsRevoked ? t("offboard.doneDelegations", { name: offboard.name, count: r.delegationsRevoked }) : t("offboard.done", { name: offboard.name }), "success");
            setOffboard(null);
            await after();
          }, (m) => toast(m, "error"))}>{c("remove")}</Btn>
        </>}>
        <ul className="space-y-2 text-sm text-muted">
          <li className="flex gap-2"><Glyph name="check" className="mt-0.5 size-4 shrink-0" />{t("offboard.suspended")}</li>
          <li className="flex gap-2"><Glyph name="check" className="mt-0.5 size-4 shrink-0" />{t("offboard.groups")}</li>
          <li className="flex gap-2"><Glyph name="check" className="mt-0.5 size-4 shrink-0" />{t("offboard.delegations")}</li>
          <li className="flex gap-2"><Glyph name="check" className="mt-0.5 size-4 shrink-0" />{t("offboard.audit")}</li>
        </ul>
      </Modal>
    </>
  );
}

type InvitedRow = { email: string; url: string; emailed: boolean };
/** 402 "no free seats" from the server (SeatShortage) plus what adding them would cost (owners with billing.manage). */
type Shortage = { used: number; total: number; people: number; quote: SeatQuote | null };

function InviteDialog({ open, onClose, groups, roles, taken, onDone }: { open: boolean; onClose: () => void; groups: OrgGroup[]; roles: Role[]; taken: ReadonlySet<string>; onDone: () => Promise<void> }) {
  const t = useT("app.work.admin.members");
  const c = useT("app.common");
  const { client, cur, can, toast } = useWork();
  const topUp = useSeatTopUp();
  const billing = can("billing.manage");
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [short, setShort] = useState<Shortage | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [result, setResult] = useState<InvitedRow[] | null>(null);
  const [busy, setBusy] = useState<"send" | "seats" | "viewer" | null>(null);
  const list = [...new Set(emails.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
  const paid = !SEAT_FREE_ROLES.includes(role);
  // Pre-flight from the org's seat count (the server stays the judge): over the free seats, the primary button adds
  // them first, so owners see one payment sheet instead of an error. Addresses the server will skip don't count.
  const { fresh, over: overAll } = invitePreflight(list, taken, cur.seats.available);
  const over = paid ? overAll : 0;
  const reset = () => { setEmails(""); setRole("member"); setGroupIds([]); setError(null); setShort(null); setSkipped([]); setResult(null); };
  const close = () => { reset(); onClose(); };

  function check(): boolean {
    setError(null); setSkipped([]);
    if (!list.length) { setError(t("invite.noEmail")); return false; }
    const badEmail = list.find((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
    if (badEmail) { setError(t("invite.badEmail", { email: badEmail })); return false; }
    return true;
  }

  async function send(asRole: Role) {
    if (!check()) return;
    setBusy(asRole === role ? "send" : "viewer"); setShort(null);
    try {
      const r = await client.work.invite({ emails: list, role: asRole, groupIds });
      await onDone();
      if (r.skipped.length) setSkipped(r.skipped.map((s) => t("invite.skippedItem", { email: s.email, reason: t(`invite.why.${s.reason}`) })));
      if (r.invited.length) {
        toast(t("invite.invited", { count: r.invited.length }), "success");
        setResult(r.invited.map((i) => ({ email: i.email, url: i.url, emailed: i.emailed })));
        setEmails("");
      } else if (!r.skipped.length) close();
    } catch (e) {
      const d = e instanceof HermesApiError && e.status === 402 ? (e.details as Partial<SeatShortage> | undefined) : undefined;
      if (d?.reason === "seats") {
        const used = d.used ?? cur.seats.used, total = d.total ?? cur.seats.total;
        const people = typeof d.needed === "number" ? peopleFromShortage({ used, total, needed: d.needed }) : fresh.length;
        setShort({ used, total, people, quote: billing ? await topUp.quote(people).catch(() => null) : null });
      } else setError(errorMessage(e));
    } finally { setBusy(null); }
  }

  /** Adds the seats these invites need (one payment sheet when the card must be charged), then sends them. */
  async function addSeatsAndSend() {
    if (!check()) return;
    setBusy("seats"); setError(null);
    try {
      // The server's shortfall when we have it; otherwise the pre-flight's count of people who will really be invited.
      const q = short?.quote ?? await topUp.quote(fresh.length);
      if (q.kind === "contact") { setShort({ used: cur.seats.used, total: cur.seats.total, people: fresh.length, quote: q }); return; }
      if (q.delta > 0 && !(await topUp.buy(q))) return; // sheet closed: keep everything as typed
      await onDone();
    } catch (e) { setError(errorMessage(e)); return; } finally { setBusy(null); }
    await send(role);
  }

  const quote = short?.quote;
  const price = quote?.kind === "buy" ? t("invite.price", { price: money(quote.priceCents), interval: quote.interval }) : null;
  return (
    <>
      <Modal open={open} onClose={close} title={result ? t("invite.resultTitle") : t("invite.title")} description={result ? undefined : t("invite.description")}
        footer={result ? <Btn kind="primary" onClick={close}>{t("invite.done")}</Btn> : <>
          <Btn kind="ghost" onClick={close}>{c("cancel")}</Btn>
          {over > 0 && billing
            ? <Btn kind="primary" busy={busy === "seats"} disabled={!!busy} onClick={() => void addSeatsAndSend()}>{t("invite.addSeatsAndInvite", { count: over })}</Btn>
            : <Btn kind="primary" busy={busy === "send"} disabled={!!busy} onClick={() => void send(role)}>{t("invite.send")}</Btn>}
        </>}>
        {result ? (
          <div className="space-y-3" data-testid="invite-result-list">
            <InviteResultList rows={result} />
            {skipped.length > 0 && <p className="banner" role="status">{t("invite.skipped", { list: skipped.join(", ") })}</p>}
          </div>
        ) : (
          <div className="space-y-4" data-testid="invite-dialog">
            <div>
              <label htmlFor="inv-emails" className="label">{t("invite.emails")}</label>
              <textarea id="inv-emails" className="textarea" rows={3} value={emails} onChange={(e) => { setEmails(e.target.value); setShort(null); }} placeholder="ines@acme-robotics.com, tariq@acme-robotics.com" />
              <p className="field-help">{t("invite.emailsHelp")}</p>
            </div>
            <div>
              <label htmlFor="inv-role" className="label">{t("invite.role")}</label>
              <select id="inv-role" className="select" value={role} onChange={(e) => { setRole(e.target.value as Role); setShort(null); }}>
                {roles.map((r) => <option key={r} value={r}>{r === "viewer" ? t("invite.viewerOption", { role: ROLE_LABEL[r] ?? r }) : ROLE_LABEL[r]}</option>)}
              </select>
              {paid && fresh.length > 0 && (
                <p className="field-help" data-testid="seat-preflight">{over > 0 ? t("invite.seatsOver", { count: over, free: cur.seats.available }) : t("invite.seatsFree", { count: fresh.length, free: cur.seats.available })}</p>
              )}
            </div>
            {groups.length > 0 && (
              <fieldset>
                <legend className="label">{t("invite.groups")}</legend>
                <div className="flex flex-wrap gap-2">
                  {groups.map((g) => (
                    <label key={g.id} className="badge !h-8 cursor-pointer gap-2 !px-3">
                      <input type="checkbox" checked={groupIds.includes(g.id)} onChange={(e) => setGroupIds((s) => e.target.checked ? [...s, g.id] : s.filter((x) => x !== g.id))} />
                      {g.name}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {error && <p role="alert" className="error-box" data-testid="invite-error">{error}</p>}
            {short && (
              <div role="alert" className="card p-4 space-y-3" data-testid="invite-seats">
                <p className="text-sm">
                  {!billing ? t("invite.noSeatsAdmin")
                    : quote?.kind === "contact" ? t("invite.noSeatsContact", { used: short.used, total: short.total })
                    : quote ? t("invite.noSeatsOwner", { org: cur.org.name, used: short.used, total: short.total, count: quote.delta, price: price ?? "" })
                    : t("invite.noSeatsAdmin")}
                </p>
                <div className="flex flex-wrap justify-end gap-2">
                  {roles.includes("viewer") && <Btn size="sm" kind="ghost" busy={busy === "viewer"} disabled={!!busy} onClick={() => { setRole("viewer"); void send("viewer"); }}>{t("invite.asViewer")}</Btn>}
                  {billing && quote?.kind === "contact" && <a className="btn btn-secondary btn-sm" href={salesMailto(t("invite.salesSubject", { org: cur.org.name }))}>{t("invite.contactSales")}</a>}
                  {billing && quote?.kind === "buy" && <Btn size="sm" kind="primary" busy={busy === "seats"} disabled={!!busy} onClick={() => void addSeatsAndSend()}>{quote.delta > 0 ? t("invite.addSeatsAndInvite", { count: quote.delta }) : t("invite.send")}</Btn>}
                </div>
              </div>
            )}
            {skipped.length > 0 && <p className="banner" role="status">{t("invite.skipped", { list: skipped.join(", ") })}</p>}
          </div>
        )}
      </Modal>
      {topUp.sheet}
    </>
  );
}
