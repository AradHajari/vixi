"use client";
// Notes (study overlay ?study=notes:<id>): markdown with LaTeX, citations to the set's sources, edit, export, turn into cards.
import { ChatLink as Link } from "../overlay/link";
import { studyHref } from "../overlay/target";
import { useState } from "react";
import type { Notes, StudySetDetail } from "@hermes/protocol";
import { Skeleton, SkeletonText, Spinner } from "../../ui";
import { useT } from "../../i18n/provider";
import { useApp } from "../../app/app-root";
import { errorMessage } from "../../../lib/hermes";
import { chatHref } from "../lib";
import { EmptyState, LearnGlyph, LearnHeader, LearnPage, LoadState, Markdown, Menu, useRelDay, useEdu, useLoad, type MenuItem } from "../ui";

export function NotesView({ id }: { id: string }) {
  const t = useT("app.learn.notes");
  const cm = useT("app.common");
  const relDay = useRelDay();
  const edu = useEdu();
  const { toast } = useApp();
  const notes = useLoad<Notes>(`notes:${id}`, () => edu.notes(id));
  const n = notes.data;
  const set = useLoad<StudySetDetail | null>(n ? `set:${n.setId}` : null, () => edu.set(n!.setId).catch(() => null));
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const sourceTitle = (sid: string) => set.data?.sources.find((s) => s.id === sid)?.title ?? t("source");

  const save = async () => {
    if (editing === null || !n) return;
    setSaving(true);
    try { notes.setData(await edu.updateNotes(n.id, { bodyMd: editing })); setEditing(null); toast(t("saved"), "success"); }
    catch (e) { toast(errorMessage(e), "error"); } finally { setSaving(false); }
  };

  if (notes.error && !n) return <LearnPage><LoadState error={notes.error} status={notes.status} onRetry={notes.reload} /></LearnPage>;
  if (!n) return <LearnPage><ReaderSkeleton /></LearnPage>;
  const title = set.data?.title ?? t("studySet");
  const more: MenuItem[] = [
    { key: "cards", label: t("makeCards"), tool: "cards", href: chatHref({ q: t("cardsPrompt", { title: n.title }), set: n.setId }) },
    { key: "quiz", label: t("quizMe"), tool: "quiz", href: chatHref({ q: t("quizPrompt", { title: n.title }), set: n.setId }) },
    { key: "pdf", label: t("exportPdf"), glyph: "printer", href: `/app/learn/print/notes/${n.id}` },
    { key: "edit", label: cm("edit"), glyph: "edit", onSelect: () => setEditing(n.bodyMd) },
  ];
  const subtitle = t("subtitle", { depth: t(`depth.${n.depth}`), when: relDay(n.updatedAt).toLowerCase() });

  // Editing is a form: the text fills the sheet and Cancel / Save stay pinned at the bottom (full width on phones).
  if (editing !== null) {
    return (
      <div className="lr-session vx-fade" data-testid="notes-view">
        <div className="lr-session-main">
          <div>
            <h1 className="page-title">{n.title}</h1>
            <label htmlFor="notes-md" className="field-help mb-3">{t("editorLabel")}</label>
            <textarea id="notes-md" className="textarea min-h-[40vh] flex-1 resize-none font-mono md:text-fs-13" value={editing} onChange={(e) => setEditing(e.target.value)} />
          </div>
        </div>
        <div className="lr-session-bar">
          <div className="lr-session-bar-row">
            <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)} disabled={saving}>{cm("cancel")}</button>
            <button type="button" className="btn btn-primary lr-grow" onClick={() => void save()} disabled={saving}>{saving && <Spinner className="size-3.5" />}{cm("save")}</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <LearnPage width="narrow" testid="notes-view">
      <LearnHeader back={{ href: studyHref(`set:${n.setId}:notes`), label: title }} tool="notes" title={n.title} subtitle={subtitle}
        actions={(
          <>
            <Link href={chatHref({ q: t("explainPrompt", { title: n.title }), set: n.setId, mode: "explain" })} className="btn btn-secondary"><LearnGlyph name="tutor" className="size-4" />{t("askVixi")}</Link>
            <Menu label={t("notesActions")} items={more} buttonClassName="icon-btn icon-btn-lg" buttonLabel={t("moreActions")} testid="notes-more"><LearnGlyph name="more" /></Menu>
          </>
        )} />
      {n.bodyMd.trim() ? (
        <article className="vx-fade text-fs-15 [&_.prose-hermes]:text-fs-15 [&_.prose-hermes_h1]:text-2xl [&_.prose-hermes_h2]:mt-8 [&_.prose-hermes_h2]:text-xl" data-testid="notes-body">
          <Markdown text={n.bodyMd} />
        </article>
      ) : (
        <div data-testid="notes-body">
          <EmptyState tool="notes" title={n.title} action={<button type="button" className="btn btn-secondary" onClick={() => setEditing(n.bodyMd)}><LearnGlyph name="edit" className="size-4" />{cm("edit")}</button>} />
        </div>
      )}
      {n.citations.length > 0 && (
        <section aria-label={t("sources")} data-testid="citations">
          <h2 className="section-title">{t("sources")}</h2>
          <ol className="group">
            {n.citations.map((c, i) => (
              <li key={i} className="group-row !items-start">
                <span className="tile tile-sm text-xs font-semibold tabular-nums text-muted" aria-hidden>{i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="group-title">{sourceTitle(c.sourceId)}</span>{c.page ? <span className="text-muted">{t("page", { page: c.page })}</span> : null}
                  {c.quote && <span className="group-detail mt-0.5 block">“{c.quote}”</span>}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </LearnPage>
  );
}

/** Loading: a title, a line of meta and paragraphs of text. */
function ReaderSkeleton() {
  const t = useT("app.learn.ui");
  return (
    <div aria-busy="true" aria-label={t("loading")}>
      <div className="mb-8 grid gap-2.5"><Skeleton className="h-7 w-1/2" /><Skeleton className="h-4 w-1/3" /></div>
      <SkeletonText lines={4} />
      <Skeleton className="mb-4 mt-10 h-5 w-2/5" />
      <SkeletonText lines={5} />
    </div>
  );
}
