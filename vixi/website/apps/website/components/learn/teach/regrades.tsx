"use client";
// Regrade requests inbox: the student's note, a one-click "second look" from Vixi, and the teacher's decision.
import Link from "next/link";
import { useState } from "react";
import type { Assignment, RegradeRequest, Submission } from "@hermes/protocol";
import { relativeTime } from "@vixi/ui/lib/format";
import { errorMessage } from "@vixi/ui/lib/hermes";
import { Spinner } from "@vixi/ui/components/ui";
import { useApp } from "@vixi/ui/components/app/app-root";
import { assignmentHref } from "@vixi/ui/components/learn/teach/ctx";
import { fmtScore } from "@vixi/ui/components/learn/teach/grading-model";
import { EmptyState, LearnGlyph, LoadState, useEdu, useLoad, type Loaded } from "@vixi/ui/components/learn/ui";
import { Panel, Pill } from "@vixi/ui/components/learn/teach/kit";

export function RegradeInbox({ classId, assignment, subs, compact = false, onOpen, onChange }: {
  classId: string; assignment?: Assignment; subs?: Loaded<Submission[]>; compact?: boolean;
  onOpen?: (submissionId: string, questionId: string) => void; onChange?: () => void;
}) {
  const edu = useEdu();
  const list = useLoad(`regrades:${classId}`, () => edu.regradeRequests(classId));
  const all = (list.data ?? []).filter((r) => !assignment || r.assignmentId === assignment.id).sort((a, b) => (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) || b.createdAt.localeCompare(a.createdAt));
  const open = all.filter((r) => r.status === "open");

  if (compact) {
    if (!open.length) return null;
    return (
      <Panel title={<span className="flex items-center gap-2"><LearnGlyph name="flag" className="size-4 text-tool-grade" />{open.length} regrade request{open.length === 1 ? "" : "s"}</span>} tint="grade" description="Students asked you to take another look.">
        <ul className="divide-y divide-border">
          {open.slice(0, 4).map((r) => (
            <li key={r.id}>
              <Link href={`${assignmentHref(r.assignmentId, "regrades")}`} className="flex items-center gap-3 py-2.5 text-sm hover:text-text" data-testid="regrade-summary">
                <span className="font-medium">{r.studentName}</span>
                <span className="min-w-0 flex-1 truncate text-muted">“{r.message}”</span>
                <span className="shrink-0 text-xs text-faint">{relativeTime(r.createdAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Panel>
    );
  }
  if (!list.data) return <LoadState error={list.error} status={list.status} onRetry={list.reload} />;
  if (!all.length) return <EmptyState tool="grade" title="No regrade requests">After you release grades, students can ask for another look at a question. Requests land here.</EmptyState>;
  return (
    <ul className="space-y-3" data-testid="regrade-inbox">
      {all.map((r) => <RequestCard key={r.id} r={r} assignment={assignment} subs={subs} onOpen={onOpen} onResolved={(x) => { list.setData((xs) => (xs ?? []).map((y) => (y.id === x.id ? x : y))); onChange?.(); }} />)}
    </ul>
  );
}

function RequestCard({ r, assignment, subs, onOpen, onResolved }: { r: RegradeRequest; assignment?: Assignment; subs?: Loaded<Submission[]>; onOpen?: (s: string, q: string) => void; onResolved: (r: RegradeRequest) => void }) {
  const edu = useEdu();
  const { toast } = useApp();
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [second, setSecond] = useState<{ before: number | null; after: number | null } | null>(null);
  const q = assignment?.questions.find((x) => x.id === r.questionId);
  const grade = subs?.data?.find((s) => s.id === r.submissionId)?.grades?.find((g) => g.questionId === r.questionId);

  async function secondLook() {
    if (!grade) return;
    setBusy("ai");
    try { const g = await edu.regradeWithAi(grade.id); setSecond({ before: grade.score, after: g.score }); void subs?.reload(); } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }
  async function decide(status: "resolved" | "rejected") {
    setBusy(status);
    try { onResolved(await edu.resolveRegrade(r.id, { status, responseMd: response.trim() || undefined })); toast(status === "resolved" ? "Regrade resolved" : "Request declined", "success"); }
    catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }
  return (
    <li className="card p-4" data-testid="regrade-request">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{r.studentName}</span>
        {q && <Pill tone="neutral">Q{q.label}</Pill>}
        {grade && <span className="text-sm tabular-nums text-muted">{fmtScore(grade.score)} / {fmtScore(grade.max)}</span>}
        <span className="ml-auto text-xs text-faint">{relativeTime(r.createdAt)}</span>
        {r.status === "open" ? <Pill tone="grade">Open</Pill> : r.status === "resolved" ? <Pill tone="success">Resolved</Pill> : <Pill tone="faint">Declined</Pill>}
      </div>
      <blockquote className="mt-3 border-l-2 border-border-strong pl-3 text-sm text-muted">{r.message}</blockquote>
      {r.status !== "open" ? (r.responseMd && <p className="mt-3 text-sm"><span className="text-muted">You replied:</span> {r.responseMd}</p>) : (
        <div className="mt-4 space-y-3">
          {second && <p className="rounded-xl bg-accent-soft px-3 py-2 text-sm" role="status">Vixi’s second look: <b className="tabular-nums">{fmtScore(second.after)}</b> (was {fmtScore(second.before)}). It’s a draft; approve it in the grader if you agree.</p>}
          <label htmlFor={`resp-${r.id}`} className="sr-only">Reply to {r.studentName}</label>
          <textarea id={`resp-${r.id}`} className="input min-h-16 resize-y text-sm" placeholder="Reply to the student (optional)" value={response} onChange={(e) => setResponse(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            {onOpen && <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpen(r.submissionId, r.questionId)}><LearnGlyph name="grid" className="size-3.5" />Open in grader</button>}
            {grade && <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={secondLook}>{busy === "ai" ? <Spinner className="size-3" /> : <LearnGlyph name="sparkle" className="size-3.5 text-accent" />}Second look by Vixi</button>}
            <span className="flex-1" />
            <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => decide("rejected")}>Decline</button>
            <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => decide("resolved")}>{busy === "resolved" && <Spinner className="size-3" />}Resolve</button>
          </div>
        </div>
      )}
    </li>
  );
}
