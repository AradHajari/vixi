"use client";
// Diff viewer: split or unified, syntax highlighted in a worker, virtualized, unchanged runs folded, per-file and per-hunk
// stage / revert, inline comments that become composer chips, keyboard next/prev file (n / p) and split toggle (s).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n/provider";
import { Icon } from "../icons";
import { Skeleton, cx } from "../../ui";
import { buildRows, foldKey, rowHeight, type DiffFile, type DiffLine, type Row } from "./diff-core";
import { useRenderedDiff } from "./use-diff";
import { VirtualList, type VirtualHandle } from "./virtual-list";
import "./code.css";

export interface DiffComment { id: string; path: string; line: number; side: "old" | "new"; text: string }
export type DiffMode = "unified" | "split";

export interface DiffViewerProps {
  diff: string;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  mode: DiffMode;
  onMode: (m: DiffMode) => void;
  /** Staging: present when the diff is of the working tree (stage) or the index (unstage). */
  stage?: { staged: boolean; onFile: (path: string) => void; onHunk: (file: DiffFile, hunk: number) => void; onRevertHunk: (file: DiffFile, hunk: number) => void };
  comments: DiffComment[];
  onComment: (c: Omit<DiffComment, "id">) => void;
  /** Called with the measured parse + highlight time of the diff (speed budget evidence). */
  onMeasured?: (ms: number) => void;
}

const MARK: Record<DiffLine["kind"], string> = { ctx: " ", add: "+", del: "-" };

export function DiffViewer(p: DiffViewerProps) {
  const t = useT("app.code.diff");
  const { files, highlighting, ms } = useRenderedDiff(p.diff);
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const [draft, setDraft] = useState<{ path: string; line: number; side: "old" | "new" } | null>(null);
  const handle = useRef<VirtualHandle>(null);
  const rows = useMemo(() => buildRows(files, { mode: p.mode, opened, collapsedFiles: collapsed }), [files, p.mode, opened, collapsed]);
  const fileRowIdx = useMemo(() => rows.flatMap((r, i) => (r.t === "file" ? [i] : [])), [rows]);
  const [cur, setCur] = useState(0);
  const commentAt = useMemo(() => { const m = new Set<string>(); for (const c of p.comments) m.add(`${c.path}:${c.side}:${c.line}`); return m; }, [p.comments]);
  const { onMeasured } = p;
  useEffect(() => { if (ms !== null) onMeasured?.(ms); }, [ms, onMeasured]);

  const go = useCallback((d: number) => {
    const n = Math.min(Math.max(cur + d, 0), Math.max(fileRowIdx.length - 1, 0));
    setCur(n); handle.current?.scrollToIndex(fileRowIdx[n] ?? 0);
  }, [cur, fileRowIdx]);

  if (p.error) return <div className="cd-state" role="alert"><Icon name="alert" className="size-6" /><p>{p.error}</p>{p.onRetry && <button className="btn btn-secondary btn-sm" onClick={p.onRetry}>{t("retry")}</button>}</div>;
  if (p.loading) return <div className="cd-skel" aria-busy="true" aria-label={t("loading")}>{Array.from({ length: 9 }, (_, i) => <Skeleton key={i} className="cd-skel-row" />)}</div>;
  if (!files.length) return <div className="cd-state"><Icon name="check-circle" className="size-6" /><p>{t("empty")}</p></div>;

  const code = (l: DiffLine | null) => (l?.html !== undefined ? <span dangerouslySetInnerHTML={{ __html: l.html || " " }} /> : <span>{l?.text || " "}</span>);
  const gutter = (f: DiffFile, l: DiffLine | null) => {
    if (!l) return <span className="cd-no" />;
    const side: "old" | "new" = l.kind === "del" ? "old" : "new";
    const no = side === "old" ? l.oldNo : l.newNo;
    const has = no !== null && commentAt.has(`${f.path}:${side}:${no}`);
    return (
      <span className="cd-no">
        <button className="cd-cbtn" aria-label={t("commentOn", { line: no ?? 0 })} onClick={() => no !== null && setDraft({ path: f.path, line: no, side })} data-has={has || undefined}>{has ? <i className="cd-dot" /> : "+"}</button>
        <span aria-hidden>{no ?? ""}</span>
      </span>
    );
  };

  const render = (r: Row) => {
    if (r.t === "file") {
      const f = files[r.file];
      const isCollapsed = collapsed.has(r.file);
      return (
        <div className="cd-file" data-active={fileRowIdx[cur] === rows.indexOf(r) || undefined}>
          <button className="icon-btn icon-btn-sm" aria-expanded={!isCollapsed} aria-label={t(isCollapsed ? "expand" : "collapse", { path: f.path })} onClick={() => setCollapsed((s) => { const n = new Set(s); if (n.has(r.file)) n.delete(r.file); else n.add(r.file); return n; })}>
            <Icon name="chevron-down" className={cx("size-4 cd-chev", isCollapsed && "cd-chev-closed")} />
          </button>
          <span className={cx("cd-status", `cd-${f.status}`)} title={t(`status.${f.status}`)}>{f.status === "added" ? "A" : f.status === "deleted" ? "D" : f.status === "renamed" ? "R" : "M"}</span>
          <span className="cd-path" title={f.path}>{f.oldPath ? `${f.oldPath} → ` : ""}{f.path}</span>
          <span className="cd-stat"><b className="cd-plus">+{f.additions}</b> <b className="cd-minus">-{f.deletions}</b></span>
          {p.stage && <button className="btn btn-ghost btn-sm" onClick={() => p.stage!.onFile(f.path)}>{t(p.stage.staged ? "unstageFile" : "stageFile")}</button>}
        </div>
      );
    }
    if (r.t === "hunk") {
      const f = files[r.file];
      return (
        <div className="cd-hunk">
          <span className="cd-hunk-h">{r.header}</span>
          {p.stage && (
            <span className="cd-hunk-a">
              <button className="btn btn-ghost btn-sm" onClick={() => p.stage!.onHunk(f, r.hunk)}>{t(p.stage.staged ? "unstageHunk" : "stageHunk")}</button>
              {!p.stage.staged && <button className="btn btn-ghost btn-sm cd-danger" onClick={() => p.stage!.onRevertHunk(f, r.hunk)}>{t("revertHunk")}</button>}
            </span>
          )}
        </div>
      );
    }
    if (r.t === "fold") {
      return <button className="cd-fold" onClick={() => setOpened((s) => new Set(s).add(foldKey(r.file, r.hunk, r.from)))}><Icon name="chevron-down" className="size-3.5" />{t("unchanged", { count: r.count })}</button>;
    }
    const f = files[r.file];
    if (r.t === "line") {
      const l = r.line;
      return <div className={cx("cd-line", `cd-${l.kind}`)}>{gutter(f, l)}<span className="cd-mark" aria-hidden>{MARK[l.kind]}</span><code className="cd-code hljs">{code(l)}</code></div>;
    }
    return (
      <div className="cd-pair">
        <div className={cx("cd-line", r.left ? `cd-${r.left.kind}` : "cd-empty")}>{gutter(f, r.left)}<code className="cd-code hljs">{code(r.left)}</code></div>
        <div className={cx("cd-line", r.right ? `cd-${r.right.kind}` : "cd-empty")}>{gutter(f, r.right)}<code className="cd-code hljs">{code(r.right)}</code></div>
      </div>
    );
  };

  return (
    <div className="cd" data-mode={p.mode} onKeyDown={(e) => {
      if ((e.target as HTMLElement).tagName === "TEXTAREA") return;
      if (e.key === "n") { e.preventDefault(); go(1); } else if (e.key === "p") { e.preventDefault(); go(-1); } else if (e.key === "s") { e.preventDefault(); p.onMode(p.mode === "split" ? "unified" : "split"); }
    }}>
      <div className="cd-bar">
        <span className="cd-sum">{t("summary", { files: files.length, add: files.reduce((a, f) => a + f.additions, 0), del: files.reduce((a, f) => a + f.deletions, 0) })}</span>
        {highlighting && <span className="cd-hl">{t("highlighting")}</span>}
        <div className="seg cd-seg" style={{ ["--n" as string]: 2, ["--i" as string]: p.mode === "split" ? 1 : 0 }} role="group" aria-label={t("view")}>
          <span className="seg-thumb" />
          <button className="seg-opt" aria-pressed={p.mode === "unified"} title={`${t("unified")} (S)`} onClick={() => p.onMode("unified")}>{t("unified")}</button>
          <button className="seg-opt" aria-pressed={p.mode === "split"} title={`${t("split")} (S)`} onClick={() => p.onMode("split")}>{t("split")}</button>
        </div>
        <span className="cd-nav">
          <button className="icon-btn icon-btn-sm" aria-label={t("prevFile")} title={`${t("prevFile")} (P)`} aria-keyshortcuts="p" onClick={() => go(-1)}><Icon name="up" className="size-4" /></button>
          <button className="icon-btn icon-btn-sm" aria-label={t("nextFile")} title={`${t("nextFile")} (N)`} aria-keyshortcuts="n" onClick={() => go(1)}><Icon name="down" className="size-4" /></button>
        </span>
      </div>
      <div className="cd-body">
        <VirtualList className="cd-list" items={rows} height={rowHeight} render={render} handleRef={handle} label={t("diff")} />
        {draft && <CommentBox key={`${draft.path}${draft.line}${draft.side}`} where={`${draft.path}:${draft.line}`} onCancel={() => setDraft(null)} onSave={(text) => { p.onComment({ path: draft.path, line: draft.line, side: draft.side, text }); setDraft(null); }} />}
      </div>
    </div>
  );
}

