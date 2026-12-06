"use client";
// Deck (study overlay ?study=deck:<id>:cards): cards with their schedule, edit / reorder, import from Quizlet / Anki / CSV, export.
import { ChatLink as Link } from "../overlay/link";
import { studyHref } from "../overlay/target";
import { useMemo, useState } from "react";
import type { CardInput, DeckDetail } from "@hermes/protocol";
import { importCards, isDue, stateFor, type ImportFormat } from "@hermes/client/edu";
import { ErrorBox, Modal, Skeleton, Spinner, cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { useApp } from "../../app/app-root";
import { errorMessage } from "../../../lib/hermes";
import { chatHref, dueState } from "../lib";
import { EmptyState, LearnGlyph, LearnHeader, LearnPage, LoadState, Markdown, Menu, StatusChip, useEdu, useLoad, type MenuItem } from "../ui";
import { faces } from "./flip-card";

type Draft = CardInput & { id?: string; key: string; suspended?: boolean };
let draftSeq = 0;

export function DeckPage({ id }: { id: string }) {
  const t = useT("app.learn.cards.deck");
  const c = useT("app.learn.ui.count");
  const cm = useT("app.common");
  const edu = useEdu();
  const { toast } = useApp();
  const deck = useLoad<DeckDetail>(`deck:${id}`, () => edu.deck(id));
  const d = deck.data;
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const now = Date.now();
  const due = d ? d.cards.filter((c) => !c.suspended && isDue(stateFor(d, c.id), new Date(now))).length : 0;

  const startEdit = () => setDrafts(d!.cards.map((c) => ({ id: c.id, key: c.id, kind: c.kind, front_md: c.front_md, back_md: c.back_md, tags: c.tags, choices: c.choices, source: c.source, suspended: c.suspended })));
  const save = async () => {
    if (!drafts) return;
    setSaving(true);
    try {
      const cards = drafts.filter((x) => x.front_md.trim() || x.back_md.trim()).map(({ key: _k, ...c }) => c);
      await edu.putCards(id, cards);
      await deck.reload();
      setDrafts(null);
      toast(t("saved"), "success");
    } catch (e) { toast(errorMessage(e), "error"); } finally { setSaving(false); }
  };
  const download = async (format: "anki" | "csv") => {
    try {
      const text = await edu.exportText("deck", id, format);
      const blob = new Blob([text], { type: format === "csv" ? "text/csv" : "text/tab-separated-values" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${(d?.title ?? "deck").replace(/[^\w .-]+/g, "_")}${format === "csv" ? ".csv" : " (Anki).txt"}`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
    } catch (e) { toast(errorMessage(e), "error"); }
  };

  if (deck.error && !d) return <LearnPage><LoadState error={deck.error} status={deck.status} onRetry={deck.reload} /></LearnPage>;
  if (!d) return <LearnPage><DeckSkeleton /></LearnPage>;

  const more: MenuItem[] = [
    { key: "edit", label: t("editCards"), glyph: "edit", onSelect: startEdit },
    { key: "import", label: t("importCards"), hint: t("importHint"), glyph: "upload", onSelect: () => setImporting(true) },
    { key: "anki", label: t("exportAnki"), hint: t("exportAnkiHint"), glyph: "download", onSelect: () => void download("anki") },
    { key: "csv", label: t("exportCsv"), glyph: "download", onSelect: () => void download("csv") },
    { key: "pdf", label: t("printPdf"), glyph: "printer", href: `/app/learn/print/deck/${id}` },
    { key: "more", label: t("moreWithVixi"), tool: "cards", href: chatHref({ q: t("morePrompt", { title: d.title }), set: d.setId }) },
  ];
  const back = d.setId ? { href: studyHref(`set:${d.setId}:cards`), label: t("studySet") } : undefined;

  // Editing is a form: the cards scroll and Cancel / Save stay pinned at the bottom (full width on phones).
  if (drafts) {
    return (
      <div className="lr-session vx-fade" data-testid="deck-page">
        <div className="lr-session-main">
          <div>
            <h1 className="page-title">{d.title}</h1>
            <p className="page-lead mb-6">{t("editCards")} · {c("card", { count: drafts.length })}</p>
            <Editor drafts={drafts} setDrafts={setDrafts} />
          </div>
        </div>
        <div className="lr-session-bar">
          <div className="lr-session-bar-row">
            <button type="button" className="btn btn-ghost" onClick={() => setDrafts(null)} disabled={saving}>{cm("cancel")}</button>
            <button type="button" className="btn btn-primary lr-grow" onClick={() => void save()} disabled={saving} data-testid="save-deck">{saving && <Spinner className="size-3.5" />}{cm("save")}</button>
          </div>
        </div>
      </div>
    );
  }

  const empty = d.cards.length === 0;
  return (
    <LearnPage testid="deck-page">
      <LearnHeader back={back}
        tool="cards" title={d.title} subtitle={[c("card", { count: d.cards.length }), due ? t("dueNow", { due }) : t("nothingDue"), d.description].filter(Boolean).join(" · ")}
        actions={(
          <>
            <Link href={studyHref(`deck:${id}`)} className={cx("btn max-sm:flex-1", empty ? "btn-secondary" : "btn-primary")} data-testid="study-now">
              <LearnGlyph name="cards" className="size-4" />{due ? t("studyNow", { due }) : t("studyAhead")}
            </Link>
            <Menu label={t("deckActions")} items={more} buttonClassName="icon-btn icon-btn-lg" buttonLabel={t("moreActions")} testid="deck-more"><LearnGlyph name="more" /></Menu>
          </>
        )} />

      {empty ? (
        <EmptyState tool="cards" title={t("empty")} action={(
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setImporting(true)}>{t("importCards")}</button>
            <button type="button" className="btn btn-primary" onClick={() => { setDrafts([{ key: `n${++draftSeq}`, kind: "basic", front_md: "", back_md: "" }]); }}>{t("writeCards")}</button>
          </>
        )} />
      ) : (
        <ul className="group vx-fade" data-testid="card-list">
          {d.cards.map((c, i) => {
            const st = dueState(stateFor(d, c.id), now);
            const f = faces(c);
            return (
              <li key={c.id} className="group-row !items-start !py-3.5" data-testid="card-row">
                <span className="w-6 shrink-0 pt-0.5 text-xs tabular-nums text-faint-text max-sm:hidden">{i + 1}</span>
                <div className="grid min-w-0 flex-1 gap-x-6 gap-y-1 sm:grid-cols-[1fr_1.4fr]">
                  <div className="min-w-0 text-fs-15 font-medium"><Markdown text={f.front} className="prose-hermes !text-fs-15 [&_p]:my-0" /></div>
                  <div className="min-w-0 text-sm text-muted"><Markdown text={f.back} className="prose-hermes !text-sm [&_p]:my-0" /></div>
                </div>
                {c.suspended ? <StatusChip tone="neutral">{t("suspended")}</StatusChip>
                  : <StatusChip tone={st.tone === "due" ? "warn" : st.tone === "new" ? "info" : "neutral"}>{st.tone === "new" ? t("stateNew") : st.tone === "due" ? t("stateDue") : t("stateLater", { interval: st.interval })}</StatusChip>}
              </li>
            );
          })}
        </ul>
      )}
      <ImportModal open={importing} deckId={id} onClose={() => setImporting(false)} onDone={(n) => { void deck.reload(); toast(t("imported", { count: n }), "success"); }} />
    </LearnPage>
  );
}

/** Loading: the title block and rows the height of a card row. */
function DeckSkeleton() {
  const t = useT("app.learn.ui");
  return (
    <div aria-busy="true" aria-label={t("loading")}>
      <div className="mb-8 grid gap-2.5"><Skeleton className="h-7 w-2/5" /><Skeleton className="h-4 w-1/3" /></div>
      <div className="group">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="group-row"><Skeleton className="h-3.5 w-1/3" /><Skeleton className="h-3.5 flex-1" /><Skeleton className="h-5 w-12 rounded-full" /></div>
        ))}
      </div>
    </div>
  );
}

function Editor({ drafts, setDrafts }: { drafts: Draft[]; setDrafts: (f: (d: Draft[] | null) => Draft[] | null) => void }) {
  const t = useT("app.learn.cards.deck");
  const patch = (key: string, p: Partial<Draft>) => setDrafts((l) => l!.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const move = (i: number, dir: -1 | 1) => setDrafts((l) => {
    const next = [...l!];
    const j = i + dir;
    if (j < 0 || j >= next.length) return next;
    [next[i], next[j]] = [next[j]!, next[i]!];
    return next;
  });
  return (
    <div data-testid="deck-editor">
      <ol className="grid gap-3">
        {drafts.map((c, i) => (
          <li key={c.key} className="card vx-rise p-3 ps-4" data-testid="card-draft">
            <div className="mb-1 flex items-center gap-1">
              <span className="flex-1 text-fs-13 font-medium tabular-nums text-muted">{i + 1}</span>
              <button type="button" className="icon-btn icon-btn-sm" aria-label={t("moveUp", { n: i + 1 })} title={t("moveUp", { n: i + 1 })} disabled={i === 0} onClick={() => move(i, -1)}><LearnGlyph name="up" /></button>
              <button type="button" className="icon-btn icon-btn-sm" aria-label={t("moveDown", { n: i + 1 })} title={t("moveDown", { n: i + 1 })} disabled={i === drafts.length - 1} onClick={() => move(i, 1)}><LearnGlyph name="down" /></button>
              <button type="button" className="icon-btn icon-btn-sm hover:!text-danger-text" aria-label={t("deleteCard", { n: i + 1 })} title={t("deleteCard", { n: i + 1 })} onClick={() => setDrafts((l) => l!.filter((x) => x.key !== c.key))}>
                <LearnGlyph name="trash" />
              </button>
            </div>
            <div className="grid gap-3 pe-1 pb-1 sm:grid-cols-2">
              <label className="block">
                <span className="label">{t("front")}</span>
                <textarea className="textarea min-h-20 resize-y" value={c.front_md} onChange={(e) => patch(c.key, { front_md: e.target.value })} aria-label={t("cardFront", { n: i + 1 })} />
              </label>
              <label className="block">
                <span className="label">{t("back")}</span>
                <textarea className="textarea min-h-20 resize-y" value={c.back_md} onChange={(e) => patch(c.key, { back_md: e.target.value })} aria-label={t("cardBack", { n: i + 1 })} />
              </label>
            </div>
          </li>
        ))}
      </ol>
      <button type="button" className="btn btn-secondary mt-3 max-sm:w-full" onClick={() => setDrafts((l) => [...l!, { key: `n${++draftSeq}`, kind: "basic", front_md: "", back_md: "" }])} data-testid="add-card">
        <LearnGlyph name="plus" className="size-4" />{t("addCard")}
      </button>
      <p className="field-help">{t.rich("editorHint", { code: <code className="rounded-md bg-[var(--hover)] px-1 font-mono text-xs">{"{{c1::answer}}"}</code> })}</p>
    </div>
  );
}

const FORMATS: Array<{ k: ImportFormat; label: string }> = [
  { k: "quizlet", label: "Quizlet" },
  { k: "anki", label: "Anki" },
  { k: "csv", label: "CSV" },
];

function ImportModal({ open, deckId, onClose, onDone }: { open: boolean; deckId: string; onClose: () => void; onDone: (added: number) => void }) {
  const t = useT("app.learn.cards.deck.import");
  const cm = useT("app.common");
  const edu = useEdu();
  const [format, setFormat] = useState<ImportFormat>("quizlet");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useMemo(() => (text.trim() ? importCards(format, text) : null), [format, text]);
  const go = async () => {
    if (!preview?.cards.length || busy) return;
    setBusy(true); setError(null);
    try { const r = await edu.importCards(deckId, { format, text }); setText(""); onClose(); onDone(r.added); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={t("title")} size="lg"
      footer={<><button type="button" className="btn btn-ghost" onClick={onClose}>{cm("cancel")}</button>
        <button type="button" className="btn btn-primary" disabled={!preview?.cards.length || busy} onClick={() => void go()} data-testid="import-submit">
          {busy && <Spinner className="size-3.5" />}{preview?.cards.length ? t("submitCount", { count: preview.cards.length }) : t("submit")}
        </button></>}>
      <div data-testid="import-modal">
        <div role="radiogroup" aria-label={t("format")} className="seg seg-hug max-sm:!grid max-sm:!w-full" style={{ ["--n" as string]: FORMATS.length, ["--i" as string]: Math.max(0, FORMATS.findIndex((f) => f.k === format)) }}>
          <span aria-hidden className="seg-thumb" />
          {FORMATS.map((f) => (
            <button key={f.k} type="button" role="radio" aria-checked={format === f.k} onClick={() => setFormat(f.k)} className="seg-opt">{f.label}</button>
          ))}
        </div>
        <p key={format} className="field-help vx-fade mb-3">{t(`hint.${format}`)}</p>
        <label htmlFor="import-text" className="sr-only">{t("cardsToImport")}</label>
        <textarea id="import-text" className="textarea min-h-48 resize-y font-mono md:text-fs-13" value={text} onChange={(e) => setText(e.target.value)}
          placeholder={t(format === "csv" ? "placeholderCsv" : "placeholderTabs")} />
        <p className="field-help min-h-[18px]" data-testid={preview ? "import-preview" : undefined}>
          {preview && <>
            {preview.cards.length ? t("found", { count: preview.cards.length }) : t("noneFound")}{preview.skipped ? ` · ${t("skipped", { count: preview.skipped })}` : ""}
            {preview.warnings[0] ? ` · ${preview.warnings[0]}` : ""}
          </>}
        </p>
        {error && <div className="mt-3"><ErrorBox>{error}</ErrorBox></div>}
      </div>
    </Modal>
  );
}
