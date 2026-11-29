"use client";
// Print/export page frame (contract §2.1 exports: pdf → web print view). On screen: a toolbar and a paper sheet;
// on paper (window.print → "Save as PDF"): only the sheet, in paper colours (app/globals.css @media print).
import { useEffect, type ReactNode } from "react";
import { cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { LearnGlyph } from "./glyphs";
import { pill } from "./primitives";

export function PrintView({ title, subtitle, children, toolbar, autoPrint = false, backHref, testid = "print-view" }: {
  title: string; subtitle?: ReactNode; children: ReactNode;
  /** Extra controls (e.g. the answer-key switch), screen only. */
  toolbar?: ReactNode;
  /** Opens the print dialog once the content is ready (e.g. "Export PDF" buttons pass ?print=1). */
  autoPrint?: boolean;
  backHref?: string;
  testid?: string;
}) {
  const t = useT("app.learn.ui.print");
  useEffect(() => {
    if (!autoPrint) return;
    // Let fonts and KaTeX settle first.
    const t = setTimeout(() => window.print(), 500);
    return () => clearTimeout(t);
  }, [autoPrint]);
  useEffect(() => { const prev = document.title; document.title = title; return () => { document.title = prev; }; }, [title]);
  return (
    <div className="min-h-dvh bg-surface-2 print:bg-white" data-testid={testid}>
      <div className="no-print sticky top-0 z-10 border-b border-border bg-surface/90 backdrop-blur">
        <div className="mx-auto flex max-w-[860px] flex-wrap items-center gap-2 px-4 py-2.5">
          {backHref ? (
            <a href={backHref} className={pill("ghost", "sm")}><LearnGlyph name="back" className="size-4" />{t("back")}</a>
          ) : (
            <button type="button" className={pill("ghost", "sm")} onClick={() => history.back()}><LearnGlyph name="back" className="size-4" />{t("back")}</button>
          )}
          <span className="min-w-0 flex-1 truncate text-sm text-muted"><span className="max-sm:hidden">{t("hint")}</span></span>
          {toolbar}
          <button type="button" className={pill("primary", "sm")} onClick={() => window.print()} data-testid="print-button">
            <LearnGlyph name="printer" className="size-4" />{t("button")}
          </button>
        </div>
      </div>
      <article className="mx-auto my-6 max-w-[860px] rounded-2xl border border-border bg-surface px-6 py-8 shadow-sm sm:px-12 sm:py-12 print:m-0 print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none">
        <header className="mb-8 border-b border-border pb-5">
          <p className="text-xs font-medium uppercase tracking-wide text-faint-text">Vixi AI</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight" data-testid="print-title">{title}</h1>
          {subtitle && <div className="mt-1 text-sm text-muted">{subtitle}</div>}
        </header>
        {children}
      </article>
    </div>
  );
}

/** Name / class / date boxes for printable quizzes and worksheets (the name box is what bulk-upload OCR reads). */
export function NameBox({ fields, className }: { fields?: string[]; className?: string }) {
  const t = useT("app.learn.ui.print");
  fields ??= [t("fieldName"), t("fieldClass"), t("fieldDate")];
  return (
    <div data-testid="name-box" className={cx("mb-8 grid gap-3 print-avoid-break", fields.length > 2 ? "sm:grid-cols-[2fr_1fr_1fr] print:grid-cols-[2fr_1fr_1fr]" : "sm:grid-cols-2 print:grid-cols-2", className)}>
      {fields.map((f) => (
        <div key={f} className="rounded-lg border-2 border-text/70 px-3 pb-6 pt-1.5">
          <span className="text-fs-11 font-semibold uppercase tracking-wider text-muted">{f}</span>
        </div>
      ))}
    </div>
  );
}

/** Lines to write an answer on. */
export function AnswerLines({ lines = 3 }: { lines?: number }) {
  return (
    <div className="mt-3 space-y-6 print-avoid-break" aria-hidden>
      {Array.from({ length: lines }, (_, i) => <div key={i} className="border-b border-dashed border-border-strong" />)}
    </div>
  );
}
