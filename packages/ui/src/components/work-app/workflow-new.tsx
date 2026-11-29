"use client";
// New workflow: describe it in a sentence → Vixi compiles a readable graph → save as a draft.
import { useRouter } from "../../platform/router";
import { useState, type FormEvent } from "react";
import type { WorkflowCompileResult as CompiledWorkflow } from "@hermes/client";
import { flowFromKit, triggerText } from "./work-data";
import { errorMessage } from "../../lib/hermes";
import { Glyph } from "./glyphs";
import { GraphSkeleton, WorkflowGraphView } from "./graph";
import { Btn, ErrorState, Field, Head, Page, Pill } from "./kit";
import { useWork } from "./org";
import { useT } from "../i18n/provider";
import { TRIGGER_ICON } from "./workflows";
import { money } from "./kit";

export function NewWorkflow() {
  const t = useT("app.work.workflows.new");
  const examples = t.raw<string[]>("examples");
  const { client } = useWork();
  const router = useRouter();
  const [text, setText] = useState("");
  const [compiled, setCompiled] = useState<CompiledWorkflow | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<"compile" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function build(e?: FormEvent) {
    e?.preventDefault();
    if (text.trim().length < 12) { setError(t("tooShort")); return; }
    setBusy("compile"); setError(null);
    try { const c = await client.work.compileWorkflow(text.trim()); setCompiled(c); setName(c.name); } catch (err) { setError(errorMessage(err)); } finally { setBusy(null); }
  }
  async function save() {
    if (!compiled) return;
    if (!name.trim()) { setError(t("nameRequired")); return; }
    setBusy("save"); setError(null);
    try {
      const w = await client.work.createWorkflow({ name: name.trim(), description: compiled.description, graph: compiled.graph });
      router.push(`/app/work/workflows/${w.id}`);
    } catch (err) { setError(errorMessage(err)); setBusy(null); }
  }

  return (
    <Page narrow>
      <Head back={{ href: "/app/work/workflows", label: t("back") }} title={t("title")} lede={t("lede")} />
      <form onSubmit={build} className="card p-4">
        <Field label={t("describe")} htmlFor="wf-desc" error={!compiled ? error : null}>
          <textarea id="wf-desc" className="textarea" rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-invalid={!compiled && !!error}
            placeholder={t("placeholder")}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void build(); }} />
        </Field>
        <div className="mt-3 flex flex-wrap gap-1.5" aria-label={t("examplesLabel")}>
          {examples.map((x) => (
            <button key={x} type="button" className="badge max-w-full !h-auto min-h-[28px] whitespace-normal py-1 text-start transition-colors hover:bg-[var(--pressed)] hover:text-text" onClick={() => { setText(x); setCompiled(null); setError(null); }}>{x}</button>
          ))}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Btn type="submit" kind={compiled ? "secondary" : "primary"} icon="sparkle" busy={busy === "compile"}>{compiled ? t("rebuild") : t("build")}</Btn>
        </div>
      </form>

      {busy === "compile" && !compiled && <div className="mt-6"><p className="text-fs-13 text-muted mb-3"><span className="wk-thinking">{t("working")}</span></p><GraphSkeleton /></div>}

      {compiled && (
        <div className="mt-8 vx-rise" data-testid="compiled">
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <Field label={t("name")} htmlFor="wf-name" className="min-w-[220px] flex-1">
              <input id="wf-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </Field>
            <Pill icon={TRIGGER_ICON[String(compiled.graph.nodes[0]?.config.kind ?? "manual")] ?? "bolt"} className="mb-2.5">{triggerText(compiled.graph.nodes[0]?.config)}</Pill>
            <Pill icon="money" className="mb-2.5">{t("perRun", { amount: money(compiled.estimate.perRunCents, { exact: true }) })}</Pill>
          </div>
          {compiled.warnings.length > 0 && (
            <ul className="mb-4 space-y-1.5 text-sm text-muted">
              {compiled.warnings.map((n) => <li key={n} className="flex gap-2"><Glyph name="info" className="mt-0.5 size-4 shrink-0" />{n}</li>)}
            </ul>
          )}
          <WorkflowGraphView graph={flowFromKit(compiled.graph)} label={t("stepsOf", { name: name || t("theWorkflow") })} />
          {error && <div className="mt-4"><ErrorState error={error} /></div>}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Btn kind="ghost" onClick={() => { setCompiled(null); setText(""); setError(null); }}>{t("startOver")}</Btn>
            <Btn kind="primary" icon="check" busy={busy === "save"} onClick={save} data-testid="save-workflow">{t("saveDraft")}</Btn>
          </div>
          <p className="text-fs-13 text-muted mt-3 text-end">{t("draftNote")}</p>
        </div>
      )}
    </Page>
  );
}
