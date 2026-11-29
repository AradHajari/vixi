"use client";
// Study set hub (study overlay ?study=set:<id>[:<tab>]): tabs Notes · Flashcards · Quizzes · Tests · Plan · Chat, "Turn into…", sources.
import { useMemo, useRef, useState } from "react";
import type { CaptureItem, StudySetDetail, StudySource } from "@hermes/protocol";
import { ErrorBox, Modal, Skeleton, Spinner, cx } from "../../ui";
import { useApp } from "../../app/app-root";
import { errorMessage } from "../../../lib/hermes";
import { useT } from "../../i18n/provider";
import { CaptureSheet } from "../capture";
import { ChatLink as Link } from "../overlay/link";
import { studyHref } from "../overlay/target";
import { chatHref, isYouTube, normalizeUrl, setMark, type TurnInto } from "../lib";
import {
  EmptyState, LearnGlyph, LearnPage, LoadState, LoadingRows, Menu, ProgressBar, StatusChip, Tabs, ToolCard, useEdu, useExamLabel, useLoad, useRelDay,
  type MenuItem, type TabDef,
} from "../ui";

const TAB_KEYS = ["notes", "cards", "quizzes", "tests", "plan", "chat"] as const;
type Tab = (typeof TAB_KEYS)[number];

const asTab = (v: string | null | undefined): Tab => (v && (TAB_KEYS as readonly string[]).includes(v) ? (v as Tab) : "notes");

