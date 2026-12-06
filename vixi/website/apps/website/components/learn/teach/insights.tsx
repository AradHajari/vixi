"use client";
// Class insights: per-question averages (one-hue bar chart), rubric-item hit rates, reteach priorities, at-risk
// students and "Make practice set". Chart follows the dataviz rules: single series → no legend, thin bars with a
// rounded data end, hairline grid, hover tooltip and a table view.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import type { ClassInsights, EduClass, RubricItem } from "@hermes/protocol";
import { errorMessage } from "@vixi/ui/lib/hermes";
import { Modal, Spinner, cx } from "@vixi/ui/components/ui";
import { useApp } from "@vixi/ui/components/app/app-root";
import { fmtScore } from "@vixi/ui/components/learn/teach/grading-model";
import { EmptyState, LearnGlyph, LoadState, useEdu, useLoad } from "@vixi/ui/components/learn/ui";
import { Panel, Segmented, StatTile } from "@vixi/ui/components/learn/teach/kit";
import { practicePrompt, tutiChatHref } from "./tuti";

interface Data { insights: ClassInsights; rubric: RubricItem[]; topics: Record<string, string> }

export function Insights({ cls }: { cls: EduClass }) {
  const edu = useEdu();
  const data = useLoad<Data>(`insights:${cls.id}`, async () => {
    const [insights, assignments] = await Promise.all([edu.insights(cls.id), edu.assignments(cls.id)]);
    const ids = [...new Set(insights.byQuestion.map((q) => q.assignmentId))];
    const rubric = (await Promise.all(ids.map((id) => edu.rubric(id).catch(() => [] as RubricItem[])))).flat();
    const topics = Object.fromEntries(assignments.flatMap((a) => a.questions.map((q) => [q.id, q.topic ?? ""])));
    return { insights, rubric, topics };
  });
  const [practice, setPractice] = useState<{ topics: string[]; students: string[] } | null>(null);
  if (!data.data) return <LoadState error={data.error} status={data.status} onRetry={data.reload} rows={4} />;
  const { insights: ins, rubric, topics } = data.data;
  const graded = ins.byQuestion.filter((q) => q.graded > 0);
  const flagged = [...new Set([...ins.reteach.map((r) => r.topic), ...ins.misconceptions.map((m) => m.topic)])].filter(Boolean);
  const allTopics = flagged.length ? flagged : [...new Set(Object.values(topics))].filter(Boolean);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label="Active students" value={ins.usage.activeStudents} />
        <StatTile label="Vixi tutoring turns" value={ins.usage.tutorTurns} />
        <StatTile label="Flashcard reviews" value={ins.usage.cardReviews} />
        <StatTile label="Quizzes taken" value={ins.usage.quizzes} />
      </div>
      {!graded.length ? (
        <EmptyState tool="tutor" title="Insights appear after grading">Once Vixi has graded some work, you’ll see where the class lost points and what to reteach.</EmptyState>
      ) : <>
        <QuestionChart rows={graded} />
        <div className="grid gap-5 [&>*]:min-w-0 lg:grid-cols-2">
          <RubricHits items={ins.byRubricItem} rubric={rubric} />
          <Panel title="Reteach first" tint="tutor" description="Questions the class averaged under 75% on, lowest first."
            actions={allTopics.length ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPractice({ topics: allTopics.slice(0, 1), students: ins.atRisk.map((s) => s.studentId) })} data-testid="make-practice"><LearnGlyph name="sparkle" className="size-3.5 text-accent" />Make practice set</button> : null}>
            {!ins.reteach.length ? <p className="text-sm text-muted">Nothing below 75%. Nice.</p> : (
              <ol className="space-y-2">
                {ins.reteach.map((r, i) => (
                  <li key={i} className="flex items-start gap-3 rounded-xl bg-surface-2 px-3 py-2.5 text-sm">
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-tool-tutor-soft text-xs font-semibold text-tool-tutor">{i + 1}</span>
                    <div className="min-w-0 flex-1"><div className="font-medium">{r.topic}</div><div className="text-muted">{r.reason}</div></div>
                    <button type="button" className="btn btn-ghost btn-sm shrink-0" onClick={() => setPractice({ topics: [r.topic], students: ins.atRisk.map((s) => s.studentId) })}>Practice</button>
                  </li>
                ))}
              </ol>
            )}
            {ins.misconceptions.length > 0 && (
              <div className="mt-4 border-t border-border pt-3">
                <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-faint">Common mistakes</h3>
                <ul className="space-y-1 text-sm">{ins.misconceptions.map((m, i) => <li key={i}><span className="text-muted">{m.topic}:</span> {m.summary}</li>)}</ul>
              </div>
            )}
          </Panel>
        </div>
        <Panel title="Students to check in with" description="Low averages or missing work.">
          {!ins.atRisk.length ? <p className="text-sm text-muted">No one stands out right now.</p> : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {ins.atRisk.map((s) => (
                <li key={s.studentId} className="flex items-center gap-3 rounded-xl bg-surface-2 px-3 py-2.5 text-sm">
                  <span className="flex size-8 items-center justify-center rounded-full bg-surface-3 text-xs font-semibold uppercase">{s.name.slice(0, 1)}</span>
                  <div className="min-w-0"><div className="font-medium">{s.name}</div><div className="truncate text-muted">{s.reason}</div></div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </>}
      {practice && <PracticeDialog cls={cls} topics={allTopics} initial={practice} onClose={() => setPractice(null)} />}
    </div>
  );
}

function QuestionChart({ rows }: { rows: ClassInsights["byQuestion"] }) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const [hover, setHover] = useState<number | null>(null);
  const bar = 18, gap = 14, labelW = 0, top = 8;
  const h = top + rows.length * (bar + gap);
  const pct = (r: ClassInsights["byQuestion"][number]) => (r.max ? r.mean / r.max : 0);
  return (
    <Panel title="Average score by question" tint="tutor" description="Percent of the points available, across graded work."
      actions={<Segmented label="Chart or table" size="sm" value={view} onChange={setView} options={[{ value: "chart", label: "Chart" }, { value: "table", label: "Table" }]} />}>
      {view === "table" ? (
        <table className="w-full text-sm" data-testid="question-table">
          <thead><tr className="border-b border-border text-left text-xs text-muted"><th className="py-2 font-medium">Question</th><th className="py-2 text-right font-medium">Average</th><th className="py-2 text-right font-medium">Of</th><th className="py-2 text-right font-medium">Graded</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.assignmentId + r.questionId} className="border-b border-border last:border-0"><td className="py-2">{r.label}</td><td className="py-2 text-right tabular-nums">{fmtScore(r.mean)} ({Math.round(pct(r) * 100)}%)</td><td className="py-2 text-right tabular-nums">{fmtScore(r.max)}</td><td className="py-2 text-right tabular-nums">{r.graded}</td></tr>)}</tbody>
        </table>
      ) : (
        <div className="grid grid-cols-[minmax(90px,38%)_minmax(0,1fr)_auto] items-start gap-x-3 sm:grid-cols-[minmax(120px,30%)_minmax(0,1fr)_auto]" data-testid="question-chart">
          <ul className="text-sm" style={{ paddingTop: top }}>
            {rows.map((r, i) => <li key={i} className={cx("truncate text-right", hover === i ? "text-text" : "text-muted")} style={{ height: bar + gap, lineHeight: `${bar}px` }} title={r.label}>{r.label}</li>)}
          </ul>
          <div className="relative">
            <svg width="100%" height={h} role="img" aria-label={`Average score by question: ${rows.map((r) => `${r.label} ${Math.round(pct(r) * 100)}%`).join(", ")}`} className="block overflow-visible">
              {[0, 0.25, 0.5, 0.75, 1].map((t) => <line key={t} x1={`${t * 100}%`} x2={`${t * 100}%`} y1={0} y2={h - gap / 2} stroke="var(--border)" strokeWidth={1} />)}
              {rows.map((r, i) => {
                const y = top + i * (bar + gap);
                const w = Math.max(0, Math.min(1, pct(r)));
                return (
                  <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                    <rect x={0} y={y - gap / 2} width="100%" height={bar + gap} fill="transparent" />
                    <svg x={0} y={y} width={`${w * 100}%`} height={bar} overflow="visible">
                      <rect x={0} y={0} width="100%" height={bar} fill="var(--tool-tutor)" rx={4} opacity={hover === null || hover === i ? 1 : 0.55} />
                      <rect x={0} y={0} width={Math.min(4, 9999)} height={bar} fill="var(--tool-tutor)" opacity={hover === null || hover === i ? 1 : 0.55} />
                    </svg>
                  </g>
                );
              })}
            </svg>
            {hover !== null && (
              <div role="tooltip" className="pointer-events-none absolute z-10 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs shadow-[var(--shadow)]"
                style={{ top: top + hover * (bar + gap) + bar + 4, left: `${Math.min(70, pct(rows[hover]!) * 100)}%` }}>
                <div className="font-medium text-text">{rows[hover]!.label}</div>
                <div className="tabular-nums text-muted">{fmtScore(rows[hover]!.mean)} of {fmtScore(rows[hover]!.max)} · {rows[hover]!.graded} graded</div>
              </div>
            )}
            <div className="mt-1 flex justify-between text-[11px] tabular-nums text-faint" aria-hidden><span>0%</span><span>50%</span><span>100%</span></div>
          </div>
          <ul className="text-sm font-medium tabular-nums" style={{ paddingTop: top, width: labelW || undefined }}>
            {rows.map((r, i) => <li key={i} style={{ height: bar + gap, lineHeight: `${bar}px` }}>{Math.round(pct(r) * 100)}%</li>)}
          </ul>
        </div>
      )}
    </Panel>
  );
}

