"use client";
// Agents: the roster of personal always-on agents (/app/agents) with what needs the person on top, and the route for
// one agent (/app/agents/:id; `new` = the create form). docs/AGENTS.md §6.
import { useEffect, useMemo, useState } from "react";
import type { NeedsYouDto, UserAgentDto } from "@hermes/client";
import Link, { useParams } from "../../platform/router";
import { errorMessage } from "../../lib/hermes";
import { useLocale, useT } from "../i18n/provider";
import { cx, Empty, ErrorBox, Skeleton, Spinner } from "../ui";
import { useApp } from "../app/app-root";
import { Page, PageHeader } from "../app/page-kit";
import { Icon } from "../app/icons";
import { relativeFromNow } from "../calendar/dates";
import { AgentAvatar, AgentStatusPill, AgentUpgrade, Glyph, NextWakeText, RunsToday, useNow } from "./agent-parts";
import { AgentPage, usePauseResume } from "./agent-detail";
import { NewAgent } from "./agent-form";
import { AGENT_TEMPLATES, cardLine, limitsFor } from "./model";
import { useAgents } from "./use-agents";

/** /app/agents/:id (`new` = the create form). */
export function AgentDetailPage() {
  const params = useParams<{ id: string }>();
  const id = decodeURIComponent(params.id ?? "new");
  return id === "new" ? <NewAgent /> : <AgentPage key={id} id={id} />;
}

/** Everything waiting for the person (agents and plain automations), refetched whenever a run or an agent changes. */
function useNeedsYou(): NeedsYouDto[] {
  const { client, onEvent, onReconnect } = useApp();
  const [items, setItems] = useState<NeedsYouDto[]>([]);
  const load = useMemo(() => () => client.agents.needsYou().then(setItems, () => undefined), [client]);
  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const soon = () => { if (timer) clearTimeout(timer); timer = setTimeout(() => { timer = null; void load(); }, 300); };
    const offs = ["agent.changed", "automation.run", "automation.changed"].map((k) => onEvent(k, soon));
    const offRe = onReconnect(soon);
    return () => { offs.forEach((o) => o()); offRe(); if (timer) clearTimeout(timer); };
  }, [load, onEvent, onReconnect]);
  return items;
}

export function AgentsPage() {
  const t = useT("app.agents");
  const { billing } = useApp();
  const { agents, loaded, error, store } = useAgents();
  const needs = useNeedsYou();
  const now = useNow();
  const limits = limitsFor(billing?.plan);
  const full = loaded && billing?.plan === "free" && agents.length >= limits.agents;
  const list = useMemo(() => [...agents].sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [agents]);

  return (
    <Page>
      <PageHeader title={t("title")} info={t("description")}
        actions={<Link href="/app/agents/new" className="btn btn-primary" data-testid="agent-new"><Icon name="plus" className="size-4" />{t("new")}</Link>} />

      {error && !agents.length ? (
        <ErrorBox onRetry={() => void store.load(true)} retryLabel={t("retry")}><b className="font-medium">{t("loadError")}.</b> {error}</ErrorBox>
      ) : !loaded ? (
        <CardsSkeleton label={t("loading")} />
      ) : list.length === 0 ? (
        <div className="vx-fade" data-testid="agents-empty">
          <Empty icon={<Icon name="agent" className="size-6" strokeWidth={1.6} />} title={t("emptyTitle")}>{t("emptyBody")}</Empty>
          <h2 className="section-title">{t("startFrom")}</h2>
          <Templates rows />
        </div>
      ) : (
        <>
          {needs.length > 0 && <NeedsYou items={needs} now={now} />}
          {needs.length > 0 && <h2 className="section-title">{t("yours")}</h2>}
          <ul className="ag-grid vx-stagger" aria-label={t("listLabel")}>
            {list.map((a) => <AgentCard key={a.id} a={a} now={now} />)}
          </ul>
          {full && <AgentUpgrade className="ag-roster-upgrade" message={t("planFull", { count: limits.agents })} />}
          <Templates />
        </>
      )}
    </Page>
  );
}

