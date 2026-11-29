"use client";
// The focused study overlay over chat: /app?study=<target> (target.ts) opens a review session, the quiz / test player,
// the notes reader, a plan or a study set on top of the open conversation. Closing (×, Esc, the backdrop) drops the
// param with router.replace, so the same chat is still there. Desktop: a large panel; phone: a full-screen sheet.
// /app?grade=<assignmentId> is the grading overlay (a personal batch, or a class assignment): teach/batch.tsx.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "../../i18n/provider";
import { ReviewSession } from "../cards/review";
import { DeckPage } from "../cards/deck-page";
import { QuizPlayer } from "../quiz/player";
import { NotesView } from "../notes/notes-view";
import { PlanView } from "../plan/plan-view";
import { PlanCalendar } from "../plan/calendar";
import { SetPage } from "../sets/set-page";
import { BatchGrading } from "../teach/batch";
import { LearnGlyph, ToolTile, toolOfKind } from "../ui";
import { StudyCloseContext, StudyTitleContext } from "./context";
import { formatStudy, parseStudy, type StudyTarget } from "./target";
import { useBackClose } from "../../../lib/back-stack";


const TOOL_KIND: Record<StudyTarget["kind"], string> = { review: "deck", deck: "deck", quiz: "quiz", test: "test", notes: "notes", plan: "plan", set: "set" };

/** Renders the overlay for `?study=` / `?grade=` (nothing when neither is set or the value is malformed). */
export function StudyOverlayHost({ study, grade, onClose }: { study: string | null; grade: string | null; onClose: () => void }) {
  const tr = useT("app.learn.overlay");
  const t = parseStudy(study);
  if (t) {
    return (
      <Overlay title={tr(`titles.${t.kind}`)} kind={TOOL_KIND[t.kind]} onClose={onClose} testValue={formatStudy(t)}>
        <StudyContent key={formatStudy(t)} t={t} />
      </Overlay>
    );
  }
  if (grade && /^[\w-]{1,80}$/.test(grade)) {
    return <Overlay title={tr("titles.grading")} kind="assignment" wide onClose={onClose} testValue={`grade:${grade}`}><BatchGrading key={grade} id={grade} /></Overlay>;
  }
  return null;
}

function StudyContent({ t }: { t: StudyTarget }) {
  switch (t.kind) {
    case "review": return <ReviewSession />;
    case "deck": return t.sub === "cards" ? <DeckPage id={t.id} /> : <ReviewSession deckId={t.id} />;
    case "quiz": return <QuizPlayer id={t.id} />;
    case "test": return <QuizPlayer id={t.id} test />;
    case "notes": return <NotesView id={t.id} />;
    case "plan": return t.sub === "calendar" ? <PlanCalendar id={t.id} /> : <PlanView id={t.id} />;
    case "set": return t.sub === "review" ? <ReviewSession setId={t.id} /> : <SetPage id={t.id} tab={t.sub} />;
  }
}

const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

function Overlay({ title, kind, onClose, testValue, children, wide = false }: { title: string; kind: string; onClose: () => void; testValue: string; children: ReactNode; wide?: boolean }) {
  const t = useT("app.learn.overlay");
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Focus moves into the panel on open and back to where it was on close.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    return () => { if (before?.isConnected) before.focus({ preventScroll: true }); };
  }, []);
  useBackClose(true, () => closeRef.current());
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const p = panel.current;
      if (!p) return;
      // A dialog or menu opened from inside the overlay handles its own keys first.
      if (document.querySelector("dialog[open]") || p.querySelector("[aria-haspopup][aria-expanded='true']")) return;
      if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); closeRef.current(); return; }
      if (e.key !== "Tab") return;
      const els = Array.from(p.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!els.length) { e.preventDefault(); p.focus(); return; }
      const first = els[0]!, last = els[els.length - 1]!;
      const inside = p.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || document.activeElement === p || !inside)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const [own, setOwn] = useState<string | null>(null);
  return (
    <StudyCloseContext.Provider value={onClose}><StudyTitleContext.Provider value={setOwn}>
      <div className="lr-overlay" data-testid="study-overlay" data-study={testValue}>
        <button type="button" aria-hidden tabIndex={-1} className="lr-overlay-scrim" onClick={onClose} />
        <div ref={panel} role="dialog" aria-modal="true" aria-label={own ?? title} tabIndex={-1} className="lr-sheet" data-wide={wide || undefined}>
          <header className="lr-sheet-head">
            <ToolTile tool={toolOfKind(kind)} size="sm" />
            <p className="lr-sheet-title truncate" data-testid="study-overlay-title">{own ?? title}</p>
            <button type="button" onClick={onClose} className="icon-btn icon-btn-lg" aria-label={t("closeLabel")} title={t("escToClose")} data-testid="study-overlay-close">
              <LearnGlyph name="x" />
            </button>
          </header>
          <div className="lr-sheet-body">{children}</div>
        </div>
      </div>
    </StudyTitleContext.Provider></StudyCloseContext.Provider>
  );
}
