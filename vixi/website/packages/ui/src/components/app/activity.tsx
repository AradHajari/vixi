"use client";
// Activity: one timeline, grouped by day, newest first. Two honest sources, each loading and failing on its own:
// 1. Vixi's work today: the chats active since midnight (read from their transcripts with the same summarizer as the
//    phone), what Vixi learned, and the apps, sites and files it used (lib/activity-today.ts).
// 2. The account trail (GET /v1/audit): connections, saved logins, payments, devices and sign-ins. Every sign-in names
//    its device and is marked "This device" / "New device", with a way to sign a stranger out (lib/activity-log.ts).
// Layout: activity.css. Controls and surfaces: the system primitives (chip-filter, group, tile, badge, vx-collapse).
import Link from "../../platform/router";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isFailedResult, type AppUse, type ChatUse } from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { activityTrail, groupByDay, startOfDay, AREA_LABEL, AREA_ORDER, type ActivityArea, type ActivityItem } from "../../lib/activity-log";
import { loadVixiToday, type VixiToday } from "../../lib/activity-today";
import { describeToolText, toolLabelText } from "../../lib/tool-text";
import { uiText } from "../../lib/ui-text";
import { useLocale, useT } from "../i18n/provider";
import { Empty, ErrorBox, Skeleton, cx } from "../ui";
import { PageHeader, useApp } from "./app-root";
import { Icon } from "./icons";
import { Page } from "./page-kit";
import { SearchField } from "./knowledge-tree";
import "./activity.css";

/** Fixed summary ids → app.activity.used.<key>; connection and site labels are data and stay as given. */
const USED_KEY: Record<string, string> = {
  web: "web", computer: "computer", memory: "memory", "browser:own": "browserOwn", "browser:cloud": "browserCloud", email: "email",
  calendar: "calendar", messages: "messages", github: "github", music: "music", home: "home", payments: "payments",
};
const usedIcon = (a: AppUse): string =>
  a.connectionId ? "apps" : a.kind === "computer" ? "laptop" : a.kind === "tuti" ? "memory" : a.id.startsWith("browser:") ? "browser" : "globe";
const AREA_ICON: Record<ActivityArea, string> = {
  payments: "card", logins: "key", connections: "apps", devices: "devices", signins: "user", plan: "receipt", vixi: "sparkle", other: "info",
};
/** How many steps of one chat the open row lists before "+N more". */
const MAX_STEPS = 8;

type Filter = "all" | "work" | ActivityArea;
type Entry =
  | { kind: "chat"; key: string; at: number; chat: ChatUse }
  | { kind: "memory"; key: string; at: number; learned: number; added: number }
  | { kind: "account"; key: string; at: number; item: ActivityItem };
/** What the timeline draws: an entry, or the same account event several times in a row as one row that opens. */
type Line = Entry | { kind: "repeat"; key: string; at: number; item: ActivityItem; times: number[] };
/** Below this many entries the page needs no search. */
const SEARCH_FROM = 8;

/** Account events that read exactly the same and follow each other become one row ("x 12"); each time stays inside it. */
function foldRepeats(items: Entry[]): Line[] {
  const out: Line[] = [];
  const same = (a: ActivityItem, b: ActivityItem) => a.area === b.area && a.text === b.text && a.flag === b.flag && a.byTuti === b.byTuti && !a.checkDevices && !b.checkDevices && (a.sub ?? []).join("\n") === (b.sub ?? []).join("\n");
  for (const e of items) {
    const prev = out[out.length - 1];
    if (e.kind === "account" && prev && (prev.kind === "account" || prev.kind === "repeat") && same(prev.item, e.item)) {
      out[out.length - 1] = prev.kind === "repeat" ? { ...prev, times: [...prev.times, e.at] } : { kind: "repeat", key: `rep-${prev.key}`, at: prev.at, item: prev.item, times: [prev.at, e.at] };
    } else out.push(e);
  }
  return out;
}