export function SetPage({ id, tab: initialTab = null }: { id: string; tab?: string | null }) {
  const t = useT("app.learn.sets");
  const relDay = useRelDay();
  const examLabel = useExamLabel();
  const edu = useEdu();
  const set = useLoad<StudySetDetail>(`set:${id}`, () => edu.set(id));
  const [tab, setTab] = useState<Tab>(() => asTab(initialTab));
  const s = set.data;

  const turnInto = (k: TurnInto) => chatHref({ q: t(`turnPrompt.${k}`, { title: s?.title ?? t("thisSet") }), set: id, mode: "explain" });
  const menu: MenuItem[] = [
    { key: "notes", label: t("menu.notes"), hint: t("menu.notesHint"), tool: "notes", href: turnInto("notes") },
    { key: "cards", label: t("menu.cards"), hint: t("menu.cardsHint"), tool: "cards", href: turnInto("cards") },
    { key: "quiz", label: t("menu.quiz"), hint: t("menu.quizHint"), tool: "quiz", href: turnInto("quiz") },
    { key: "test", label: t("menu.test"), hint: t("menu.testHint"), tool: "test", href: turnInto("test") },
    { key: "plan", label: t("menu.plan"), hint: t("menu.planHint"), tool: "plan", href: turnInto("plan") },
  ];

  if (set.error && !s) return <LearnPage width="wide"><LoadState error={set.error} status={set.status} onRetry={set.reload} /></LearnPage>;
  if (!s) return <LearnPage width="wide"><SetSkeleton /></LearnPage>;

  const practice = s.quizzes.filter((q) => q.mode !== "test");
  const tests = s.quizzes.filter((q) => q.mode === "test");
  const due = s.counts?.dueCards ?? 0;
  const tabs: TabDef[] = ([
    { key: "notes", label: t("tabs.notes"), tool: "notes", count: s.notes.length },
    { key: "cards", label: t("tabs.cards"), tool: "cards", count: s.decks.length },
    { key: "quizzes", label: t("tabs.quizzes"), tool: "quiz", count: practice.length },
    { key: "tests", label: t("tabs.tests"), tool: "test", count: tests.length },
    { key: "plan", label: t("tabs.plan"), tool: "plan", count: s.plans.length },
    { key: "chat", label: t("tabs.chat"), tool: "tutor" },
  ] satisfies TabDef[]);
  const lead = [s.subject, s.level && (t.has(`level.${s.level}`) ? t(`level.${s.level}`) : s.level), t("sourcesCount", { count: s.sources.length }), due ? t("cardsDue", { count: due }) : null].filter(Boolean).join(" · ");
  // One primary on the page ("Turn into"); an empty tab offers its own tool as a quiet second way in.
  const make = (k: TurnInto, label: string) => <Link className="btn btn-secondary" href={turnInto(k)}>{label}</Link>;

  return (
    <LearnPage width="wide" testid="set-page">
      <header className="page-head">
        <div className="page-head-text flex min-w-0 items-start gap-3">
          <span className="tile tile-lg mt-0.5 text-xl" aria-hidden>{setMark(s)}</span>
          <div className="min-w-0">
            <h1 className="page-title" data-testid="set-title">{s.title}</h1>
            <p className="page-lead">{lead}</p>
          </div>
        </div>
        <div className="page-head-actions">
          <Link href={chatHref({ set: id, mode: "explain" })} className="btn btn-secondary"><LearnGlyph name="tutor" className="size-4" />{t("askVixi")}</Link>
          <Menu label={t("turnInto")} items={menu} buttonClassName="btn btn-primary" testid="turn-into">
            <LearnGlyph name="wand" className="size-4" />{t("turnIntoEllipsis")}<LearnGlyph name="down" className="size-3.5 opacity-70" />
          </Menu>
        </div>
      </header>

      <Tabs tabs={tabs} value={tab} onChange={(k) => setTab(asTab(k))} label={t("studyTools")} className="mb-6" />

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div key={tab} className="vx-fade min-w-0" role="tabpanel" data-testid={`tab-${tab}`}>
          {tab === "notes" && (s.notes.length ? (
            <ul className="vx-stagger grid gap-3">{s.notes.map((n) => (
              <li key={n.id}><ToolCard tool="notes" title={n.title} href={studyHref(`notes:${n.id}`)} meta={t("noteMeta", { depth: t.has(`depth.${n.depth}`) ? t(`depth.${n.depth}`) : n.depth, citations: n.citations.length, updated: relDay(n.updatedAt).toLowerCase() })} /></li>
            ))}</ul>
          ) : <EmptyState tool="notes" title={t("empty.notesTitle")} action={make("notes", t("empty.notesAction"))}>{t("empty.notesBody")}</EmptyState>)}

          {tab === "cards" && (
            <>
              {due > 0 && (
                <div className="banner mb-3">
                  <LearnGlyph name="clock" />
                  <p className="banner-text">{t.rich("dueInSet", { count: due, b: (c) => <span className="font-semibold tabular-nums">{c}</span> })}</p>
                  <Link href={studyHref(s.decks.length === 1 ? `deck:${s.decks[0]!.id}` : `set:${id}:review`)} className="btn btn-secondary btn-sm" data-testid="set-review-now">{t("reviewNow")}</Link>
                </div>
              )}
              {s.decks.length ? (
                <ul className="vx-stagger grid gap-3">{s.decks.map((d) => (
                  <li key={d.id}><ToolCard tool="cards" title={d.title} href={studyHref(`deck:${d.id}:cards`)} meta={`${t("cardsCount", { count: d.cardCount })}${d.description ? ` · ${d.description}` : ""}`} testid="deck-row" /></li>
                ))}</ul>
              ) : <EmptyState tool="cards" title={t("empty.cardsTitle")} action={make("cards", t("empty.cardsAction"))}>{t("empty.cardsBody")}</EmptyState>}
            </>
          )}

          {tab === "quizzes" && (practice.length ? (
            <ul className="vx-stagger grid gap-3">{practice.map((q) => (
              <li key={q.id}><ToolCard tool="quiz" title={q.title} href={studyHref(`quiz:${q.id}`)} meta={t("quizMeta", { count: q.questionCount })} testid="quiz-row" /></li>
            ))}</ul>
          ) : <EmptyState tool="quiz" title={t("empty.quizTitle")} action={make("quiz", t("empty.quizAction"))}>{t("empty.quizBody")}</EmptyState>)}

          {tab === "tests" && (tests.length ? (
            <ul className="vx-stagger grid gap-3">{tests.map((q) => (
              <li key={q.id}><ToolCard tool="test" title={q.title} href={studyHref(`test:${q.id}`)}
                meta={[t("questionsCount", { count: q.questionCount }), q.timeLimitSec ? t("minutes", { count: Math.round(q.timeLimitSec / 60) }) : t("untimed"), q.examFormat].filter(Boolean).join(" · ")} testid="test-row" /></li>
            ))}</ul>
          ) : <EmptyState tool="test" title={t("empty.testTitle")} action={make("test", t("empty.testAction"))}>{t("empty.testBody")}</EmptyState>)}

          {tab === "plan" && (s.plans.length ? (
            <ul className="vx-stagger grid gap-3">{s.plans.map((p) => {
              const done = p.items.filter((i) => i.done).length;
              return (
                <li key={p.id}>
                  <ToolCard tool="plan" title={p.title} href={studyHref(`plan:${p.id}`)} meta={[t("sessionsDone", { done, total: p.items.length }), examLabel(p.examAt)].filter(Boolean).join(" · ")}>
                    <ProgressBar value={p.items.length ? done / p.items.length : 0} className="mt-3" label={t("planProgress")} />
                  </ToolCard>
                </li>
              );
            })}</ul>
          ) : <EmptyState tool="plan" title={t("empty.planTitle")} action={make("plan", t("empty.planAction"))}>{t("empty.planBody")}</EmptyState>)}

          {tab === "chat" && <ChatTab id={id} title={s.title} />}
        </div>

        <Sources set={s} onChange={set.reload} />
      </div>
    </LearnPage>
  );
}

