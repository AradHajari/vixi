"use client";
// "3 files changed +12 −3" under a turn that changed files (docs/CODING.md "File change history"). Expands to the file
// list; a file opens its unified diff (lazy, GET …/changes/:cid/diff). Undo (Redo once undone): a conflict asks to undo
// the later changes too, files changed since ask to overwrite, a busy chat says to wait. Records come with the history
// and are refetched after each turn (chat.tsx); instances without the route give [] and nothing shows.
import { createContext, useCallback, useContext, useId, useMemo, useState, type ReactNode } from "react";
import {
  changeOutcome, changeTotals, changesByTurn, diffLines, realChanges,
  type ChangeAsk, type ChangeDiff, type ChangeFile, type ChangeRecord, type HermesClient,
} from "@hermes/client";
import type { UiMessage } from "../../../lib/chat";
import { useT } from "../../i18n/provider";
import { Modal, Spinner, cx } from "../../ui";
import { ToolGlyph, UiGlyph } from "./tool-icons";
import { Collapse } from "./tools";

interface ChangesApi {
  byTurn: Map<string, ChangeRecord>;
  client: HermesClient;
  sessionId: string | null;
  /** A turn is running in this chat: undo/redo would answer busy. */
  busy: boolean;
  refresh: () => Promise<void>;
}
const Ctx = createContext<ChangesApi | null>(null);

export function ChangesProvider({ client, sessionId, messages, changes, busy, refresh, children }: {
  client: HermesClient; sessionId: string | null; messages: UiMessage[]; changes: ChangeRecord[]; busy: boolean; refresh: () => Promise<void>; children: ReactNode;
}) {
  const byTurn = useMemo(() => changesByTurn(messages, changes, (m) => ({ text: m.content, at: m.sentAt ?? null })), [messages, changes]);
  const value = useMemo(() => ({ byTurn, client, sessionId, busy, refresh }), [byTurn, client, sessionId, busy, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The change card of the assistant turn `turnId`, or nothing. */
export function ChangesCard({ turnId }: { turnId: string }) {
  const api = useContext(Ctx);
  const rec = api?.byTurn.get(turnId);
  const files = useMemo(() => (rec ? realChanges(rec.files) : []), [rec]);
  // Scratch files, generated PDFs and images, and +0 −0 are not "files changed": no card (docs/CODING.md).
  if (!api || !rec || !files.length) return null;
  return <Card api={api} rec={{ ...rec, files }} />;
}

function Card({ api, rec }: { api: ChangesApi; rec: ChangeRecord }) {
  const t = useT("app.chat.changes");
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [ask, setAsk] = useState<ChangeAsk | null>(null);
  const undone = rec.state === "undone";
  const tot = changeTotals(rec);
  const listId = useId();

  const run = useCallback(async (opts: { cascade?: boolean; force?: boolean } = {}) => {
    const sid = api.sessionId;
    if (!sid) return;
    setAsk(null); setNote(null);
    if (api.busy || !rec.undoable) { setNote(t("busy")); return; }
    setPending(true);
    const r = undone ? await api.client.redoChange(sid, rec.id, { force: opts.force }) : await api.client.undoChange(sid, rec.id, opts);
    const next = changeOutcome(r, { cascade: opts.cascade, redo: undone });
    if (next.kind === "done" || (next.kind === "note" && next.note === "gone")) await api.refresh();
    setPending(false);
    if (next.kind === "ask") setAsk(next.ask);
    else if (next.kind === "note") setNote(t(next.note));
  }, [api, rec.id, rec.undoable, undone, t]);

  const confirm = () => {
    if (!ask) return;
    void (ask.kind === "cascade" ? run({ cascade: true }) : run({ cascade: ask.cascade, force: true }));
  };

  return (
    <div className="card vc vx-rise" data-testid="changes-card" data-state={rec.state}>
      <div className="vc-head">
        <span className="tile" aria-hidden><ToolGlyph name="file-edit" /></span>
        <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)} className="vc-head-text flex items-center gap-2 text-start">
          <span className="min-w-0">
            <span className={cx("vc-title block truncate", undone && "text-muted line-through")} data-testid="changes-summary">{t("summary", { count: tot.files })}</span>
            <span className="vc-sub block tabular-nums"><span className="text-success-text">+{tot.added}</span> <span className="text-danger-text">−{tot.removed}</span>{note && <span role="status" data-testid="changes-note"> · {note}</span>}</span>
          </span>
          <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />
        </button>
        {undone && <span className="badge">{t("undone")}</span>}
        <button type="button" disabled={pending} onClick={() => void run()} data-testid={undone ? "changes-redo" : "changes-undo"} className="btn btn-secondary btn-sm">
          {pending ? <Spinner className="size-3.5" /> : <ToolGlyph name="undo" className={cx("size-4", undone && "-scale-x-100")} />}
          {undone ? t("redo") : t("undo")}
        </button>
      </div>
      <Collapse open={open} id={listId}>
        <div className="vc-body">
          <ul className="vc-rows" aria-label={t("listLabel")}>
            {rec.files.map((f) => <FileRow key={f.path} api={api} rec={rec} f={f} />)}
            {rec.truncated && <li className="vc-row text-fs-13 text-muted">{t("moreFiles")}</li>}
          </ul>
        </div>
      </Collapse>
      <Modal
        open={!!ask} size="sm" onClose={() => setAsk(null)}
        title={ask?.kind === "cascade" ? t("confirmCascade", { count: ask.count }) : ask?.redo ? t("confirmForceRedo") : t("confirmForce")}
        description={ask?.kind === "cascade" ? t("confirmCascadeBody") : t("confirmForceBody")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setAsk(null)}>{t("cancel")}</button>
          <button type="button" className="btn btn-primary" onClick={confirm} data-testid="changes-confirm">
            {ask?.kind === "cascade" ? t("undoAll") : ask?.redo ? t("redoAnyway") : t("undoAnyway")}
          </button>
        </>}
      />
    </div>
  );
}

