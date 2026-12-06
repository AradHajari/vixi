"use client";
// Submissions intake: who handed in what, bulk upload of paper work (split + match + confirm) and phone capture.
import { useMemo, useRef, useState, type DragEvent } from "react";
import type { BulkDraftItem, CaptureItem, ClassMember } from "@hermes/protocol";
import { relativeTime } from "@vixi/ui/lib/format";
import { errorMessage } from "@vixi/ui/lib/hermes";
import { Modal, Spinner, cx } from "@vixi/ui/components/ui";
import { useApp } from "@vixi/ui/components/app/app-root";
import type { AssignmentCtx } from "@vixi/ui/components/learn/teach/ctx";
import { CaptureButton } from "@vixi/ui/components/learn/capture";
import { assign, available, dropRow, initRows, summary, toDraft, type MatchRow } from "./bulk-match";
import { fmtScore } from "@vixi/ui/components/learn/teach/grading-model";
import { EmptyState, LearnGlyph, LoadState, useEdu, useLoad } from "@vixi/ui/components/learn/ui";
import { Pill, Segmented, SubmissionPill } from "@vixi/ui/components/learn/teach/kit";
import { PageThumb } from "@vixi/ui/components/learn/teach/page-view";

const SOURCE: Record<string, string> = { tavix: "Vixi AI", upload: "Bulk upload", capture: "Phone", classroom: "Classroom", canvas: "Canvas" };

