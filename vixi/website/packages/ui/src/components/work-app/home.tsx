"use client";
// Work home: today's approvals, teammate digests, an ask box, knowledge health (gaps, conflicts, access requests).
import Link from "../../platform/router";
import { useRouter } from "../../platform/router";
import { useEffect, useState } from "react";
import type { AccessRequest, AgentDto, ApprovalDto, KnowledgeConflict, KnowledgeGap, Space, VerifiedAnswer } from "@hermes/client";
import { approvalTitle, moneyOf, runLabel, toneOf } from "./work-data";
import { Glyph } from "./glyphs";
import { Avatar, Btn, BtnLink, EmptyState, LoadingRows, Pill, RiskChips, Section, ago, money, useAction, useLoad } from "./kit";
import { MeetingsList, SendToMeeting } from "./meetings";
import { useWork } from "./org";
import { cx } from "../ui";
import { useApp } from "../app/app-root";
import { useT } from "../i18n/provider";

export function WorkHome() {
  const t = useT("app.work.home");
  const { client, cur, can, who, people } = useWork();
  const { user } = useApp();
  const router = useRouter();
  const viewer = !can("chat.personal");
  useEffect(() => { if (viewer) router.replace("/app/work/ask"); }, [viewer, router]);
  const approvals = useLoad(() => (viewer ? Promise.resolve([] as ApprovalDto[]) : client.work.approvals({ status: "pending" })), [client, viewer]);
  const agents = useLoad(() => (viewer ? Promise.resolve([] as AgentDto[]) : client.work.agents().then((l) => l.filter((a) => a.stage !== "retired"))), [client, viewer]);
  const health = useLoad(async () => {
    const [gaps, answers, conflicts, requests, spaces] = await Promise.all([client.work.gaps(), client.work.answers(), client.work.conflicts(), client.work.accessRequests(), client.work.spaces()]);
    return { gaps, answers, conflicts, requests: requests.toDecide, spaces };
  }, [client]);
  const [q, setQ] = useState("");
  const [meetingsV, setMeetingsV] = useState(0);
  if (viewer) return null;
  const me = user.name ?? "";
  const hour = new Date().getHours();
  const part = hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  const first = me.split(" ")[0] ?? "";
  const pending = approvals.data?.length ?? 0;
  return (
    <div className="wk-scroll">
      <div className="page page-wide vx-route">
        <header className="mb-7">
          <h1 className="page-title">{me ? t(`greetingNamed.${part}`, { name: first }) : t(`greeting.${part}`)}</h1>
          <p className="page-lead">
            {approvals.data === null ? <span className="inline-block h-4 w-64 max-w-full align-middle skel" /> : pending ? t("waiting", { count: pending, org: cur.org.name }) : t("nothingWaiting", { org: cur.org.name })}
          </p>
        </header>
        <form onSubmit={(e) => { e.preventDefault(); if (q.trim()) router.push(`/app/work/ask?q=${encodeURIComponent(q.trim())}`); }} className="wk-composer max-w-[var(--col)]" role="search">
          <Glyph name="ask" className="mb-2 size-5 shrink-0 text-faint-text" />
          <label htmlFor="home-ask" className="sr-only">{t("askLabel", { org: cur.org.name })}</label>
          <textarea id="home-ask" rows={1} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("askPlaceholder", { org: cur.org.name })}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
          <button type="submit" className="wk-send" aria-label={t("askButton")} title={t("askButton")} disabled={!q.trim()}><Glyph name="up" className="size-[18px]" /></button>
        </form>

        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px] xl:items-start mt-10">
          <div className="min-w-0">
            <Section title={t("approvals.title")} sub={t("approvals.sub")} action={pending ? <BtnLink href="/app/work/approvals" size="sm" kind="ghost">{t("approvals.seeAll")}</BtnLink> : undefined}>
              {approvals.error ? <p className="error-box">{approvals.error}</p> : approvals.data === null ? <LoadingRows n={2} /> : approvals.data.length === 0 ? (
                <EmptyState icon="check" title={t("approvals.emptyTitle")}>{t("approvals.emptyBody")}</EmptyState>
              ) : (
                <ul className="group" data-testid="home-approvals">
                  {approvals.data.slice(0, 3).map((a) => { const m = moneyOf(a); return (
                    <li key={a.id} className="group-row !block !p-0">
                      <Link href={`/app/work/approvals#${a.id}`} className="flex flex-col gap-2 p-4 text-sm transition-colors duration-[var(--t-1)] hover:bg-[var(--hover)]">
                        <div className="flex items-start gap-3">
                          <Avatar name={a.requesterName || who(a.requesterId)} agent={(a.requesterKind ?? people[a.requesterId]?.kind) === "agent"} tone={toneOf(a.requesterId)} size="sm" />
                          <div className="min-w-0 flex-1">
                            <p className="group-title">{approvalTitle(a)}</p>
                            <p className="group-detail">{a.requesterName || who(a.requesterId)}{a.requesterKind === "agent" ? t("aiTeammateSuffix") : ""} · {runLabel(a)} · {ago(a.createdAt)}</p>
                          </div>
                          {m && <span className="tabular-nums shrink-0 font-semibold">{money(m.amountMinor, { exact: true, currency: m.currency })}</span>}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 ps-9 empty:hidden">
                          {a.tainted && <Pill tone="warn" icon="alert">{t("readOutside")}</Pill>}
                          <RiskChips risk={a.risk} compact />
                        </div>
                      </Link>
                    </li>
                  ); })}
                </ul>
              )}
            </Section>

            <Section title={t("meetings.title")} sub={t("meetings.sub")} action={<SendToMeeting kind="ghost" onSent={() => setMeetingsV((v) => v + 1)} />}>
              <MeetingsList version={meetingsV} />
            </Section>

            <Section title={t("digests.title")} sub={t("digests.sub")} action={<BtnLink href="/app/work/teammates" size="sm" kind="ghost">{t("digests.all")}</BtnLink>}>
              {agents.data === null ? <LoadingRows n={2} /> : agents.data.length === 0 ? (
                <EmptyState icon="bot" title={t("digests.emptyTitle")} action={can("agents.create") ? <BtnLink href="/app/work/teammates/new" kind="primary" size="sm" icon="plus">{t("digests.startFromKit")}</BtnLink> : undefined}>{t("digests.emptyBody")}</EmptyState>
              ) : (
                <div className="grid gap-3 md:grid-cols-2" data-testid="digests">
                  {agents.data.map((a) => <DigestCard key={a.id} a={a} />)}
                </div>
              )}
            </Section>
          </div>

          <aside className="min-w-0">
            <Section title={t("health.title")} sub={t("health.sub")}>
              {health.data === null ? <LoadingRows n={3} /> : <Health {...health.data} onChange={health.reload} />}
            </Section>
          </aside>
        </div>
      </div>
    </div>
  );
}

