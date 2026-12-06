"use client";
// Grading with no rubric yet (e.g. a batch just imported from Classroom / Canvas): Vixi would score everything 0, so
// the grader holds "Grade with Vixi" and opens this editor instead: rubric items per question, or ask Vixi to draft one.
import { useState } from "react";
import type { RubricItem } from "@hermes/protocol";
import { errorMessage } from "../../../lib/hermes";
import { Spinner, cx } from "../../ui";
import { useApp } from "../../app/app-root";
import { useT } from "../../i18n/provider";
import { chatHref } from "../lib";
import { ChatLink } from "../overlay/link";
import { LearnGlyph, pill, useEdu } from "../ui";
import type { AssignmentCtx } from "./ctx";
import { Panel } from "./kit";

interface Draft { key: string; questionId: string; label: string; points: string; kind: "deduction" | "credit" }
let seq = 0;
const blank = (questionId: string, kind: Draft["kind"] = "credit"): Draft => ({ key: `r${++seq}`, questionId, label: "", points: "", kind });

export function RubricSetup({ ctx }: { ctx: AssignmentCtx }) {
  const { a, rubric } = ctx;
  const t = useT("app.learn.teach.rubric");
  const edu = useEdu();
  const { toast } = useApp();
  const [drafts, setDrafts] = useState<Draft[]>(() => a.questions.map((q) => blank(q.id)));
  const [busy, setBusy] = useState(false);
  const patch = (key: string, p: Partial<Draft>) => setDrafts((l) => l.map((d) => (d.key === key ? { ...d, ...p } : d)));
  const ready = drafts.filter((d) => d.label.trim() && Number.isFinite(Number(d.points)) && Number(d.points) !== 0);
  const ask = chatHref({
    q: t(a.instructionsMd ? "draftPromptWith" : "draftPrompt", { title: a.title, instructions: a.instructionsMd ? a.instructionsMd.slice(0, 160) : "" }),
    assignment: a.id,
  });
  async function save() {
    if (!ready.length || busy) return;
    setBusy(true);
    try {
      const items: Array<Omit<RubricItem, "id" | "ord">> = ready.map((d) => {
        const n = Math.abs(Number(d.points));
        return { questionId: d.questionId, label: d.label.trim(), points: d.kind === "deduction" ? -n : n, description: "", kind: d.kind };
      });
      rubric.setData(await edu.putRubric(a.id, items));
      toast(t("saved"), "success");
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(false); }
  }
  return (
    <div data-testid="rubric-setup">
      <Panel title={t("title")}
        description={a.questions.length ? t("descriptionQuestions") : t("descriptionNone")}
        actions={<ChatLink href={ask} className={pill("secondary", "sm")} data-testid="ask-tuti-rubric"><LearnGlyph name="sparkle" className="size-3.5" />{t("askDraft")}</ChatLink>}>
        {a.questions.length > 0 && (
          <div className="space-y-5">
            {a.questions.map((q) => (
              <fieldset key={q.id} className="space-y-2">
                <legend className="mb-2 text-sm font-medium">{t("questionLabel", { label: q.label })} <span className="font-normal text-muted">· {t("points", { points: q.points })}</span></legend>
                {drafts.filter((d) => d.questionId === q.id).map((d) => (
                  <div key={d.key} className="vx-fade grid grid-cols-[minmax(0,1fr)_5rem] items-center gap-2 sm:grid-cols-[auto_minmax(0,1fr)_5rem]" data-testid="rubric-draft">
                    <select aria-label={t("kind")} className="select input-sm" value={d.kind} onChange={(e) => patch(d.key, { kind: e.target.value as Draft["kind"] })}>
                      <option value="credit">{t("creditPlus")}</option>
                      <option value="deduction">{t("deductionMinus")}</option>
                    </select>
                    <input aria-label={t("itemAria", { label: q.label })} className="input input-sm min-w-0 max-sm:order-first max-sm:col-span-2" placeholder={d.kind === "credit" ? t("creditExample") : t("deductionExample")}
                      value={d.label} onChange={(e) => patch(d.key, { label: e.target.value })} />
                    <input aria-label={t("pointsAria", { label: q.label })} className="input input-sm tabular-nums" inputMode="decimal" placeholder={t("ptsPlaceholder")}
                      value={d.points} onChange={(e) => patch(d.key, { points: e.target.value })} />
                  </div>
                ))}
                <button type="button" className={cx(pill("ghost", "sm"), "-ms-2")} onClick={() => setDrafts((l) => [...l, blank(q.id)])}>
                  <LearnGlyph name="plus" className="size-3.5" />{t("addItem")}
                </button>
              </fieldset>
            ))}
            <div className="flex justify-end">
              <button type="button" className={cx(pill("primary"), "max-sm:w-full")} disabled={!ready.length || busy} onClick={() => void save()} data-testid="save-rubric">
                {busy && <Spinner className="size-3.5" />}{ready.length ? t("saveRubricCount", { count: ready.length }) : t("saveRubric")}
              </button>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
