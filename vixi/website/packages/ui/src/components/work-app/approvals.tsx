"use client";
// Approvals inbox: risky actions from teammates, workflows and Vixi wait here (also pushed to phone, Slack, email).
// Risk chips (reversibility, money, reach, sensitivity), a taint banner when the run read outside content, and
// money approvals confirmed with the existing passkey flow (payments: setUpPasskey + step-up assertion).
import { useEffect, useState } from "react";
import { startAuthentication, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { HermesApiError, type AccessRequest, type ApprovalDto as Approval } from "@hermes/client";
import { approvalView } from "@hermes/protocol";
import { approvalTitle, moneyOf, runLabel, toneOf } from "./work-data";
import { errorMessage } from "../../lib/hermes";
import { passkeyErrorText } from "../../lib/payments";
import { usePayments } from "../app/payments";
import { cx } from "../ui";
import { Glyph } from "./glyphs";
import { Avatar, Btn, EmptyState, Head, LoadingRows, Loader, Page, Pill, RiskChips, Seg, ago, money, until, useLoad } from "./kit";
import { isOrgApprovalFrame, useWork } from "./org";
import { useApp } from "../app/app-root";
import { useT } from "../i18n/provider";

export function ApprovalsPage() {
  const t = useT("app.work.approvals");
  const { client, refreshApprovals } = useWork();
  const { onEvent, onReconnect } = useApp();
  const [tab, setTab] = useState<"pending" | "decided">("pending");
  const list = useLoad(() => client.work.approvals(), [client]);
  // Decided or expired on another device (or by the other side): the list is read again quietly, no skeleton.
  const { setData } = list;
  useEffect(() => {
    const quiet = () => { client.work.approvals().then((d) => setData(d), () => undefined); };
    const offEv = onEvent("approval", (b) => { if (isOrgApprovalFrame(b)) quiet(); });
    const offRe = onReconnect(quiet);
    return () => { offEv(); offRe(); };
  }, [client, setData, onEvent, onReconnect]);
  const pending = (list.data ?? []).filter((a) => a.status === "pending");
  const decided = (list.data ?? []).filter((a) => a.status !== "pending");
  useEffect(() => {
    const h = typeof location !== "undefined" ? location.hash.slice(1) : "";
    if (h && list.data) document.getElementById(h)?.scrollIntoView({ block: "center" });
  }, [list.data]);
  const onDecided = (a: Approval) => { list.setData((d) => (d ?? []).map((x) => (x.id === a.id ? a : x))); refreshApprovals(); };
  return (
    <Page narrow>
      <Head title={t("title")} lede={t("lede")} />
      <AccessRequests />
      <Seg label={t("show")} value={tab} onChange={setTab} className="mb-5" options={[{ value: "pending", label: t("tabWaiting"), count: pending.length }, { value: "decided", label: t("tabDecided"), count: decided.length }]} />
      <Loader state={list} skeleton={<LoadingRows n={3} />}>
        {() => {
          const show = tab === "pending" ? (list.data ?? []).filter((a) => a.status === "pending" || a.decidedAt && Date.now() - Date.parse(a.decidedAt) < 60_000 && a.decidedBy) : decided;
          return show.length === 0 ? (
            <EmptyState icon="check" title={tab === "pending" ? t("emptyWaitingTitle") : t("emptyDecidedTitle")}>{tab === "pending" ? t("emptyWaitingBody") : t("emptyDecidedBody")}</EmptyState>
          ) : <ul className="vx-stagger flex flex-col gap-3">{show.map((a) => <ApprovalCard key={a.id} a={a} onDecided={onDecided} />)}</ul>;
        }}
      </Loader>
    </Page>
  );
}

function ApprovalCard({ a, onDecided }: { a: Approval; onDecided: (a: Approval) => void }) {
  const t = useT("app.work.approvals.card");
  const { client, toast, who, people, myId, can } = useWork();
  const pay = usePayments();
  const m = moneyOf(a);
  const money_ = a.requiresPasskey;
  // Names come with the approval (requesterName/Kind, onBehalfOfName); the people directory is the fallback.
  const agent = (a.requesterKind ?? people[a.requesterId]?.kind) === "agent";
  const requester = a.requesterName || who(a.requesterId);
  const requesterLine = t(`requester.${agent ? "agent" : "human"}${a.onBehalfOf ? (a.onBehalfOf === myId ? "ForYou" : "For") : ""}`, { name: requester, other: a.onBehalfOf ? a.onBehalfOfName ?? who(a.onBehalfOf) : "" });
  const canDecide = a.approverId === myId || can("policy.manage");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = a.status === "pending";

  async function confirmWithPasskey(): Promise<{ kind: "passkey"; response: Record<string, unknown> }> {
    let keys = pay.passkeys ?? (await pay.reloadPasskeys());
    if (!keys?.length) {
      const ok = await pay.setUpPasskey(m ? t("passkeyNeededTo", { payee: m.payee }) : t("passkeyNeeded"));
      if (!ok) throw new Error(t("passkeyRequired"));
      keys = await pay.reloadPasskeys();
    }
    const optionsJSON = (await client.work.approvalPasskeyOptions(a.id)) as unknown as PublicKeyCredentialRequestOptionsJSON;
    try { return { kind: "passkey" as const, response: (await startAuthentication({ optionsJSON })) as unknown as Record<string, unknown> }; } catch (e) { throw new Error(passkeyErrorText(e, "approve")); }
  }

  async function decide(approve: boolean) {
    setBusy(approve ? "approve" : "deny"); setError(null);
    try {
      const proof = approve && money_ ? await confirmWithPasskey() : undefined;
      const r = await client.work.decideApproval(a.id, { approve, note: note.trim() || undefined, proof });
      toast(approve ? t("approvedToast") : t("deniedToast"), approve ? "success" : "info");
      onDecided(r);
    } catch (e) {
      setError(e instanceof HermesApiError && (e.code === "reauth_required" || e.code === "passkey_required") ? t("confirmPasskey") : errorMessage(e));
    } finally { setBusy(null); }
  }

  return (
    <li id={a.id} className={cx("card overflow-hidden scroll-mt-24", false)} data-testid="approval" data-status={a.status}>
      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-start gap-3">
          <Avatar name={requester} agent={agent} tone={toneOf(a.requesterId)} />
          <div className="min-w-0 flex-1">
            <p className="text-fs-15 font-semibold leading-5 tracking-[-0.01em]">{approvalTitle(a)}</p>
            <p className="mt-0.5 text-fs-13 text-muted">
              <span data-testid="approval-requester">{requesterLine}</span> · {runLabel(a)} · {ago(a.createdAt)}
              {open && <> · {t("expires", { when: until(a.expiresAt) })}</>}
            </p>
          </div>
          {m && <p className="tabular-nums shrink-0 text-end text-fs-15 font-semibold" data-testid="approval-amount">{money(m.amountMinor, { exact: true, currency: m.currency })}</p>}
        </div>

        {a.tainted && (
          <div className="banner banner-warn" role="note" data-testid="taint-banner">
            <Glyph name="alert" />
            <div>
              <p className="font-medium">{t("taintTitle")}</p>
              <p className="mt-0.5 text-muted">{t("taintBody")}</p>
            </div>
          </div>
        )}

        {a.reason && <p className="text-fs-14 leading-relaxed">{a.reason}</p>}
        <RiskChips risk={a.risk} />

        {Object.keys(a.argsPreview).length > 0 && (
          <dl className="grid grid-cols-[minmax(80px,auto)_1fr] gap-x-4 gap-y-1.5 rounded-xl bg-[var(--hover)] px-4 py-3 text-fs-13">
            {approvalView(a, 12, { more: (n) => `+${n}` }).rows.map((r) => (
              <div key={r.key} className="contents">
                <dt className="text-muted">{r.label}</dt>
                <dd className="min-w-0 break-words font-medium">{r.value}</dd>
              </div>
            ))}
            <div className="contents"><dt className="text-muted">{t("tool")}</dt><dd className="font-mono text-fs-13">{a.tool}</dd></div>
          </dl>
        )}

        {open && canDecide ? (
          <div className="flex flex-col gap-3">
            <label htmlFor={`note-${a.id}`} className="sr-only">{t("noteLabel")}</label>
            <input id={`note-${a.id}`} className="input" placeholder={t("notePlaceholder")} value={note} onChange={(e) => setNote(e.target.value)} />
            {error && <p className="field-help text-danger-text !mt-0" role="alert">{error}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <Btn kind="ghost" onClick={() => decide(false)} busy={busy === "deny"} disabled={!!busy}>{t("deny")}</Btn>
              <Btn kind="approve" icon={money_ ? "key" : "check"} onClick={() => decide(true)} busy={busy === "approve"} disabled={!!busy}>{money_ ? t("approveWithPasskey") : t("approve")}</Btn>
            </div>
            {money_ && <p className="text-end text-xs text-muted">{t("passkeyNote")}</p>}
          </div>
        ) : open ? <p className="text-sm text-muted">{t("waitingFor", { name: who(a.approverId, t("theApprover")) })}</p> : (
          <p className="vx-rise flex flex-wrap items-center gap-2 text-sm" role="status" data-testid="approval-result">
            <Pill tone={a.status === "approved" ? "ok" : a.status === "denied" ? "bad" : undefined} icon={a.status === "approved" ? "check" : "x"}>{t(`status.${a.status}`)}</Pill>
            <span className="text-muted">{t(a.note ? "decidedByNote" : "decidedBy", { name: who(a.decidedBy, a.status === "expired" ? t("nobodyExpired") : t("someone")), ago: ago(a.decidedAt), note: a.note ?? "" })}</span>
          </p>
        )}
      </div>
    </li>
  );
}

/**
 * Access requests for documents you own (from a restricted hint in someone's answer; emailed and pushed with a link
 * here). Sharing applies it in the source where the connector can; when the person still can't open the Space, the
 * card offers to add them to it as a reader.
 */
function AccessRequests() {
  const t = useT("app.work.approvals.access");
  const { client, toast, who } = useWork();
  const list = useLoad(() => client.work.accessRequests().then((r) => r.toDecide), [client]);
  const [done, setDone] = useState<Record<string, AccessRequest>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const focus = typeof location !== "undefined" ? new URLSearchParams(location.search).get("accessRequest") : null;
  const rows = [...(list.data ?? []), ...Object.values(done).filter((d) => !(list.data ?? []).some((x) => x.id === d.id))];
  if (!rows.length) return null;
  async function decide(r: AccessRequest, approve: boolean) {
    setBusy(`${approve ? "a" : "d"}${r.id}`);
    try {
      const out = await client.work.decideAccess(r.id, approve);
      setDone((d) => ({ ...d, [r.id]: { ...r, ...out } }));
      toast(approve ? t("shared", { name: r.requesterName ?? who(r.requesterId) }) : t("declined"), approve ? "success" : "info");
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }
  async function addToSpace(r: AccessRequest) {
    if (!r.spaceId) return;
    setBusy(`s${r.id}`);
    try {
      const members = await client.work.spaceMembers(r.spaceId);
      const next = [...members.map((m) => ({ principalType: m.principalType, principalId: m.principalId, role: m.role })), { principalType: "user" as const, principalId: r.requesterId, role: "reader" as const }];
      await client.work.setSpaceMembers(r.spaceId, next);
      setDone((d) => ({ ...d, [r.id]: { ...d[r.id]!, needsSpaceAccess: false } }));
      toast(t("canNowOpen", { name: r.requesterName ?? who(r.requesterId), space: r.spaceName ?? t("theSpace") }), "success");
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }
  return (
    <section className="mb-8" aria-labelledby="ar-h">
      <h2 id="ar-h" className="section-title !mt-0">{t("title")}</h2>
      <ul className="flex flex-col gap-3">
        {rows.map((r0) => {
          const r = done[r0.id] ?? r0;
          const name = r.requesterName ?? who(r.requesterId);
          return (
            <li key={r.id} className={cx("card p-4", focus === r.id && "shadow-[var(--focus-ring)]")} data-testid="access-request" data-status={r.status}>
              <p className="text-sm">{t.rich(r.spaceName ? "askedIn" : "asked", { name, doc: r.documentTitle || t("docYouOwn"), space: r.spaceName ?? "", b: (c) => <span className="font-medium">{c}</span> })}</p>
              {r.reason && <p className="text-fs-13 text-muted mt-1">{t("reasonLine", { reason: r.reason, ago: ago(r.createdAt) })}</p>}
              {r.status === "pending" ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Btn size="sm" kind="secondary" busy={busy === `a${r.id}`} disabled={!!busy} onClick={() => void decide(r, true)}>{t("shareIt")}</Btn>
                  <Btn size="sm" kind="ghost" busy={busy === `d${r.id}`} disabled={!!busy} onClick={() => void decide(r, false)}>{t("decline")}</Btn>
                </div>
              ) : r.status === "approved" && r.needsSpaceAccess ? (
                <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="needs-space">
                  <span className="text-sm text-muted">{t("notInSpace", { name, space: r.spaceName ?? t("itsSpace") })}</span>
                  <Btn size="sm" kind="secondary" icon="plus" busy={busy === `s${r.id}`} onClick={() => void addToSpace(r)}>{t("addTo", { space: r.spaceName ?? t("theSpace") })}</Btn>
                </div>
              ) : (
                <p className="mt-3 text-sm" role="status" data-testid="access-result"><Pill tone={r.status === "approved" ? "ok" : "bad"} icon={r.status === "approved" ? "check" : "x"}>{r.status === "approved" ? t("resultShared") : t("resultDeclined")}</Pill></p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
