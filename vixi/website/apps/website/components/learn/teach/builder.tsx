"use client";
// Assignment builder: questions (prompt with math preview, points, expected answer, topic) and per-question rubric
// items, due date, policy override, "Draft with Vixi", printable template, save + publish.
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { Assignment, AssignmentKind, AssignmentQuestion, ClassPolicy, QuizQuestion, RubricItem } from "@hermes/protocol";
import { errorMessage } from "@vixi/ui/lib/hermes";
import { Spinner, Toggle, cx } from "@vixi/ui/components/ui";
import { useApp } from "@vixi/ui/components/app/app-root";
import { PolicyEditor } from "./policy-editor";
import type { AssignmentCtx } from "@vixi/ui/components/learn/teach/ctx";
import { fmtScore } from "@vixi/ui/components/learn/teach/grading-model";
import { LearnGlyph, useEdu } from "@vixi/ui/components/learn/ui";
import { Field, Panel, Segmented, fromLocalInput, toLocalInput } from "@vixi/ui/components/learn/teach/kit";
import { RichText } from "@vixi/ui/components/learn/teach/rich-text";
import { draftAssignmentPrompt, tutiChatHref } from "./tuti";

type QuizAnswerKind = "short" | "numeric" | "math";
interface DraftQuestion extends AssignmentQuestion { answerKind?: QuizAnswerKind }
interface DraftItem { key: string; id?: string; questionId: string; label: string; points: number; kind: "deduction" | "credit"; description: string }

let seq = 0;
const newKey = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;
const toDraftItems = (items: RubricItem[]): DraftItem[] => items.map((i) => ({ key: i.id, id: i.id, questionId: i.questionId, label: i.label, points: Math.abs(i.points), kind: i.kind, description: i.description }));