/** What waits for the person: who asks, the question, and the chat to answer it in. */
function NeedsYou({ items, now }: { items: NeedsYouDto[]; now: number }) {
  const t = useT("app.agents");
  const locale = useLocale();
  return (
    <section aria-labelledby="ag-needs-h" className="ag-needs" data-testid="agents-needs-you">
      <h2 id="ag-needs-h" className="section-title">{t("needsYou")}<span className="badge badge-warn ag-needs-count">{items.length}</span></h2>
      <ul className="group vx-stagger">
        {items.map((n) => {
          const href = n.sessionId ? `/app?s=${encodeURIComponent(n.sessionId)}` : n.agentId ? `/app/agents/${encodeURIComponent(n.agentId)}` : `/app/automations/${encodeURIComponent(n.automationId)}`;
          return (
            <li key={n.runId} className="group-row ag-need" data-testid="needs-you-row">
              {n.emoji ? <AgentAvatar emoji={n.emoji} size="sm" /> : <span className="tile" aria-hidden><Icon name="sparkle" strokeWidth={1.7} /></span>}
              <div className="ag-need-text">
                <p className="group-title">{n.name}<span className="ag-need-when">{relativeFromNow(Date.parse(n.at), now, locale)}</span></p>
                <p className="group-detail ag-need-q">{n.question || t("needsYouNoQuestion")}</p>
              </div>
              <Link href={href} className="btn btn-secondary btn-sm ag-need-open" aria-label={t("openChatFor", { what: n.name })}>{n.sessionId ? t("openChat") : t("open")}</Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AgentCard({ a, now }: { a: UserAgentDto; now: number }) {
  const t = useT("app.agents");
  const locale = useLocale();
  const { store } = useAgents();
  const pr = usePauseResume(store);
  const paused = a.state === "paused";
  const line = cardLine(a);
  const busy = pr.busy === a.id;
  return (
    <li className="card ag-card" data-status={a.status} data-capped={a.capReached || undefined} data-testid="agent-card">
      <div className="ag-card-top">
        <Link href={`/app/agents/${encodeURIComponent(a.id)}`} className="ag-card-main">
          <AgentAvatar emoji={a.emoji} />
          <span className="min-w-0 flex-1">
            <span className="ag-card-name">{a.name}</span>
            <span className="ag-card-role">{a.role || t("noRole")}</span>
          </span>
        </Link>
        <AgentStatusPill status={a.status} />
      </div>

      <p key={`${line.k}:${line.text}`} className={cx("ag-card-line vx-fade", line.k === "asks" && "ag-card-asks")} data-kind={line.k}>
        {line.k === "working" ? t("workingOn", { what: line.text }) : line.k === "none" ? t("neverBody", { name: a.name }) : line.text}
      </p>

      <dl className="ag-facts">
        <div><dt>{t("fact.next")}</dt><dd><NextWakeText a={a} now={now} /></dd></div>
        <div><dt>{t("fact.tasks")}</dt><dd>{t("tasksOpen", { count: a.openTasks })}</dd></div>
        <div><dt>{t("fact.today")}</dt><dd><RunsToday a={a} /></dd></div>
      </dl>

      <div className="ag-card-foot">
        <p className="ag-card-note" data-tone={a.capReached && !paused ? "warn" : undefined}>
          {paused ? t("cardPaused") : a.capReached ? <><Icon name="alert" className="size-3.5 shrink-0" />{t("cardCapped")}</>
            : a.lastActiveAt ? t("lastActive", { when: relativeFromNow(Date.parse(a.lastActiveAt), now, locale) }) : t("lastActiveNever")}
        </p>
        {a.needsYou?.sessionId && !paused && <Link href={`/app?s=${encodeURIComponent(a.needsYou.sessionId)}`} className="btn btn-secondary btn-sm ag-card-act">{t("openChat")}</Link>}
        <button type="button" className="btn btn-ghost btn-sm ag-card-act" disabled={busy} onClick={() => void (paused ? pr.resume(a) : pr.pause(a))}
          aria-label={t(paused ? "resumeName" : "pauseName", { name: a.name })} data-testid="agent-card-pause">
          {busy ? <Spinner /> : <Glyph name={paused ? "play" : "pause"} className="size-3.5" />}{t(paused ? "resume" : "pause")}
        </button>
      </div>
    </li>
  );
}

/** Starting points: rows in the empty state, a quiet line of chips under a roster that has agents. */
function Templates({ rows }: { rows?: boolean }) {
  const t = useT("app.agents");
  const href = (key: string) => `/app/agents/new?template=${key}`;
  const list = AGENT_TEMPLATES.filter((x) => x.key !== "blank");
  if (rows) {
    return (
      <ul className="group vx-stagger" aria-label={t("startFrom")} data-testid="agent-templates">
        {list.map((tp) => (
          <li key={tp.key}>
            <Link href={href(tp.key)} className="group-row" data-testid="agent-template">
              <AgentAvatar emoji={tp.emoji} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="group-title block">{t(`tpl.${tp.key}.name`)}</span>
                <span className="group-detail block">{t(`tpl.${tp.key}.sub`)}</span>
              </span>
              <Icon name="chevron-right" className="size-4 shrink-0 text-faint-text rtl:-scale-x-100" />
            </Link>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <section aria-labelledby="ag-start-h" data-testid="agent-templates">
      <h2 id="ag-start-h" className="section-title">{t("startFrom")}</h2>
      <div className="auto-chips">
        {list.map((tp) => (
          <Link key={tp.key} href={href(tp.key)} className="chip chip-filter" title={t(`tpl.${tp.key}.sub`)} data-testid="agent-template"><span aria-hidden>{tp.emoji}</span>{t(`tpl.${tp.key}.name`)}</Link>
        ))}
      </div>
    </section>
  );
}

/** Loading cards shaped like the agent cards, same height, so the roster that replaces them does not move the page. */
function CardsSkeleton({ label }: { label: string }) {
  return (
    <div className="ag-grid" aria-busy="true" aria-label={label} data-testid="agents-loading">
      {[0, 1].map((i) => (
        <div key={i} className="card ag-card ag-card-skel" aria-hidden>
          <div className="ag-card-top"><Skeleton className="size-11 shrink-0 rounded-[12px]" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-24" /><Skeleton className="h-3 w-40 max-w-full" /></div></div>
          <div className="space-y-2"><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-3/4" /></div>
          <div className="flex gap-6"><Skeleton className="h-8 w-20" /><Skeleton className="h-8 w-16" /><Skeleton className="h-8 w-20" /></div>
        </div>
      ))}
    </div>
  );
}
