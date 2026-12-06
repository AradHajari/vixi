"use client";
// diff: in the card a compact file row ("src/auth.ts · 2 conflicts" + chevron). Opening it shows the hunks in the
// sheet, never inside the bubble: both sides next to each other on a wide screen, stacked (unified) on a narrow one.
// Per hunk: Keep mine / Keep theirs / Keep both / Edit (inline editor). Resolved lines are tinted by where they came
// from, in the commit graph's branch colours.
import { useId, useState } from "react";
import type { UiHunk, UiNode } from "@hermes/protocol";
import { useT } from "../../../i18n/provider";
import { Modal, cx } from "../../../ui";
import { ToolGlyph, UiGlyph } from "../tool-icons";
import { useCard } from "./card-context";
import { DrawnCheck } from "./icons";
import { Seg } from "./nodes";
import { hunkPick, resolvedCount, resolvedLines, type HunkPick, type LineOrigin } from "./logic";

type DiffNode = Extract<UiNode, { type: "diff" }>;

export function DiffRow({ n }: { n: DiffNode }) {
  const t = useT("app.chat.live");
  const c = useCard();
  const [open, setOpen] = useState(false);
  const done = resolvedCount(n.hunks, c.values[n.id]);
  const all = n.resolved || done === n.hunks.length;
  const status = all ? t("resolved") : done ? t("resolvedOf", { done, total: n.hunks.length }) : t("conflicts", { count: n.hunks.length });
  return (
    <>
      {/* Grouped with the rows around it by Nodes (one inset list). */}
      <button type="button" className="lc-row lc-row-btn" onClick={() => setOpen(true)} aria-haspopup="dialog" data-testid="live-diff-row">
        <span className="tile tile-sm" aria-hidden><ToolGlyph name="code" className="size-3.5" /></span>
        <span className="lc-diff-file min-w-0 flex-1 truncate">{n.file}</span>
        <span key={status} className={cx("badge vx-fade", all ? "badge-success" : done ? "badge-accent" : "badge-warn")}>{all && <DrawnCheck className="size-3" />}{status}</span>
        <UiGlyph name="chevron" className="size-4 shrink-0 lc-faint" strokeWidth={2} />
      </button>
      <Modal open={open} onClose={() => setOpen(false)} size="xl" title={<span className="lc-diff-file">{n.file}</span>}
        description={status}
        footer={<button type="button" className="btn btn-primary" onClick={() => setOpen(false)}>{t("done")}</button>}>
        <DiffBody n={n} />
      </Modal>
    </>
  );
}

function DiffBody({ n }: { n: DiffNode }) {
  const t = useT("app.chat.live");
  const ours = n.ours_label || t("mine");
  const theirs = n.theirs_label || t("theirs");
  return (
    <div className="lc-diff">
      <p className="lc-legend mb-4">
        <span><i style={{ background: "var(--lc-ours)" }} aria-hidden />{t("mineIs", { name: ours })}</span>
        <span><i style={{ background: "var(--lc-theirs)" }} aria-hidden />{t("theirsIs", { name: theirs })}</span>
      </p>
      <ol className="space-y-6">
        {n.hunks.map((h, i) => <Hunk key={h.id} n={n} h={h} index={i} ours={ours} theirs={theirs} />)}
      </ol>
    </div>
  );
}

function Lines({ lines, origin, muted }: { lines: string[]; origin?: LineOrigin; muted?: boolean }) {
  if (!lines.length) return null;
  return (
    <pre className={cx("lc-code", muted && "lc-code-ctx")}>
      {lines.map((l, i) => <span key={i} className="lc-line" data-o={origin}>{l || " "}{"\n"}</span>)}
    </pre>
  );
}

function Hunk({ n, h, index, ours, theirs }: { n: DiffNode; h: UiHunk; index: number; ours: string; theirs: string }) {
  const t = useT("app.chat.live");
  const c = useCard();
  const gid = useId();
  const map = (c.values[n.id] ?? {}) as Record<string, unknown>;
  const pick = hunkPick(h, map[h.id]);
  const result = resolvedLines(h, pick);
  const editable = c.editable && !n.resolved;
  const [draft, setDraft] = useState<string | null>(null);
  const set = (p: HunkPick) => c.setValue(n.id, { ...map, [h.id]: p });
  const choice = pick === undefined ? undefined : typeof pick === "string" ? pick : "edit";
  const startEdit = () => setDraft((result ?? resolvedLines(h, "both")!).map((l) => l.text).join("\n"));
  const opts: { id: "ours" | "theirs" | "both" | "edit"; label: string }[] = [
    { id: "ours", label: t("keepMine") }, { id: "theirs", label: t("keepTheirs") }, { id: "both", label: t("keepBoth") }, { id: "edit", label: t("edit") },
  ];
  return (
    <li className="lc-hunk" data-testid="live-hunk" aria-labelledby={gid}>
      <h3 id={gid} className="lc-kicker mb-2">{t("hunk", { n: index + 1, total: n.hunks.length })}</h3>
      <Lines lines={h.before ?? []} muted />
      <div className="lc-sides">
        <div className="lc-side" data-o="ours"><p className="lc-side-label">{ours}</p><Lines lines={h.ours} origin="ours" /></div>
        <div className="lc-side" data-o="theirs"><p className="lc-side-label">{theirs}</p><Lines lines={h.theirs} origin="theirs" /></div>
      </div>
      <Lines lines={h.after ?? []} muted />
      {editable && (
        <Seg className="lc-seg-wrap mt-3" options={opts} value={draft !== null ? "edit" : choice} labelledBy={gid} testid="live-hunk-choice"
          onPick={(o) => (o === "edit" ? startEdit() : (setDraft(null), set(o as "ours" | "theirs" | "both")))} />
      )}
      {draft !== null ? (
        <div className="mt-3">
          <label className="label" htmlFor={`${gid}-e`}>{t("result")}</label>
          <textarea id={`${gid}-e`} data-testid="live-hunk-editor" className="textarea lc-code-input" value={draft} rows={Math.min(14, Math.max(3, draft.split("\n").length + 1))}
            onChange={(e) => setDraft(e.target.value)} spellCheck={false} autoFocus />
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setDraft(null)}>{t("cancel")}</button>
            <button type="button" data-testid="live-hunk-save" className="btn btn-secondary" onClick={() => { set({ choice: "edit", lines: draft.split("\n") }); setDraft(null); }}>{t("save")}</button>
          </div>
        </div>
      ) : result && (
        <div key={typeof pick === "string" ? pick : "edit"} className="vx-fade mt-3">
          <p className="label">{t("result")}</p>
          {result.length ? (
            <pre className="lc-code lc-code-result">{result.map((l, i) => <span key={i} className="lc-line" data-o={l.origin} data-origin={l.origin}>{l.text || " "}{"\n"}</span>)}</pre>
          ) : <p className="field-help">{t("emptyResult")}</p>}
        </div>
      )}
    </li>
  );
}