const STATUS_GLYPH = { added: "+", modified: "~", deleted: "−" } as const;

function FileRow({ api, rec, f }: { api: ChangesApi; rec: ChangeRecord; f: ChangeFile }) {
  const t = useT("app.chat.changes");
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<ChangeDiff | "error" | null>(null);
  const slash = f.path.lastIndexOf("/");
  const toggle = () => {
    setOpen((o) => !o);
    if (diff && diff !== "error") return;
    const sid = api.sessionId;
    if (!sid) return;
    setDiff(null);
    api.client.changeDiff(sid, rec.id, f.path).then(setDiff, () => setDiff("error"));
  };
  return (
    <li data-testid="changes-file" data-status={f.status} className="relative [&+li]:before:absolute [&+li]:before:inset-x-3 [&+li]:before:top-0 [&+li]:before:h-px [&+li]:before:bg-border [&+li]:before:content-['']">
      <button type="button" aria-expanded={open} onClick={toggle} title={f.path} className="vc-row">
        <span aria-label={t(f.status)} title={t(f.status)} className={cx("badge !h-5 !w-5 justify-center !px-0 font-mono", f.status === "added" ? "badge-success" : f.status === "deleted" ? "badge-danger" : "")}>{STATUS_GLYPH[f.status]}</span>
        <span className="vc-row-text font-mono text-fs-13" dir="ltr">
          {slash > 0 && <span className="text-muted">{f.path.slice(0, slash + 1)}</span>}
          <span className={cx("text-text", f.status === "deleted" && "line-through")}>{f.path.slice(slash + 1)}</span>
        </span>
        {f.binary ? <span className="vc-row-meta">{t("binaryShort")}</span> : (
          <span className="vc-row-meta"><span className="text-success-text">+{f.added}</span> <span className="text-danger-text">−{f.removed}</span></span>
        )}
        <UiGlyph name="chevron" className="ct-chev" strokeWidth={2} />
      </button>
      {open && <DiffView d={diff} />}
    </li>
  );
}

const MAX_LINES = 2000;   // DOM rows; the server already caps a diff at 200 KB
const MAX_COLS = 2000;

function DiffView({ d }: { d: ChangeDiff | "error" | null }) {
  const t = useT("app.chat.changes");
  const all = useMemo(() => (d && d !== "error" ? diffLines(d.diff) : []), [d]);
  const lines = useMemo(() => all.slice(0, MAX_LINES).map((l) => (l.text.length > MAX_COLS ? { ...l, text: l.text.slice(0, MAX_COLS) + "…" } : l)), [all]);
  if (d === null) return <p className="flex items-center gap-2 px-3 pb-3 text-fs-13 text-muted"><Spinner className="size-3.5" />{t("loadingDiff")}</p>;
  if (d === "error") return <p className="px-3 pb-3 text-fs-13 text-danger-text">{t("diffFailed")}</p>;
  if (d.binary || !lines.length) return <p className="px-3 pb-3 text-fs-13 text-muted">{d.binary ? t("binary") : t("noDiff")}</p>;
  return (
    <div className="card vx-fade mx-2 mb-2 overflow-hidden !rounded-[var(--r-md)]" data-testid="changes-diff">
      <div className="max-h-[340px] overflow-auto" dir="ltr">
        <pre className="min-w-max py-2 font-mono text-fs-13 leading-5">
          {lines.map((l, i) => (
            <div key={i} className={cx("whitespace-pre px-3",
              l.kind === "add" ? "bg-success-soft text-success-text" : l.kind === "del" ? "bg-danger-soft text-danger-text" : l.kind === "hunk" || l.kind === "meta" ? "text-muted" : "text-text")}
            >{l.text || " "}</div>
          ))}
        </pre>
      </div>
      {(d.truncated || all.length > lines.length) && <p className="border-t border-border px-3 py-2 text-fs-13 text-muted">{t("diffTruncated")}</p>}
    </div>
  );
}