export function Activity() {
  const t = useT("app.activity");
  const ux = useT("app.pagesUx");
  const k = useT("app.knows");
  const tTool = useT("app.chat.tools");
  const locale = useLocale();
  const { client } = useApp();
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [work, setWork] = useState<VixiToday | null>(null);
  const [workError, setWorkError] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");

  const loadTrail = useCallback(async () => {
    try { setItems(activityTrail(await client.audit())); setError(null); } catch (e) { setError(errorMessage(e)); }
  }, [client]);
  const loadWork = useCallback(async () => {
    setWorkError(false);
    try { setWork(await loadVixiToday(client)); } catch { setWorkError(true); }
  }, [client]);
  useEffect(() => { void loadTrail(); void loadWork(); }, [loadTrail, loadWork]);

  const today = startOfDay(Date.now());
  const time = (ms: number) => new Date(ms).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const dayLabel = (day: number) => {
    if (day === today) return t("days.today");
    if (day === startOfDay(today - 1)) return t("days.yesterday");
    return new Date(day).toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric" });
  };
  // English step labels are sentence-case; inside a list the later ones read better lower-cased ("Searched the web, saved to memory").
  const listVerbs = (vs: string[]) => vs.map((v, i) => (i && locale.startsWith("en") ? v.charAt(0).toLowerCase() + v.slice(1) : v)).join(", ");
  const verb = (v: string) => { const m = /^Opened (.+)$/.exec(v); return m ? t("used.opened", { host: m[1]! }) : toolLabelText(v); };
  const stepsOf = (c: ChatUse) => c.calls.map((x) => describeToolText(x.name, x.args, x.preview));
  const chatSub = (c: ChatUse) => {
    const verbs = [...new Set(stepsOf(c).map((s) => s.done))];
    const parts: string[] = [];
    if (verbs.length) parts.push(listVerbs(verbs.slice(0, 2)) + (verbs.length > 2 ? ` ${t("work.more", { count: verbs.length - 2 })}` : ""));
    parts.push(c.steps ? t("work.steps", { count: c.steps }) : t("work.noSteps"));
    return parts.join(" · ");
  };

  const summary = work?.summary;
  const memory = work?.memory && work.memory.learned + work.memory.added > 0 ? work.memory : null;
  const used = summary ? [...summary.apps.map((a) => ({ kind: "app" as const, a })), ...summary.filesRead.map((f) => ({ kind: "read" as const, f })), ...summary.filesChanged.map((f) => ({ kind: "changed" as const, f }))] : [];
  const loading = (items === null && !error) || (!work && !workError);

  const entries = useMemo<Entry[]>(() => {
    const out: Entry[] = [];
    for (const c of summary?.chats ?? []) out.push({ kind: "chat", key: `chat-${c.sessionId}`, at: c.lastAt || Date.now(), chat: c });
    // Memory has no clock time of its own: it sits at the end of today, under the chats that taught it.
    if (memory) out.push({ kind: "memory", key: "memory", at: today, learned: memory.learned, added: memory.added });
    for (const i of items ?? []) out.push({ kind: "account", key: `acct-${i.key}`, at: i.at, item: i });
    return out.sort((a, b) => b.at - a.at);
  }, [summary, memory, items, today]);

  const areas = AREA_ORDER.filter((a) => items?.some((i) => i.area === a));
  const hasWork = entries.some((e) => e.kind !== "account") || used.length > 0 || workError || !!work?.unread || !!work?.more;
  const filters: Array<{ id: Filter; label: string }> = [
    { id: "all", label: t("filters.all") },
    ...(hasWork ? [{ id: "work" as const, label: t("work.title") }] : []),
    ...areas.map((a) => ({ id: a, label: uiText(`activity.areas.${a}`, AREA_LABEL[a]) })),
  ];
  const active: Filter = filters.some((f) => f.id === filter) ? filter : "all";
  const needle = q.trim().toLocaleLowerCase(locale);
  const textOf = (e: Entry) => (e.kind === "chat" ? `${e.chat.title || t("work.untitled")} ${chatSub(e.chat)}` : e.kind === "memory" ? t("work.memory") : [e.item.text, ...(e.item.sub ?? [])].join(" "));
  const shown = entries
    .filter((e) => active === "all" || (active === "work" ? e.kind !== "account" : e.kind === "account" && e.item.area === active))
    .filter((e) => !needle || textOf(e).toLocaleLowerCase(locale).includes(needle));
  const days = groupByDay(shown);
  const showWork = (active === "all" || active === "work") && !needle;
  // The notes about today's chats (none read, some unread, more than we read) belong to today even when it has no rows yet.
  const workNotes = showWork && !!work && (work.unread > 0 || work.more > 0);
  const needsToday = showWork && (workError || workNotes) && !days.some((d) => d.day === today);
  const allDays = needsToday ? [{ day: today, items: [] as Entry[] }, ...days] : days;
  const empty = !loading && !error && !workError && entries.length === 0 && used.length === 0 && !workNotes;

  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} />

      {(entries.length >= SEARCH_FROM || !!q) && (
        <div className="act-search">
          <SearchField id="activity-search" value={q} onChange={setQ} label={ux("searchActivity")} placeholder={ux("searchActivity")} clearLabel={k("clearSearch")} testId="activity-search" />
        </div>
      )}

      {filters.length > 2 && (
        <div className="act-filters" role="group" aria-label={t("filters.label")}>
          {filters.map((f) => (
            <button key={f.id} type="button" className="chip chip-filter" aria-pressed={active === f.id} onClick={(e) => { setFilter(f.id); e.currentTarget.scrollIntoView({ inline: "nearest", block: "nearest" }); }} data-testid={`activity-filter-${f.id}`}>{f.label}</button>
          ))}
        </div>
      )}

      {error && <div className="mb-4"><ErrorBox onRetry={loadTrail}>{error}</ErrorBox></div>}

      {loading && entries.length === 0 && <TimelineSkeleton />}

      {empty && <Empty icon={<Icon name="clock" className="size-5" />} title={t("empty.title")}>{t("empty.body")}</Empty>}

      {!!needle && shown.length === 0 && (
        <div data-testid="activity-no-match">
          <Empty icon={<Icon name="search" className="size-5" />} title={k("noMatch", { q: q.trim() })} action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => setQ("")}>{k("clearSearch")}</button>} />
        </div>
      )}

      {allDays.map((d) => (
        <section key={d.day} className="act-day" aria-label={dayLabel(d.day)}>
          <DayLabel>
            <span>{dayLabel(d.day)}</span>
            {d.items.length > 0 && <span className="act-day-count">{t("count", { count: d.items.length })}</span>}
          </DayLabel>
          <ul role="list" className="group act-list vx-stagger" data-testid={d.day === today ? "activity-work" : undefined}>
            {foldRepeats(d.items).map((e) => e.kind === "repeat" ? (
              <RepeatRow
                key={e.key} id={e.key} icon={AREA_ICON[e.item.area]} text={e.item.text} sub={[...(e.item.sub ?? []), ...(e.item.byTuti ? [t("byVixi")] : [])].join(" · ")}
                flag={e.item.flag === "this" ? <span className="badge badge-accent">{t("flag.this")}</span> : e.item.flag === "new" ? <span className="badge badge-warn">{t("flag.new")}</span> : null}
                times={e.times.map(time)} countLabel={t("count", { count: e.times.length })} area={e.item.area}
                open={open === e.key} onToggle={() => setOpen(open === e.key ? null : e.key)}
              />
            ) : e.kind === "chat" ? (
              <ChatRow
                key={e.key} chat={e.chat} title={e.chat.title || t("work.untitled")} sub={chatSub(e.chat)} time={e.chat.lastAt ? time(e.chat.lastAt) : ""}
                open={open === e.key} onToggle={() => setOpen(open === e.key ? null : e.key)}
                steps={stepsOf(e.chat).map((s, i) => {
                  const c = e.chat.calls[i]!;
                  const failed = c.status === "failed" || (!!c.result && isFailedResult(c.result));
                  return [s.done, s.target, failed ? tTool("failed") : ""].filter(Boolean).join(" · ");
                })}
                labels={{ none: t("work.noSteps"), more: (n) => t("work.more", { count: n }), openChat: t("openChat") }}
              />
            ) : e.kind === "memory" ? (
              <li key={e.key}>
                <Link href="/app/memory" className="group-row act-row" data-testid="activity-memory">
                  <span className="tile" aria-hidden><Icon name="memory" /></span>
                  <span className="act-text">
                    <span className="group-title">{t("work.memory")}</span>
                    <span className="group-detail">{[e.learned ? t("work.memorySub.learned", { count: e.learned }) : "", e.added ? t("work.memorySub.added", { count: e.added }) : ""].filter(Boolean).join(" · ")}</span>
                  </span>
                  <Icon name="chevron-right" className="act-chevron rtl:-scale-x-100" />
                </Link>
              </li>
            ) : (
              <li key={e.key} className="group-row act-row" data-testid={`activity-${e.item.area}`}>
                <span className="tile" aria-hidden><Icon name={AREA_ICON[e.item.area]} /></span>
                <span className="act-text">
                  <span className="group-title act-title-wrap">
                    <span className="min-w-0 break-words">{e.item.text}</span>
                    {e.item.flag === "this" && <span className="badge badge-accent">{t("flag.this")}</span>}
                    {e.item.flag === "new" && <span className="badge badge-warn" data-testid="activity-new-device">{t("flag.new")}</span>}
                  </span>
                  {(e.item.sub?.length || e.item.byTuti) ? <span className="group-detail">{[...(e.item.sub ?? []), ...(e.item.byTuti ? [t("byVixi")] : [])].join(" · ")}</span> : null}
                  {e.item.checkDevices && <Link href="/app/devices" className="link act-link">{t("notYou")}</Link>}
                </span>
                <time className="act-time" dateTime={new Date(e.item.at).toISOString()}>{time(e.item.at)}</time>
              </li>
            ))}
            {d.day === today && showWork && workError && (
              <li className="group-row act-row">
                <span className="tile" aria-hidden><Icon name="alert" /></span>
                <span className="act-text"><span className="group-detail">{t("work.unavailable")}</span></span>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadWork()}>{t("work.retry")}</button>
              </li>
            )}
            {d.day === today && workNotes && work!.unread > 0 && (
              <li className="group-row act-row">
                <span className="tile" aria-hidden><Icon name="alert" /></span>
                <span className="act-text"><span className="group-detail">{t("work.partial", { count: work!.unread })}</span></span>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadWork()}>{t("work.retry")}</button>
              </li>
            )}
            {d.day === today && workNotes && work!.more > 0 && (
              <li className="group-row act-row"><span className="act-text act-text-inset"><span className="group-detail">{t("work.moreChats", { count: work!.more })}</span></span></li>
            )}
          </ul>
        </section>
      ))}

      {showWork && used.length > 0 && (
        <section className="act-day" aria-labelledby="act-used-h">
          <h2 id="act-used-h" className="section-title">{t("used.title")}</h2>
          <ul role="list" className="group act-list" data-testid="activity-used">
            {used.map((u) => u.kind === "app" ? (
              <li key={`app-${u.a.connectionId ?? u.a.id}`} className="group-row act-row">
                <span className="tile" aria-hidden><Icon name={usedIcon(u.a)} /></span>
                <span className="act-text">
                  <span className="group-title truncate">{!u.a.connectionId && USED_KEY[u.a.id] ? t(`used.${USED_KEY[u.a.id]}`) : u.a.label}</span>
                  <span className="group-detail">{[listVerbs(u.a.verbs.map(verb)), t("used.times", { count: u.a.count })].filter(Boolean).join(" · ")}</span>
                </span>
                {u.a.connectionId && <Link href="/app/connections" className="btn btn-ghost btn-sm">{t("used.manage")}</Link>}
              </li>
            ) : (
              <li key={`${u.kind}-${u.f.name}`} className="group-row act-row">
                <span className="tile" aria-hidden><Icon name="file" /></span>
                <span className="act-text">
                  <span className="group-title truncate">{u.f.name}</span>
                  <span className="group-detail">{t(u.kind === "read" ? "used.fileRead" : "used.fileChanged", { count: u.f.chats })}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="act-note" data-testid="activity-scope">
        <Icon name="shield" className="mt-0.5 size-4 shrink-0" />
        <span>{t.rich("scope", { link: (c) => <Link href="/app/payments" className="link">{c}</Link> })}</span>
      </p>
    </Page>
  );
}

/** One chat Vixi worked in: the row opens in place to list the steps it took, with the way into the chat. */
function ChatRow({ chat, title, sub, time, steps, open, onToggle, labels }: {
  chat: ChatUse; title: string; sub: string; time: string; steps: string[]; open: boolean; onToggle: () => void;
  labels: { none: string; more: (n: number) => string; openChat: string };
}) {
  const id = `act-${chat.sessionId}`;
  const list = steps.slice(0, MAX_STEPS);
  return (
    <li className="act-item" data-open={open}>
      <button type="button" className="group-row act-row" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        <span className="tile" aria-hidden><Icon name="chat" /></span>
        <span className="act-text">
          <span className="group-title truncate">{title}</span>
          <span className="group-detail">{sub}</span>
        </span>
        {time && <span className="act-time">{time}</span>}
        <Icon name="chevron-down" className="act-chevron act-chevron-turn" />
      </button>
      <div id={id} className="vx-collapse" data-open={open}>
        <div inert={!open}>
          <div className="act-detail">
            {list.length > 0 ? (
              <ol className="act-steps">
                {list.map((s, i) => <li key={i}><span className="dot" aria-hidden />{s}</li>)}
                {steps.length > MAX_STEPS && <li className="act-steps-more">{labels.more(steps.length - MAX_STEPS)}</li>}
              </ol>
            ) : <p className="group-detail">{labels.none}</p>}
            <Link href={`/app?s=${encodeURIComponent(chat.sessionId)}`} className="btn btn-secondary btn-sm act-open">{labels.openChat}<Icon name="chevron-right" className="size-3.5 rtl:-scale-x-100" /></Link>
          </div>
        </div>
      </div>
    </li>
  );
}

/** The same account event several times in a row: one row with its count; it opens to show each time. */
function RepeatRow({ id, icon, text, sub, flag, times, countLabel, area, open, onToggle }: {
  id: string; icon: string; text: string; sub: string; flag: ReactNode; times: string[]; countLabel: string; area: ActivityArea; open: boolean; onToggle: () => void;
}) {
  return (
    <li className="act-item" data-open={open} data-testid="activity-repeat" data-area={area}>
      <button type="button" className="group-row act-row" aria-expanded={open} aria-controls={`act-${id}`} onClick={onToggle}>
        <span className="tile" aria-hidden><Icon name={icon} /></span>
        <span className="act-text">
          <span className="group-title act-title-wrap">
            <span className="min-w-0 break-words">{text}</span>
            <span className="badge tabular-nums" aria-label={countLabel} title={countLabel}>×{times.length}</span>
            {flag}
          </span>
          {sub && <span className="group-detail">{sub}</span>}
        </span>
        <span className="act-time">{times[0]}</span>
        <Icon name="chevron-down" className="act-chevron act-chevron-turn" />
      </button>
      <div id={`act-${id}`} className="vx-collapse" data-open={open}>
        <div inert={!open}>
          <div className="act-detail">
            <ol className="act-steps act-times">{times.map((x, i) => <li key={i}><span className="dot" aria-hidden />{x}</li>)}</ol>
          </div>
        </div>
      </div>
    </li>
  );
}

/** Sticky day heading: a hairline appears under it once rows scroll beneath (.vx-edge). */
function DayLabel({ children }: { children: ReactNode }) {
  const mark = useRef<HTMLSpanElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = mark.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => { if (e) setStuck(!e.isIntersecting && e.boundingClientRect.top < (e.rootBounds?.top ?? 0) + 80); });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <>
      <span ref={mark} aria-hidden className="act-day-mark" />
      <h2 className={cx("act-day-label vx-edge")} data-scrolled={stuck}>{children}</h2>
    </>
  );
}

function TimelineSkeleton() {
  return (
    <div aria-busy="true" className="act-day">
      <div className="act-day-label"><Skeleton className="h-4 w-16" /></div>
      <div className="group" aria-hidden>
        {[44, 60, 36, 52].map((w, i) => (
          <div key={i} className="group-row act-row">
            <Skeleton className="size-8 shrink-0" />
            <span className="act-text act-skel" style={{ ["--w" as string]: `${w}%` }}><Skeleton className="h-3.5" /><Skeleton className="h-3" /></span>
          </div>
        ))}
      </div>
    </div>
  );
}