function DigestCard({ a }: { a: AgentDto }) {
  const t = useT("app.work.home");
  const last = a.stats.lastTask;
  const stage = t(`stage.${a.stage}`);
  return (
    <Link href={`/app/work/teammates/${a.id}`} className="card p-4 wk-card-link flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <Avatar name={a.name} agent tone={toneOf(a.id)} />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{a.name}</p>
          <p className="text-xs text-muted">{last ? t("activeLine", { stage, ago: ago(last.at) }) : stage}</p>
        </div>
        {a.stats.waiting > 0 && <Pill tone="ink">{t("waitingCount", { count: a.stats.waiting })}</Pill>}
      </div>
      {a.stats.tasksDone || a.stats.proposals || last ? (
        <ul className="space-y-1.5 text-fs-14 leading-snug">
          <li className="flex gap-2"><Glyph name="check" className="mt-0.5 size-4 shrink-0 text-success" />{a.stats.proposals ? t("tasksDoneProposals", { count: a.stats.tasksDone, accepted: a.stats.accepted, proposals: a.stats.proposals }) : t("tasksDone", { count: a.stats.tasksDone })}</li>
          {a.stats.waiting > 0 && <li className="flex gap-2"><Glyph name="clock" className="mt-0.5 size-4 shrink-0 text-warn" />{t("itemsWaiting", { count: a.stats.waiting })}</li>}
          {last && <li className="flex gap-2"><Glyph name={last.status === "failed" ? "alert" : "list"} className={cx("mt-0.5 size-4 shrink-0", last.status === "failed" ? "text-danger" : "text-faint-text")} /><span className="truncate">{last.title}</span></li>}
        </ul>
      ) : <p className="text-fs-13 text-muted">{t("noWork")}</p>}
      <p className="mt-auto text-xs text-faint-text">{t("budgetLine", { spent: money(a.spentCentsMonth), budget: money(a.budgetCentsMonth) })}</p>
    </Link>
  );
}