export function SubmissionsView({ ctx }: { ctx: AssignmentCtx }) {
  const { a, subs, go } = ctx;
  const [bulk, setBulk] = useState<{ captured?: CaptureItem[] } | null>(null);
  const list = subs.data ?? [];
  const handed = list.filter((s) => s.status !== "missing");
  const waiting = list.filter((s) => s.status === "submitted").length;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto text-sm text-muted">{subs.data ? `${handed.length} of ${list.length} handed in${waiting ? ` · ${waiting} waiting for Vixi` : ""}` : "Loading…"}</div>
        <CaptureButton target={{ kind: "bulk", id: a.id }} label="Scan with phone" onItems={(items) => setBulk({ captured: items })} />
        <button type="button" className="btn btn-secondary" onClick={() => setBulk({})} data-testid="bulk-upload"><LearnGlyph name="upload" className="size-4" />Bulk upload</button>
        <button type="button" className="btn btn-primary" onClick={() => go("grade")}><LearnGlyph name="sparkle" className="size-4" />{waiting ? "Grade with Vixi" : "Open grader"}</button>
      </div>
      {!subs.data ? <LoadState error={subs.error} status={subs.status} onRetry={subs.reload} /> : !list.length ? (
        <EmptyState tool="grade" title="No students yet">Add students in the class, or bulk upload a scanned class set: Vixi splits it and matches names.</EmptyState>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-border bg-surface">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-sm" data-testid="submissions-table">
              <thead><tr className="border-b border-border text-left text-xs text-muted">
                <th className="px-4 py-2.5 font-medium">Student</th><th className="px-2 py-2.5 font-medium">Status</th><th className="px-2 py-2.5 font-medium">Handed in</th><th className="px-2 py-2.5 font-medium">Pages</th><th className="px-4 py-2.5 text-right font-medium">Score</th>
              </tr></thead>
              <tbody>
                {list.map((s) => (
                  <tr key={s.id} className={cx("border-b border-border last:border-0", s.status !== "missing" && "cursor-pointer hover:bg-surface-2")}
                    onClick={() => s.status !== "missing" && go("grade", { sub: s.id })}>
                    <td className="px-4 py-2.5"><div className="font-medium">{s.studentName}</div>{!s.studentId && <div className="text-xs text-warn">Not matched to a student</div>}</td>
                    <td className="px-2 py-2.5"><SubmissionPill status={s.status} late={s.late} /></td>
                    <td className="px-2 py-2.5 text-muted">{s.submittedAt ? <>{relativeTime(s.submittedAt)} <span className="text-faint">· {SOURCE[s.source] ?? s.source}</span></> : "–"}</td>
                    <td className="px-2 py-2.5">
                      <div className="flex gap-1">{s.pages.slice(0, 4).map((p, i) => <PageThumb key={p.blob} page={p} index={i} className="w-7" />)}{s.pages.length > 4 && <span className="self-center text-xs text-faint">+{s.pages.length - 4}</span>}{!s.pages.length && s.textMd && <Pill tone="faint">Typed</Pill>}</div>
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{s.total !== null ? `${fmtScore(s.total)} / ${fmtScore(a.points)}` : <span className="text-faint">–</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {bulk && <BulkUpload ctx={ctx} captured={bulk.captured} onClose={() => setBulk(null)} />}
    </div>
  );
}

interface Picked { name: string; file?: File; key?: string; url?: string; status: "ready" | "uploading" | "done" | "error"; error?: string }
const ACCEPT = "image/jpeg,image/png,image/webp,image/heic,application/pdf";

function BulkUpload({ ctx, captured, onClose }: { ctx: AssignmentCtx; captured?: CaptureItem[]; onClose: () => void }) {
  const { a, cls, subs } = ctx;
  const edu = useEdu();
  const { toast } = useApp();
  // A personal batch has no roster: names come from the name box or the file name.
  const roster = useLoad(`members:${cls?.id ?? "none"}`, () => (cls ? edu.members(cls.id) : Promise.resolve([])));
  const [files, setFiles] = useState<Picked[]>(() => (captured ?? []).map((c, i) => ({ name: `Phone photo ${i + 1}`, key: c.blob, url: c.url, status: "done" as const })));
  const [split, setSplit] = useState<"per_file" | "pages_per_student">(captured?.length ? "pages_per_student" : "per_file");
  const [per, setPer] = useState(1);
  const [matchBy, setMatchBy] = useState<"name_box" | "filename">(captured?.length ? "name_box" : "filename");
  const [rows, setRows] = useState<MatchRow[] | null>(null);
  const [busy, setBusy] = useState<"match" | "confirm" | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const students = useMemo(() => (roster.data ?? []).filter((m: ClassMember) => m.role === "student" && m.status !== "removed").sort((x, y) => x.name.localeCompare(y.name)), [roster.data]);

  const addFiles = (list: FileList | File[]) => {
    const ok = [...list].filter((f) => ACCEPT.split(",").includes(f.type) || /\.(pdf|png|jpe?g|webp|heic)$/i.test(f.name));
    if (ok.length < [...list].length) toast("Only images and PDFs can be uploaded", "error");
    setFiles((fs) => [...fs, ...ok.map((f) => ({ name: f.name, file: f, status: "ready" as const }))]);
    setRows(null);
  };
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); };

  async function match() {
    setBusy("match");
    try {
      const keys: string[] = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i]!;
        if (f.key) { keys.push(f.key); continue; }
        setFiles((fs) => fs.map((x, j) => (j === i ? { ...x, status: "uploading" } : x)));
        try {
          const mime = f.file!.type || (/\.pdf$/i.test(f.name) ? "application/pdf" : "image/jpeg");
          const up = await edu.uploadBlob(f.file!, mime, f.name);
          keys.push(up.key);
          setFiles((fs) => fs.map((x, j) => (j === i ? { ...x, status: "done", key: up.key, url: up.url } : x)));
        } catch (e) {
          setFiles((fs) => fs.map((x, j) => (j === i ? { ...x, status: "error", error: errorMessage(e) } : x)));
          throw e;
        }
      }
      const r = await edu.bulkUpload(a.id, { blobs: keys, split, ...(split === "pages_per_student" ? { pagesPerStudent: per } : {}), matchBy });
      setRows(initRows(r.draft));
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }
  async function confirm() {
    if (!rows) return;
    setBusy("confirm");
    try {
      const created = await edu.bulkConfirm(a.id, toDraft(rows, students));
      toast(`${created.length} submission${created.length === 1 ? "" : "s"} added`, "success");
      await subs.reload();
      onClose();
    } catch (e) { toast(errorMessage(e), "error"); setBusy(null); }
  }

  const sum = rows ? summary(rows) : null;
  return (
    <Modal open onClose={onClose} size="lg" title={rows ? "Check the matches" : "Bulk upload"}
      description={rows ? "Vixi matched pages to students. Fix anything it couldn’t read before adding them." : "Drop scans or photos of the class’s work: one file per student, or one scanned class set."}
      footer={rows ? <>
        <button type="button" className="btn btn-ghost mr-auto" onClick={() => setRows(null)}>Back</button>
        <button type="button" className="btn btn-primary" disabled={!sum?.ready || busy === "confirm"} onClick={confirm} data-testid="bulk-confirm">{busy === "confirm" && <Spinner className="size-3.5" />}Add {sum?.total} submission{sum?.total === 1 ? "" : "s"}</button>
      </> : <>
        <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={!files.length || busy === "match"} onClick={match} data-testid="bulk-match">{busy === "match" && <Spinner className="size-3.5" />}Upload and match</button>
      </>}>
      {!rows ? (
        <div className="space-y-5">
          <div onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
            className={cx("flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-8 text-center transition", drag ? "border-accent bg-accent-soft" : "border-border")}>
            <LearnGlyph name="upload" className="size-7 text-faint" />
            <p className="text-sm">Drop PDFs or images here, or <button type="button" className="font-medium text-accent underline-offset-2 hover:underline" onClick={() => input.current?.click()}>choose files</button></p>
            <p className="text-xs text-faint">Up to 20 MB each. A combined scan is split by page count.</p>
            <input ref={input} type="file" multiple accept={ACCEPT} className="sr-only" data-testid="bulk-files" onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
          </div>
          {files.length > 0 && (
            <ul className="max-h-44 space-y-1 overflow-y-auto text-sm" data-testid="bulk-file-list">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-1.5">
                  <LearnGlyph name={/\.pdf$/i.test(f.name) ? "doc" : "image"} className="size-4 text-muted" />
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  {f.status === "uploading" ? <Spinner className="size-3.5 text-muted" /> : f.status === "done" ? <LearnGlyph name="check" className="size-4 text-success" /> : f.status === "error" ? <span className="text-xs text-danger">{f.error}</span> : null}
                  <button type="button" className="btn btn-ghost size-7 p-0" aria-label={`Remove ${f.name}`} onClick={() => setFiles((fs) => fs.filter((_, j) => j !== i))}><LearnGlyph name="x" className="size-3.5" /></button>
                </li>
              ))}
            </ul>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <span className="label">Split</span>
              <Segmented label="Split" size="sm" value={split} onChange={setSplit} options={[{ value: "per_file", label: "One file per student" }, { value: "pages_per_student", label: "Pages per student" }]} />
              {split === "pages_per_student" && (
                <div className="mt-2 flex items-center gap-2 text-sm"><label htmlFor="bulk-per" className="text-muted">Pages each</label><input id="bulk-per" type="number" min={1} max={40} className="input h-8 w-20 px-2 py-1" value={per} onChange={(e) => setPer(Math.max(1, Number(e.target.value) || 1))} /></div>
              )}
            </div>
            <div>
              <span className="label">Match students by</span>
              <Segmented label="Match by" size="sm" value={matchBy} onChange={setMatchBy} options={[{ value: "name_box", label: "Name on the page" }, { value: "filename", label: "File name" }]} />
              <p className="mt-2 text-xs text-faint">{matchBy === "name_box" ? "Vixi reads the name box on the first page of each student." : "e.g. sofia_garcia.pdf matches Sofia Garcia."}</p>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2 text-sm" aria-live="polite">
            <Pill tone="success">{sum!.matched} matched</Pill>
            {sum!.unmatched > 0 && <Pill tone="warn">{sum!.unmatched} unmatched</Pill>}
            {sum!.duplicates.length > 0 && <Pill tone="danger">A student is picked twice</Pill>}
          </div>
          <ul className="space-y-2" data-testid="bulk-rows">
            {rows.map((r) => {
              const opts = available(rows, students, r.key);
              return (
                <li key={r.key} className={cx("flex flex-wrap items-center gap-3 rounded-xl border p-2.5", r.studentId ? "border-border" : "border-warn/40 bg-warn-soft/40")} data-testid="bulk-row">
                  <div className="flex shrink-0 gap-1">{r.draft.pages.slice(0, 3).map((p, i) => <PageThumb key={p.blob} page={p} index={i} className="w-10" />)}</div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm">{r.auto ? <>Read as <span className="font-medium">{r.draft.studentName}</span></> : <span className="text-muted">{r.draft.studentName}</span>}</div>
                    <div className="text-xs text-faint">{r.draft.pages.length} page{r.draft.pages.length === 1 ? "" : "s"}{r.auto && r.draft.confidence ? ` · ${Math.round(r.draft.confidence * 100)}% sure` : ""}</div>
                  </div>
                  <div className="flex w-full items-center gap-1 sm:w-auto">
                  <label className="sr-only" htmlFor={`m-${r.key}`}>Student for {r.draft.studentName}</label>
                  <select id={`m-${r.key}`} className="input h-9 min-w-0 flex-1 py-1 sm:w-56 sm:flex-none" value={r.studentId ?? ""} onChange={(e) => setRows(assign(rows, r.key, e.target.value || null))} data-testid="bulk-student">
                    <option value="">Unmatched (keep name)</option>
                    {opts.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
                  </select>
                  <button type="button" className="btn btn-ghost size-8 p-0" aria-label="Drop these pages" onClick={() => setRows(dropRow(rows, r.key))}><LearnGlyph name="trash" className="size-4" /></button>
                  </div>
                </li>
              );
            })}
          </ul>
          {!students.length && <p className="text-xs text-faint">No students on the roster yet: submissions are added under the names above.</p>}
        </div>
      )}
    </Modal>
  );
}

export type { BulkDraftItem };