function CommentBox({ where, onSave, onCancel }: { where: string; onSave: (text: string) => void; onCancel: () => void }) {
  const t = useT("app.code.diff");
  const [v, setV] = useState("");
  return (
    <form className="cd-comment card-raised vx-pop" onSubmit={(e) => { e.preventDefault(); if (v.trim()) onSave(v.trim()); }}>
      <div className="cd-comment-h"><Icon name="bubble" className="size-4" /><span>{where}</span></div>
      <textarea className="textarea" autoFocus rows={3} value={v} placeholder={t("commentPlaceholder")} aria-label={t("commentLabel")} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") onCancel(); if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && v.trim()) onSave(v.trim()); }} />
      <div className="cd-comment-a"><button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>{t("cancel")}</button><button type="submit" className="btn btn-primary btn-sm" disabled={!v.trim()}>{t("addToMessage")}</button></div>
    </form>
  );
}

/** Review comments waiting in the composer: one chip each, removable; sent with the next message. */
export function ReviewChips({ comments, onRemove }: { comments: DiffComment[]; onRemove: (id: string) => void }) {
  const t = useT("app.code.diff");
  if (!comments.length) return null;
  return (
    <ul className="cd-chips" aria-label={t("chips")}>
      {comments.map((c) => (
        <li key={c.id} className="chip" title={c.text}>
          <Icon name="bubble" className="size-3.5" />
          <span className="cd-chip-t">{c.path.split("/").pop()}:{c.line}</span>
          <span className="cd-chip-x">{c.text}</span>
          <button className="icon-btn icon-btn-sm" aria-label={t("removeChip")} title={t("removeChip")} onClick={() => onRemove(c.id)}><Icon name="x" className="size-3.5" /></button>
        </li>
      ))}
    </ul>
  );
}