/** Loading: the header, the tab row and three cards, in the places the real ones land. */
function SetSkeleton() {
  const t = useT("app.learn.ui");
  return (
    <div aria-busy="true" aria-label={t("loading")}>
      <div className="mb-8 flex items-start gap-3">
        <Skeleton className="size-11 rounded-xl" />
        <div className="grid flex-1 gap-2.5 pt-1"><Skeleton className="h-7 w-2/5" /><Skeleton className="h-4 w-3/5" /></div>
      </div>
      <div className="mb-6 flex gap-2">{["w-20", "w-28", "w-24", "w-20"].map((w, i) => <Skeleton key={i} className={cx("h-8 rounded-full", w)} />)}</div>
      <LoadingRows rows={3} />
    </div>
  );
}

/** "Chat" tab: three ways to study the set with Vixi, each opens the chat with its prompt. */
function ChatTab({ id, title }: { id: string; title: string }) {
  const t = useT("app.learn.sets.chat");
  const ideas = [
    { mode: "explain" as const, label: t("explain"), q: t("explainPrompt", { title }) },
    { mode: "socratic" as const, label: t("socratic"), q: t("socraticPrompt", { title }) },
    { mode: "cram" as const, label: t("cram"), q: t("cramPrompt", { title }) },
  ];
  return (
    <div data-testid="set-chat">
      <p className="px-1 text-fs-15 font-semibold">{t("title")}</p>
      <p className="mt-1 px-1 text-sm text-muted">{t("body")}</p>
      <div className="group mt-4">
        {ideas.map((i) => (
          <Link key={i.mode} href={chatHref({ q: i.q, set: id, mode: i.mode })} className="group-row" data-mode={i.mode}>
            <span className="min-w-0 flex-1">
              <span className="group-title block">{i.label}</span>
              <span className="group-detail line-clamp-2 block">{i.q}</span>
            </span>
            <LearnGlyph name="next" className="size-4 shrink-0 text-faint-text rtl:-scale-x-100" />
          </Link>
        ))}
      </div>
    </div>
  );
}

const SOURCE_GLYPH: Record<StudySource["kind"], string> = { file: "notes", url: "link", youtube: "youtube", topic: "type", class_material: "book", capture: "camera" };