function Health({ gaps, answers, conflicts, requests, spaces, onChange }: { gaps: KnowledgeGap[]; answers: VerifiedAnswer[]; conflicts: KnowledgeConflict[]; requests: AccessRequest[]; spaces: Space[]; onChange: () => void }) {
  const t = useT("app.work.home");
  const { client, can, toast, who } = useWork();
  const spaceName = (id: string | null) => spaces.find((x) => x.id === id)?.name ?? null;
  const { busy, run } = useAction();
  const open = gaps.filter((g) => g.status === "open");
  const stale = answers.filter((a) => a.status === "verified" && !!a.reviewAt && Date.parse(a.reviewAt) < Date.now());
  const pendingReq = requests.filter((r) => r.status === "pending");
  const tiles = [
    { v: answers.filter((a) => a.status === "verified").length, l: t("health.verified") },
    { v: open.length, l: t("health.openGaps"), warn: open.length > 0 },
    { v: conflicts.filter((c) => c.status === "open").length, l: t("health.conflicts"), warn: conflicts.length > 0 },
    { v: stale.length, l: t("health.dueReview"), warn: stale.length > 0 },
  ];
  return (
    <div className="flex flex-col gap-3" data-testid="knowledge-health">
      <div className="card grid grid-cols-2 gap-px overflow-hidden bg-border">
        {tiles.map((tile) => (
          <div key={tile.l} className="bg-surface px-4 py-3.5">
            <p className={cx("wk-stat-v")}>{tile.v}</p>
            <p className="text-xs text-muted">{tile.l}</p>
          </div>
        ))}
      </div>
      {pendingReq.map((r) => (
        <div key={r.id} className="card p-4" data-testid="access-request">
          <p className="text-sm">{t.rich("accessAsked", { name: r.requesterName ?? who(r.requesterId), doc: r.documentTitle || t("docYouOwn"), b: (c) => <span className="font-medium">{c}</span> })}</p>
          <p className="text-fs-13 text-muted mt-1">{t("reasonLine", { reason: r.reason, ago: ago(r.createdAt) })}</p>
          <div className="mt-3 flex gap-2">
            <Btn size="sm" kind="secondary" busy={busy === `a${r.id}`} onClick={() => run(`a${r.id}`, async () => { await client.work.decideAccess(r.id, true); toast(t("sharedWith", { name: r.requesterName ?? who(r.requesterId) }), "success"); onChange(); }, (m) => toast(m, "error"))}>{t("shareIt")}</Btn>
            <Btn size="sm" kind="ghost" busy={busy === `d${r.id}`} onClick={() => run(`d${r.id}`, async () => { await client.work.decideAccess(r.id, false); toast(t("declined")); onChange(); }, (m) => toast(m, "error"))}>{t("decline")}</Btn>
          </div>
        </div>
      ))}
      {open.length > 0 && (
        <div className="card">
          <p className="px-4 pt-3.5 text-sm font-medium">{t("gaps.title")}</p>
          <ul className="mt-2 divide-y divide-border">
            {open.slice(0, 4).map((g) => (
              <li key={g.id} className="flex items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-fs-14 leading-snug">{g.question}</p>
                  <p className="mt-0.5 text-xs text-muted">{t("gaps.asked", { count: g.count })}{spaceName(g.spaceId) ? ` · ${spaceName(g.spaceId)}` : ""}{g.assignee ? ` · ${who(g.assignee)}` : ""}</p>
                </div>
                {can("chat.personal") && (
                  <Btn size="sm" kind="ghost" busy={busy === g.id} onClick={() => run(g.id, async () => { await client.work.draftGap(g.id); toast(t("gaps.drafted"), "success"); onChange(); }, (m) => toast(m, "error"))}>{t("gaps.draftIt")}</Btn>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {conflicts.filter((c) => c.status === "open").slice(0, 2).map((c) => (
        <p key={c.id} className="banner"><Glyph name="alert" className="text-warn" /><span>{t.rich("conflictLine", { a: c.titleA, b: c.titleB, summary: c.summary, hl: (x) => <span className="font-medium text-text">{x}</span> })}</span></p>
      ))}
    </div>
  );
}
