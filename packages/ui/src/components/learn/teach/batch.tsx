"use client";
// Personal grading batches (contract §2.9) in chat: the exports / pass back actions shared by the chat results card
// and the grading overlay (/app?grade=<id>), and the overlay itself: the grader (grid, by question with page pins,
// approve / edit, regrade with Vixi, rubric edits) over chat, with no class context. A class assignment (the legacy
// `assignment` card) opens the same overlay, with its class when the caller can read it.
import { useCallback, useState } from "react";
import type { Assignment, BatchPassbackResult, BatchSummary, EduClass, LmsProvider } from "@hermes/protocol";
import { errorMessage } from "../../../lib/hermes";
import { Spinner, cx } from "../../ui";
import { useApp } from "../../app/app-root";
import { useT } from "../../i18n/provider";
import { LearnGlyph, LearnPage, LoadState, ProgressBar, pill, useEdu, useLoad } from "../ui";
import { exportName, passbackLine, providerName } from "./batch-logic";
import type { AssignmentCtx } from "./ctx";
import { GradeView } from "./grading";
import { downloadText } from "./kit";

function downloadBlob(name: string, blob: Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

/** Export CSV, Feedback PDFs, Pass back: downloads go through the signed-in client (bearer token). */
export function useBatchExports(a: Pick<Assignment, "id" | "title">) {
  const t = useT("app.learn.teach.batch");
  const edu = useEdu();
  const { toast } = useApp();
  const [busy, setBusy] = useState<"csv" | "pdf" | "passback" | null>(null);
  const [result, setResult] = useState<BatchPassbackResult | null>(null);
  const csv = useCallback(async () => {
    setBusy("csv");
    try { downloadText(exportName(a.title, "grades.csv"), await edu.gradesCsv(a.id), "text/csv"); } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }, [a.id, a.title, edu, toast]);
  const pdf = useCallback(async (submissionId?: string, studentName?: string) => {
    setBusy("pdf");
    try {
      const res = await edu.feedbackPdf(submissionId ? { submissionId } : { assignmentId: a.id });
      downloadBlob(exportName(studentName ? `${a.title} ${studentName}` : a.title, "feedback.pdf"), await res.blob());
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }, [a.id, a.title, edu, toast]);
  const passback = useCallback(async (provider: LmsProvider) => {
    setBusy("passback");
    try {
      const r = await edu.passback(a.id);
      setResult(r);
      // The result shows next to the button; a toast only when some were not sent.
      if (r.failed.length) toast(passbackLine(r, provider, t), "info");
      return r;
    } catch (e) { toast(errorMessage(e), "error"); return null; } finally { setBusy(null); }
  }, [a.id, edu, toast, t]);
  return { busy, result, csv, pdf, passback, t };
}

/** The action row: Review (optional), Export CSV, Feedback PDFs, Pass back (imported from an LMS only). */
export function BatchActions({ a, lms, review, onPassedBack, size = "md", className }: {
  a: Pick<Assignment, "id" | "title">; lms?: BatchSummary["lms"] | null; review?: React.ReactNode; onPassedBack?: () => void;
  size?: "sm" | "md"; className?: string;
}) {
  const x = useBatchExports(a);
  const t = x.t;
  return (
    <div className={cx("contents", className)}>
      {review}
      <button type="button" className={pill("ghost", size)} onClick={() => void x.csv()} disabled={!!x.busy} data-testid="batch-export-csv">
        {x.busy === "csv" ? <Spinner className="size-4" /> : <LearnGlyph name="download" className="size-4" />}{t("exportCsv")}
      </button>
      <button type="button" className={pill("ghost", size)} onClick={() => void x.pdf()} disabled={!!x.busy} data-testid="batch-feedback-pdf">
        {x.busy === "pdf" ? <Spinner className="size-4" /> : <LearnGlyph name="doc" className="size-4" />}{t("feedbackPdfs")}
      </button>
      {lms && (
        <button type="button" className={pill("ghost", size)} disabled={!!x.busy} data-testid="batch-passback"
          onClick={async () => { if (await x.passback(lms.provider)) onPassedBack?.(); }}>
          {x.busy === "passback" ? <Spinner className="size-4" /> : <LearnGlyph name="upload" className="size-4" />}{t("passBackTo", { provider: providerName(lms.provider) })}
        </button>
      )}
      {x.result && lms && (
        <span className={cx("badge", x.result.failed.length ? "badge-warn" : "badge-success")} role="status" data-testid="batch-passback-result">{passbackLine(x.result, lms.provider, t)}</span>
      )}
    </div>
  );
}

/** The grading overlay's content (/app?grade=<assignmentId>). */
export function BatchGrading({ id }: { id: string }) {
  const t = useT("app.learn.teach.batch");
  const edu = useEdu();
  const data = useLoad<{ a: Assignment; cls: EduClass | null }>(`grade:${id}`, async () => {
    const a = await edu.assignment(id);
    const cls = a.classId ? await edu.class(a.classId).catch(() => null) : null;
    return { a, cls };
  });
  const [a, setA] = useState<Assignment | null>(null);
  const cur = a ?? data.data?.a ?? null;
  const rubric = useLoad(cur ? `rubric:${id}` : null, () => edu.rubric(id));
  const subs = useLoad(cur ? `submissions:${id}` : null, () => edu.submissions(id));
  const summary = useLoad<BatchSummary | null>(cur ? `batch-summary:${id}` : null, () => edu.batchSummary(id).catch(() => null));
  if (!cur || !data.data) return <LearnPage width="wide"><LoadState error={data.error} status={data.status} onRetry={data.reload} rows={4} /></LearnPage>;
  const ctx: AssignmentCtx = { a: cur, setA, cls: data.data.cls, rubric, subs, go: () => undefined };
  const list = subs.data ?? [];
  const approved = list.filter((s) => s.status === "reviewed" || s.status === "released" || s.status === "returned").length;
  const lms = summary.data?.lms ?? cur.lms ?? null;
  return (
    <LearnPage width="wide" testid="grade-overlay">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title" data-testid="grade-title">{cur.title}</h1>
          <p className="page-lead" data-testid="grade-progress">
            {lms ? t(list.length ? "progressFrom" : "emptyFrom", { approved, total: list.length, provider: providerName(lms.provider) }) : list.length ? t("progress", { approved, total: list.length }) : t("empty")}
          </p>
          {list.length > 0 && <ProgressBar value={approved / list.length} label={t("approved")} className="mt-4 max-w-xs" />}
        </div>
        <div className="page-head-actions"><BatchActions a={cur} lms={lms} onPassedBack={() => { void subs.reload(); void summary.reload(); }} /></div>
      </header>
      <GradeView ctx={ctx} />
    </LearnPage>
  );
}