function Sources({ set, onChange }: { set: StudySetDetail; onChange: () => void }) {
  const t = useT("app.learn.sets.sources");
  const tc = useT("app.common");
  const edu = useEdu();
  const { client, toast } = useApp();
  const [adding, setAdding] = useState<"link" | "topic" | null>(null);
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const addFiles = async (files: File[]) => {
    setBusy(true);
    try {
      for (const f of files) {
        const info = await client.uploadFile({ name: f.name, size: f.size, mime: f.type || undefined, data: f });
        await edu.addSource(set.id, { kind: "file", ref: info.id, title: info.name });
      }
      toast(t("added", { count: files.length }), "success");
      onChange();
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(false); }
  };
  const addCaptured = async (items: CaptureItem[]) => {
    for (const [i, it] of items.entries()) await edu.addSource(set.id, { kind: "capture", ref: it.blob, title: t("photoN", { n: i + 1 }) });
    toast(t("photosAdded", { count: items.length }), "success");
    onChange();
  };
  const remove = async (src: StudySource) => {
    try { await edu.deleteSource(set.id, src.id); onChange(); } catch (e) { toast(errorMessage(e), "error"); }
  };
  const items: MenuItem[] = [
    { key: "files", label: t("upload"), glyph: "upload", onSelect: () => picker.current?.click() },
    { key: "link", label: t("addLink"), hint: t("addLinkHint"), glyph: "link", onSelect: () => setAdding("link") },
    { key: "topic", label: t("addTopic"), glyph: "type", onSelect: () => setAdding("topic") },
    { key: "camera", label: t("camera"), hint: t("cameraHint"), tool: "capture", onSelect: () => setCamera(true) },
  ];
  return (
    <aside aria-label={t("title")} className="lg:sticky lg:top-4 lg:self-start" data-testid="sources">
      <div className="page-section-head">
        <h2 className="section-title">{t("title")}</h2>
        <Menu label={t("addSource")} items={items} buttonClassName="btn btn-ghost btn-sm" testid="add-source">
          {busy ? <Spinner className="size-3.5" /> : <LearnGlyph name="plus" className="size-4" />}{tc("add")}
        </Menu>
      </div>
      <input ref={picker} type="file" multiple hidden onChange={(e) => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      {set.sources.length ? (
        <ul className="group">
          {set.sources.map((src) => (
            <li key={src.id} className="group-row !gap-2.5 !ps-3 !pe-2" data-testid="source-row">
              <span className="tile tile-sm text-muted" aria-hidden><LearnGlyph name={SOURCE_GLYPH[src.kind] ?? "notes"} /></span>
              <span className="min-w-0 flex-1">
                <span className="group-title block truncate">{src.title}</span>
                <span className={cx("group-detail block truncate", src.status === "error" && "!text-danger-text")}>{src.status === "pending" ? t("reading") : src.status === "error" ? (src.error ?? t("couldntRead")) : src.pages ? t("pages", { count: src.pages }) : t(`kind.${src.kind}`)}</span>
              </span>
              {src.status === "pending" && <Spinner className="size-3.5 text-muted" />}
              {src.status === "error" && <StatusChip tone="danger">{t("error")}</StatusChip>}
              <button type="button" onClick={() => void remove(src)} aria-label={t("remove", { title: src.title })} title={t("remove", { title: src.title })} className="icon-btn icon-btn-sm">
                <LearnGlyph name="x" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty card !py-8">
          <span className="tile tile-lg" aria-hidden><LearnGlyph name="upload" /></span>
          <p className="empty-text">{t("empty")}</p>
        </div>
      )}
      <AddSourceModal mode={adding} setId={set.id} onClose={() => setAdding(null)} onAdded={onChange} />
      <CaptureSheet open={camera} onClose={() => setCamera(false)} target={{ kind: "study_set", id: set.id }}
        description={t("captureDescription", { title: set.title })} onDone={addCaptured} doneLabel={tc("add")} />
    </aside>
  );
}

function AddSourceModal({ mode, setId, onClose, onAdded }: { mode: "link" | "topic" | null; setId: string; onClose: () => void; onAdded: () => void }) {
  const t = useT("app.learn.sets.addModal");
  const tc = useT("app.common");
  const edu = useEdu();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = useMemo(() => (mode === "link" ? normalizeUrl(text) : null), [mode, text]);
  const ok = mode === "link" ? !!link : text.trim().length > 2;
  const save = async () => {
    if (!ok || busy) return;
    setBusy(true); setError(null);
    try {
      if (mode === "link" && link) await edu.addSource(setId, { kind: isYouTube(link) ? "youtube" : "url", ref: link, title: link.replace(/^https?:\/\/(www\.)?/, "").slice(0, 120) });
      else await edu.addSource(setId, { kind: "topic", ref: text.trim(), title: text.trim().slice(0, 120) });
      setText(""); onAdded(); onClose();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open={!!mode} onClose={onClose} title={mode === "link" ? t("linkTitle") : t("topicTitle")} size="sm"
      footer={<><button type="button" className="btn btn-ghost" onClick={onClose}>{tc("cancel")}</button><button type="button" className="btn btn-primary" disabled={!ok || busy} onClick={() => void save()}>{busy && <Spinner className="size-3.5" />}{tc("add")}</button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label htmlFor="source-text" className="label">{mode === "link" ? t("linkLabel") : t("topicLabel")}</label>
        <input id="source-text" className="input" autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={mode === "link" ? "https://…" : t("topicPlaceholder")} />
        {error && <div className="mt-3"><ErrorBox>{error}</ErrorBox></div>}
      </form>
    </Modal>
  );
}