export function AssignmentBuilder({ ctx, onPublish }: { ctx: AssignmentCtx; onPublish: () => void }) {
  const { a, setA, rubric } = ctx;
  // The builder is for class assignments (a personal batch is set up by Vixi in chat).
  const cls = ctx.cls!;
  const edu = useEdu();
  const { toast } = useApp();
  const [title, setTitle] = useState(a.title);
  const [instructions, setInstructions] = useState(a.instructionsMd);
  const [kind, setKind] = useState<AssignmentKind>(a.kind);
  const [due, setDue] = useState(toLocalInput(a.dueAt));
  const [questions, setQuestions] = useState<DraftQuestion[]>(a.questions);
  const [items, setItems] = useState<DraftItem[] | null>(rubric.data ? toDraftItems(rubric.data) : null);
  const [override, setOverride] = useState<Partial<ClassPolicy> | null>(a.policy);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [quizAnswers, setQuizAnswers] = useState<Record<string, { kind: QuizAnswerKind; answer: string }>>({});

  useEffect(() => { if (items === null && rubric.data) setItems(toDraftItems(rubric.data)); }, [rubric.data, items]);
  // Load the quiz key for quiz assignments so answers round-trip.
  useEffect(() => {
    if (!a.quizId) return;
    edu.quiz(a.quizId, { key: true }).then((q) => {
      setQuizAnswers(Object.fromEntries(q.questions.map((x) => [x.id, { kind: (["numeric", "math"].includes(x.kind) ? x.kind : "short") as QuizAnswerKind, answer: String(x.answer ?? x.expected_md ?? "") }])));
      setBaseline((n) => n + 1);
    }, () => undefined);
  }, [a.quizId, edu]);

  const total = useMemo(() => questions.reduce((t, q) => t + (Number(q.points) || 0), 0), [questions]);
  const snapshot = JSON.stringify([title, instructions, kind, due, questions, items, override, quizAnswers]);
  // The saved snapshot is (re)taken whenever server data lands (rubric, quiz key) or after a save.
  const [saved, setSaved] = useState<string | null>(null);
  const [baseline, setBaseline] = useState(0);
  useEffect(() => { if (items !== null) setSaved(snapshot); }, [items === null, baseline]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = saved !== null && snapshot !== saved;

  const updateQ = (id: string, patch: Partial<DraftQuestion>) => setQuestions((qs) => qs.map((q) => (q.id === id ? { ...q, ...patch } : q)));
  const addQ = () => setQuestions((qs) => [...qs, { id: newKey("q"), label: String(qs.length + 1), prompt_md: "", points: 5 }]);
  const removeQ = (id: string) => { setQuestions((qs) => relabel(qs.filter((q) => q.id !== id))); setItems((its) => its?.filter((i) => i.questionId !== id) ?? its); };
  const moveQ = (id: string, d: -1 | 1) => setQuestions((qs) => {
    const i = qs.findIndex((q) => q.id === id), j = i + d;
    if (j < 0 || j >= qs.length) return qs;
    const out = [...qs]; [out[i], out[j]] = [out[j]!, out[i]!];
    return relabel(out);
  });
  const addItem = (questionId: string, k: "deduction" | "credit") => setItems((its) => [...(its ?? []), { key: newKey("r"), questionId, label: "", points: k === "deduction" ? 1 : 1, kind: k, description: "" }]);
  const updateItem = (key: string, patch: Partial<DraftItem>) => setItems((its) => its?.map((i) => (i.key === key ? { ...i, ...patch } : i)) ?? its);
  const removeItem = (key: string) => setItems((its) => its?.filter((i) => i.key !== key) ?? its);

  async function save(): Promise<boolean> {
    if (!title.trim()) { toast("Give the assignment a title", "error"); return false; }
    setSaving(true);
    try {
      const qs: AssignmentQuestion[] = questions.map(({ answerKind: _k, ...q }) => ({ ...q, points: Number(q.points) || 0, label: q.label || "?" }));
      let quizId = a.quizId;
      if (kind === "quiz") {
        const quizQs: QuizQuestion[] = qs.map((q) => {
          const ans = quizAnswers[q.id] ?? { kind: "short" as const, answer: q.expected_md ?? "" };
          const base = { id: q.id, prompt_md: q.prompt_md, points: q.points, topic: q.topic };
          return ans.kind === "numeric" ? { ...base, kind: "numeric", answer: Number(ans.answer) } : ans.kind === "math" ? { ...base, kind: "math", answer: ans.answer } : { ...base, kind: "short", expected_md: ans.answer || q.expected_md };
        });
        if (quizId) await edu.updateQuiz(quizId, { title: title.trim(), questions: quizQs });
        else quizId = (await edu.createQuiz({ title: title.trim(), classId: cls.id, mode: "test", questions: quizQs })).id;
      }
      const next = await edu.updateAssignment(a.id, { title: title.trim(), instructionsMd: instructions, kind, dueAt: fromLocalInput(due), questions: qs, points: total, policy: override, quizId });
      if (kind !== "quiz" && items) {
        const valid = items.filter((i) => i.label.trim() && qs.some((q) => q.id === i.questionId));
        const out = await edu.putRubric(a.id, valid.map((i) => ({ ...(i.id ? { id: i.id } : {}), questionId: i.questionId, label: i.label.trim(), points: i.kind === "deduction" ? -Math.abs(i.points) : Math.abs(i.points), kind: i.kind, description: i.description })));
        rubric.setData(out);
        setItems(toDraftItems(out));
      }
      setA(next);
      setQuestions(next.questions);
      setTitle(next.title);
      setBaseline((n) => n + 1);
      setSavedAt(Date.now());
      void ctx.subs.reload();
      toast("Saved", "success");
      return true;
    } catch (e) { toast(errorMessage(e), "error"); return false; } finally { setSaving(false); }
  }
  async function openTemplate() {
    const w = window.open("about:blank", "_blank");
    try {
      const res = await edu.templatePdf(a.id);
      const url = URL.createObjectURL(await res.blob());
      if (w && !w.closed) w.location.href = url; else window.open(url, "_blank");
    } catch (e) { w?.close(); toast(errorMessage(e), "error"); }
  }

  const tutiHref = tutiChatHref(draftAssignmentPrompt({ title: title || a.title, kind, className: cls.name, subject: cls.subject, gradeLevel: cls.gradeLevel, topic: questions.find((q) => q.topic)?.topic }), { classId: cls.id, assignmentId: a.id });
  return (
    <div className="grid gap-5 [&>*]:min-w-0 xl:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0 space-y-5">
        <Panel title="Assignment">
          <div className="space-y-4">
            <Field label="Title" htmlFor="ab-title"><input id="ab-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
            <div className="flex flex-wrap gap-x-6 gap-y-4">
              <div><span className="label">Kind</span><Segmented label="Kind" value={kind} onChange={setKind} options={[{ value: "written", label: "Written" }, { value: "quiz", label: "Online quiz" }, { value: "essay", label: "Essay" }]} /></div>
              <Field label="Due" htmlFor="ab-due" className="min-w-[220px]"><input id="ab-due" type="datetime-local" className="input" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
            </div>
            <Field label="Instructions" htmlFor="ab-instr" hint="Shown to students above the questions. Math in $…$.">
              <textarea id="ab-instr" className="input min-h-20 resize-y" value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Show all your work. Box your final answers." />
            </Field>
          </div>
        </Panel>

        {questions.map((q, qi) => (
          <QuestionCard key={q.id} q={q} index={qi} count={questions.length} kind={kind}
            items={(items ?? []).filter((i) => i.questionId === q.id)} rubricLoading={items === null}
            quizAnswer={quizAnswers[q.id] ?? { kind: "short", answer: q.expected_md ?? "" }}
            onQuizAnswer={(v) => setQuizAnswers((m) => ({ ...m, [q.id]: v }))}
            onChange={(p) => updateQ(q.id, p)} onRemove={() => removeQ(q.id)} onMove={(d) => moveQ(q.id, d)}
            onAddItem={(k) => addItem(q.id, k)} onItem={updateItem} onRemoveItem={removeItem} />
        ))}
        <button type="button" className="btn btn-secondary w-full border-dashed" onClick={addQ}><LearnGlyph name="plus" className="size-4" />Add question</button>
      </div>

      <aside className="space-y-5 xl:sticky xl:top-4 xl:self-start">
        <div className="card p-4">
          <div className="flex items-baseline justify-between"><span className="text-sm text-muted">Total</span><span className="text-2xl font-semibold tabular-nums" data-testid="builder-total">{fmtScore(total)} pts</span></div>
          <div className="mt-1 text-xs text-faint">{questions.length} question{questions.length === 1 ? "" : "s"}{kind !== "quiz" && items ? ` · ${items.length} rubric item${items.length === 1 ? "" : "s"}` : ""}</div>
          <div className="mt-4 grid gap-2">
            <button type="button" className="btn btn-primary" disabled={saving || !dirty} onClick={() => void save()} data-testid="save-assignment">{saving && <Spinner className="size-3.5" />}{dirty ? "Save" : "Saved"}</button>
            {a.status === "draft" && <button type="button" className="btn btn-secondary" disabled={saving} onClick={async () => { if (!dirty || (await save())) onPublish(); }}>Save and publish…</button>}
          </div>
          {savedAt && !dirty && <p className="mt-2 text-center text-xs text-faint" aria-live="polite">All changes saved</p>}
        </div>
        <div className="card space-y-2 p-4">
          <Link href={tutiHref} className="btn btn-secondary w-full justify-start" data-testid="draft-with-tuti"><LearnGlyph name="sparkle" className="size-4 text-accent" />Draft with Vixi</Link>
          {kind !== "quiz" && <button type="button" className="btn btn-ghost w-full justify-start" onClick={openTemplate}><LearnGlyph name="printer" className="size-4" />Printable template (PDF)</button>}
          <p className="px-1 text-xs text-faint">{kind !== "quiz" ? "The template has a name box and answer areas, so scanned class sets split and match by name automatically." : "Vixi can write questions, answer keys and explanations from your materials."}</p>
        </div>
        <Panel title="Tutor policy" description={override ? "Overrides the class policy while this is open." : `Uses ${cls.name}'s policy.`}>
          <div className="mb-3 flex items-center justify-between text-sm"><label htmlFor="ab-override" className="text-muted">Override for this assignment</label>
            <Toggle id="ab-override" label="Override class policy" checked={!!override} onChange={(v) => setOverride(v ? { tutorMode: "socratic", allowFinalAnswers: false, transcriptsVisible: cls.policy.transcriptsVisible } : null)} /></div>
          {override && <PolicyEditor idPrefix="ab-pol" value={override} onChange={(p) => setOverride((o) => ({ ...o, ...p }))} />}
        </Panel>
      </aside>
    </div>
  );
}

function relabel(qs: DraftQuestion[]): DraftQuestion[] {
  return qs.map((q, i) => (/^\d+$/.test(q.label) ? { ...q, label: String(i + 1) } : q));
}

function QuestionCard({ q, index, count, kind, items, rubricLoading, quizAnswer, onQuizAnswer, onChange, onRemove, onMove, onAddItem, onItem, onRemoveItem }: {
  q: DraftQuestion; index: number; count: number; kind: AssignmentKind; items: DraftItem[]; rubricLoading: boolean;
  quizAnswer: { kind: QuizAnswerKind; answer: string }; onQuizAnswer: (v: { kind: QuizAnswerKind; answer: string }) => void;
  onChange: (p: Partial<DraftQuestion>) => void; onRemove: () => void; onMove: (d: -1 | 1) => void;
  onAddItem: (k: "deduction" | "credit") => void; onItem: (key: string, p: Partial<DraftItem>) => void; onRemoveItem: (key: string) => void;
}) {
  const id = `q-${q.id}`;
  const deductions = items.some((i) => i.kind === "deduction");
  return (
    <section className="card p-4 sm:p-5" aria-label={`Question ${q.label}`} data-testid="question-card">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="flex h-8 min-w-8 items-center justify-center rounded-lg bg-tool-grade-soft px-2 text-sm font-semibold text-tool-grade">Q{q.label}</span>
        <label htmlFor={`${id}-label`} className="sr-only">Label</label>
        <input id={`${id}-label`} className="input h-8 w-16 px-2 py-1 text-center" value={q.label} onChange={(e) => onChange({ label: e.target.value.slice(0, 8) })} />
        <label htmlFor={`${id}-points`} className="ml-auto text-sm text-muted">Points</label>
        <input id={`${id}-points`} type="number" min={0} step={0.5} className="input h-8 w-20 px-2 py-1 text-right tabular-nums" value={q.points} onChange={(e) => onChange({ points: Number(e.target.value) })} />
        <div className="flex">
          <button type="button" className="btn btn-ghost size-8 p-0" aria-label="Move up" disabled={index === 0} onClick={() => onMove(-1)}><LearnGlyph name="up" className="size-4" /></button>
          <button type="button" className="btn btn-ghost size-8 p-0" aria-label="Move down" disabled={index === count - 1} onClick={() => onMove(1)}><LearnGlyph name="down" className="size-4" /></button>
          <button type="button" className="btn btn-ghost size-8 p-0" aria-label={`Delete question ${q.label}`} disabled={count === 1} onClick={onRemove}><LearnGlyph name="trash" className="size-4" /></button>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Field label="Prompt" htmlFor={`${id}-prompt`} hint="Math in $…$, e.g. $3x + 5 = 20$.">
          <textarea id={`${id}-prompt`} className="input min-h-24 resize-y font-mono text-[13px]" value={q.prompt_md} onChange={(e) => onChange({ prompt_md: e.target.value })} placeholder="Solve $3x + 5 = 20$. Show your work." />
        </Field>
        <div>
          <span className="label">Preview</span>
          <div className="min-h-24 rounded-xl border border-dashed border-border px-3.5 py-2.5 text-sm" data-testid="prompt-preview">
            {q.prompt_md.trim() ? <RichText text={q.prompt_md} /> : <span className="text-faint">The question as students see it.</span>}
          </div>
        </div>
      </div>
      <div className="mt-4 grid gap-4 sm:grid-cols-[minmax(0,1fr)_220px]">
        {kind === "quiz" ? (
          <div className="grid gap-3 sm:grid-cols-[150px_minmax(0,1fr)]">
            <Field label="Checked as" htmlFor={`${id}-ak`}>
              <select id={`${id}-ak`} className="input" value={quizAnswer.kind} onChange={(e) => onQuizAnswer({ ...quizAnswer, kind: e.target.value as QuizAnswerKind })}>
                <option value="short">Short answer (Vixi)</option><option value="numeric">Number</option><option value="math">Math expression</option>
              </select>
            </Field>
            <Field label="Answer key" htmlFor={`${id}-ans`}><input id={`${id}-ans`} className="input" value={quizAnswer.answer} onChange={(e) => onQuizAnswer({ ...quizAnswer, answer: e.target.value })} placeholder={quizAnswer.kind === "math" ? "4x + 3" : quizAnswer.kind === "numeric" ? "120" : "What a full answer says"} /></Field>
          </div>
        ) : (
          <Field label="Expected answer" htmlFor={`${id}-exp`} hint="Vixi grades against this. Students never see it.">
            <textarea id={`${id}-exp`} className="input min-h-14 resize-y" value={q.expected_md ?? ""} onChange={(e) => onChange({ expected_md: e.target.value })} placeholder="$3x = 15$, so $x = 5$." />
          </Field>
        )}
        <Field label="Topic" htmlFor={`${id}-topic`} hint="Groups insights and practice.">
          <input id={`${id}-topic`} className="input" value={q.topic ?? ""} onChange={(e) => onChange({ topic: e.target.value })} placeholder="Solving equations" />
        </Field>
      </div>

      {kind !== "quiz" && (
        <div className="mt-5 border-t border-border pt-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Rubric</h3>
            <span className="text-xs text-faint">{items.length ? (deductions ? `Starts at ${fmtScore(q.points)}; deductions subtract` : "Starts at 0; credits add") : "Add deductions (start from full marks) or credits (build up)."}</span>
          </div>
          {rubricLoading ? <Spinner className="size-4 text-muted" /> : (
            <ul className="space-y-2">
              {items.map((it, k) => (
                <li key={it.key} className="flex flex-wrap items-center gap-2 rounded-xl bg-surface-2 p-2" data-testid="rubric-item-row">
                  <span className="w-5 text-center text-xs tabular-nums text-faint">{k + 1}</span>
                  <button type="button" onClick={() => onItem(it.key, { kind: it.kind === "deduction" ? "credit" : "deduction" })} title="Switch deduction / credit"
                    className={cx("h-8 w-9 shrink-0 rounded-lg text-sm font-semibold", it.kind === "deduction" ? "bg-tool-grade-soft text-tool-grade" : "bg-success-soft text-success")}
                    aria-label={it.kind === "deduction" ? "Deduction: switch to credit" : "Credit: switch to deduction"}>{it.kind === "deduction" ? "−" : "+"}</button>
                  <label className="sr-only" htmlFor={`${it.key}-pts`}>Points</label>
                  <input id={`${it.key}-pts`} type="number" min={0} step={0.5} className="input h-8 w-16 px-2 py-1 text-right tabular-nums" value={it.points} onChange={(e) => onItem(it.key, { points: Math.abs(Number(e.target.value)) })} />
                  <label className="sr-only" htmlFor={`${it.key}-label`}>Rubric item</label>
                  <input id={`${it.key}-label`} className="input h-8 min-w-[160px] flex-1 px-2.5 py-1" value={it.label} placeholder={it.kind === "deduction" ? "Sign error" : "Correct equation set up"} onChange={(e) => onItem(it.key, { label: e.target.value })} />
                  <button type="button" className="btn btn-ghost size-8 p-0" aria-label={`Remove ${it.label || "item"}`} onClick={() => onRemoveItem(it.key)}><LearnGlyph name="x" className="size-4" /></button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onAddItem("deduction")}><LearnGlyph name="minus" className="size-3.5" />Deduction</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onAddItem("credit")}><LearnGlyph name="plus" className="size-3.5" />Credit</button>
          </div>
        </div>
      )}
    </section>
  );
}

export type { Assignment };