function RubricHits({ items, rubric }: { items: ClassInsights["byRubricItem"]; rubric: RubricItem[] }) {
  const rows = useMemo(() => items.map((x) => ({ ...x, kind: rubric.find((r) => r.id === x.itemId)?.kind ?? "deduction" }))
    // Lost points: deductions applied, or credits not earned.
    .map((x) => ({ ...x, lost: x.kind === "deduction" ? x.share : 1 - x.share }))
    .filter((x) => x.lost > 0 && (x.kind === "deduction" ? x.count > 0 : true)).sort((a, b) => b.lost - a.lost).slice(0, 8), [items, rubric]);
  return (
    <Panel title="Where points were lost" description="Share of graded students per rubric item.">
      {!rows.length ? <p className="text-sm text-muted">No common deductions yet.</p> : (
        <ul className="space-y-3" data-testid="rubric-hits">
          {rows.map((r) => (
            <li key={r.itemId} className="text-sm">
              <div className="flex items-baseline justify-between gap-3">
                <span><span className="font-semibold tabular-nums">{Math.round(r.lost * 100)}%</span> <span className="text-muted">{r.kind === "deduction" ? "lost points for" : "missed"}</span> {r.label.charAt(0).toLowerCase() + r.label.slice(1)}</span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-tool-tutor" style={{ width: `${Math.round(r.lost * 100)}%` }} /></div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function PracticeDialog({ cls, topics, initial, onClose }: { cls: EduClass; topics: string[]; initial: { topics: string[]; students: string[] }; onClose: () => void }) {
  const edu = useEdu();
  const { toast } = useApp();
  const members = useLoad(`members:${cls.id}`, () => edu.members(cls.id));
  const [picked, setPicked] = useState<Set<string>>(new Set(initial.topics));
  const [students, setStudents] = useState<Set<string> | null>(initial.students.length ? new Set(initial.students) : null);
  const [kind, setKind] = useState<"quiz" | "deck">("quiz");
  const [busy, setBusy] = useState(false);
  const roster = (members.data ?? []).filter((m) => m.role === "student" && m.status === "active");
  const chosen = students ?? new Set(roster.map((m) => m.userId));
  const flip = (s: Set<string>, v: string) => { const n = new Set(s); if (n.has(v)) n.delete(v); else n.add(v); return n; };
  const router = useRouter();
  const names = roster.filter((m) => chosen.has(m.userId)).map((m) => m.name);
  const chatHref = tutiChatHref(practicePrompt({ className: cls.name, topics: [...picked], kind, students: names.length === roster.length ? [] : names }), { classId: cls.id });
  async function go() {
    setBusy(true);
    try {
      const r = await edu.assignPractice(cls.id, { topicKeys: [...picked], studentIds: [...chosen], kind });
      // No agent pathway on the server: it hands back the prompt for Vixi (contract §2 notes), so open the chat with it.
      if (r.requested === false && r.prompt) { router.push(tutiChatHref(r.prompt, { classId: cls.id })); return; }
      toast(r.message ?? "Vixi is making the practice set.", "success"); onClose();
    }
    catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title="Make a practice set" description="Vixi writes it from your class materials and assigns it to the students you pick."
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <Link href={chatHref} className={cx("btn btn-secondary", !picked.size && "pointer-events-none opacity-50")} aria-disabled={!picked.size} data-testid="practice-chat">Draft in chat</Link>
        <button type="button" className="btn btn-primary" disabled={busy || !picked.size || !chosen.size} onClick={go} data-testid="practice-go">{busy && <Spinner className="size-3.5" />}Make and assign</button>
      </>}>
      <div className="space-y-4">
        <div>
          <span className="label">Topics</span>
          <div className="flex flex-wrap gap-2">
            {topics.map((t) => <button key={t} type="button" aria-pressed={picked.has(t)} onClick={() => setPicked(flip(picked, t))} className={cx("rounded-full border px-3 py-1 text-sm transition", picked.has(t) ? "border-tool-tutor bg-tool-tutor-soft text-text" : "border-border text-muted hover:text-text")}>{t}</button>)}
          </div>
        </div>
        <div><span className="label">Kind</span><Segmented label="Practice kind" value={kind} onChange={setKind} options={[{ value: "quiz", label: "Practice quiz" }, { value: "deck", label: "Flashcards" }]} /></div>
        <div>
          <div className="mb-1.5 flex items-center justify-between"><span className="label mb-0">Students</span><button type="button" className="text-xs text-accent" onClick={() => setStudents(null)}>Everyone</button></div>
          <ul className="max-h-48 space-y-1 overflow-y-auto">
            {roster.map((m) => (
              <li key={m.userId}><label className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-surface-2">
                <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={chosen.has(m.userId)} onChange={() => setStudents(flip(chosen, m.userId))} />{m.name}
              </label></li>
            ))}
          </ul>
        </div>
      </div>
    </Modal>
  );
}
