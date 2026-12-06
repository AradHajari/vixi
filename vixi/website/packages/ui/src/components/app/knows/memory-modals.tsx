"use client";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { ArchivedFact } from "@hermes/client";
import { factForYou } from "@hermes/protocol";
import { relativeTime } from "../../../lib/format";
import { errorMessage } from "../../../lib/hermes";
import { useLocale, useT } from "../../i18n/provider";
import { Empty, ErrorBox, Modal, Spinner } from "../../ui";
import { useApp } from "../app-root";
import { formatDay } from "../billing-banner";
import { Icon } from "../icons";
import { cleanPath, resetConfirmed } from "../knowledge-tree-logic";
import { Segmented } from "../page-kit";

const dayLabel = (day: string, locale: Parameters<typeof formatDay>[1]) => formatDay(/^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day}T12:00:00Z` : day, locale);

export type KnowsRun = (key: string, fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
type Run = KnowsRun;

export function ArchiveModal({ open, onClose, onChanged, onRestored }: { open: boolean; onClose: () => void; onChanged: () => void; onRestored: (path: string) => void }) {
  const t = useT("app.knows.memory");
  const sw = useT("app.knows.sweep");
  const common = useT("app.common");
  const { client, toast } = useApp();
  const locale = useLocale();
  const [rows, setRows] = useState<ArchivedFact[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ArchivedFact | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setRows(null); setErr(null); setDeleting(null);
    client.memoryArchive().then((r) => { if (live) setRows(r.archived ?? []); }).catch((e) => { if (live) setErr(errorMessage(e)); });
    return () => { live = false; };
  }, [open, client]);
  /** Old rows have no id: the sidecar takes the exact text instead. */
  const keyOf = (a: ArchivedFact) => a.id || a.text;
  const why = (a: ArchivedFact) =>
    a.why === "expired" ? t("whyExpired")
      : a.why === "replaced" ? (a.replaced_by ? t("whyReplaced", { text: a.replaced_by }) : t("whyReplacedPlain"))
        : a.why === "merged" ? (a.replaced_by ? t("whyMerged", { text: a.replaced_by }) : t("whyMergedPlain"))
          : a.why === "project" ? t("whyProject")
            : a.why === "review" ? (a.replaced_by ? sw("whyFixed", { text: a.replaced_by }) : sw("whyRemoved")) : "";
  const restore = async (a: ArchivedFact) => {
    setBusy(keyOf(a));
    try {
      const r = await client.restoreArchivedFact(keyOf(a));
      setRows(r.archived ?? []);
      toast(t("restored", { path: r.node.path }), "success");
      onChanged();
      if (!(r.archived ?? []).length) { onClose(); onRestored(r.node.path); }
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  const remove = async (a: ArchivedFact) => {
    setBusy(keyOf(a));
    try {
      const r = await client.deleteArchivedFact(keyOf(a));
      setRows(r.archived ?? []);
      setDeleting(null);
      toast(t("deletedForGood"), "success");
      onChanged();
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  // One dialog, two views: the list, or the "delete for good?" question about one row.
  if (deleting) {
    return (
      <Modal
        open={open} size="sm" onClose={() => !busy && setDeleting(null)} title={t("deleteForGoodTitle")} description={t("deleteForGoodBody")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setDeleting(null)} disabled={!!busy}>{common("cancel")}</button>
          <button type="button" className="btn btn-danger" disabled={!!busy} onClick={() => void remove(deleting)} data-testid="archive-delete-confirm">{busy && <Spinner />}{t("deleteForGood")}</button>
        </>}
      >
        <p dir="auto" className="kn-fact">{deleting.text}</p>
      </Modal>
    );
  }
  return (
    <Modal open={open} size="lg" onClose={onClose} title={t("archive")} description={t("archiveBody")}>
      {err && <ErrorBox>{err}</ErrorBox>}
      {!rows && !err && <div className="flex justify-center py-6"><Spinner /></div>}
      {rows?.length === 0 && <Empty icon={<Icon name="archive" />} title={t("archiveEmpty")} />}
      {rows && rows.length > 0 && (
        <ul className="group kn-archive" data-testid="memory-archive">
          {rows.map((a, i) => (
            <li key={`${keyOf(a)}-${i}`} className="group-row kn-row">
              <div className="kn-row-main">
                <p dir="auto" className="kn-fact">{factForYou(a.text)}</p>
                <div className="kn-meta"><bdi dir="ltr">{a.path}</bdi>{a.date && <span>{dayLabel(a.date, locale)}</span>}</div>
                {why(a) && <p dir="auto" className="kn-meta" data-testid="archive-why">{why(a)}</p>}
                <div className="kn-edit-bar">
                  <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => void restore(a)} data-testid="archive-restore">{busy === keyOf(a) && <Spinner />}{t("restore")}</button>
                  <button type="button" className="btn btn-ghost btn-sm kn-danger" disabled={!!busy} onClick={() => setDeleting(a)} data-testid="archive-delete">{t("deleteForGood")}</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export function AddFact({ open, initialPath, paths, run, onClose, onAdded }: { open: boolean; initialPath: string; paths: string[]; run: Run; onClose: () => void; onAdded: (p: string) => void }) {
  const t = useT("app.knows.memory");
  const common = useT("app.common");
  const { client } = useApp();
  const [path, setPath] = useState(initialPath);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setPath(initialPath); setText(""); } }, [open, initialPath]);
  const p = cleanPath(path);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!p || !text.trim() || busy) return;
    setBusy(true);
    const ok = await run("add", () => client.addMemoryFact(p, text.trim()), t("added"));
    setBusy(false);
    if (ok) { onAdded(p); onClose(); }
  };
  return (
    <Modal
      open={open} size="sm" onClose={() => !busy && onClose()} title={t("addFact")} description={t("pickHint")}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>{common("cancel")}</button>
        <button type="submit" form="new-fact" className="btn btn-primary" disabled={!p || !text.trim() || busy}>{busy && <Spinner />}{common("add")}</button>
      </>}
    >
      <form id="new-fact" onSubmit={submit} className="kn-form" data-testid="new-fact">
        <div>
          <label htmlFor="new-fact-text" className="label">{t("what")}</label>
          <input id="new-fact-text" dir="auto" className="input" placeholder={t("addFactPlaceholder")} value={text} onChange={(e) => setText(e.target.value)} autoFocus data-autofocus data-testid="add-fact" />
        </div>
        <div>
          <label htmlFor="new-fact-path" className="label">{t("where")}</label>
          <input id="new-fact-path" dir="ltr" className="input" list="memory-paths" placeholder="people/dana" value={path} onChange={(e) => setPath(e.target.value)} autoCapitalize="none" autoComplete="off" />
          <datalist id="memory-paths">{paths.map((x) => <option key={x} value={x} />)}</datalist>
          <p className="field-help">{t("whereHint")}</p>
        </div>
      </form>
    </Modal>
  );
}

/** "Move to…": pick a place from the tree, or (allowNew) type a new path. */
export function PathPicker({ open, onClose, title, description, options, allowNew, initial, onPick }: {
  open: boolean; onClose: () => void; title: string; description?: ReactNode; options: string[]; allowNew: boolean; initial: string;
  onPick: (path: string) => void | Promise<void>;
}) {
  const t = useT("app.knows");
  const common = useT("app.common");
  const [q, setQ] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setQ(initial); }, [open, initial]);
  const typed = cleanPath(q);
  const shown = options.filter((p) => !q.trim() || p.includes(q.trim().toLowerCase())).slice(0, 60);
  const pick = async (p: string) => { setBusy(true); try { await onPick(p); } finally { setBusy(false); } };
  return (
    <Modal
      open={open} onClose={onClose} title={title} description={description}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={onClose}>{common("cancel")}</button>
        {allowNew && <button type="button" className="btn btn-primary" disabled={!typed || busy} onClick={() => void pick(typed)} data-testid="path-pick-confirm">{busy && <Spinner />}{t("moveHere", { path: typed || "…" })}</button>}
      </>}
    >
      <label htmlFor="path-picker" className="label">{allowNew ? t("pathLabel") : t("pathPick")}</label>
      <input id="path-picker" dir="ltr" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="people/dana" autoFocus data-autofocus autoCapitalize="none" autoComplete="off" data-testid="path-picker"
        onKeyDown={(e) => { if (e.key === "Enter" && allowNew && typed) { e.preventDefault(); void pick(typed); } }} />
      <ul className="card kn-paths">
        {shown.length === 0 && <li className="menu-note">{allowNew ? t("pathNew") : t("pathNone")}</li>}
        {shown.map((p) => (
          <li key={p}><button type="button" disabled={busy} dir="ltr" className="menu-item" onClick={() => void pick(p)}><span className="kn-path">{p}</span></button></li>
        ))}
      </ul>
    </Modal>
  );
}

/** The quiet last row of the page: reset memory (confirmed by typing the word, undoable for 7 days). */
export function ResetRow({ onReset }: { onReset: (scope: "memory" | "memory+skills") => Promise<boolean> }) {
  const t = useT("app.knows.memory");
  const common = useT("app.common");
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<"memory" | "memory+skills">("memory");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const locale = useLocale();
  const resetWord = t("resetWord");
  return (
    <div className="kn-reset" id="memory-danger">
      <p className="group-detail">{t("resetHint")}</p>
      <button type="button" className="btn btn-danger-outline btn-sm" onClick={() => { setTyped(""); setScope("memory"); setOpen(true); }} data-testid="reset-open">{t("resetTitle")}</button>
      <Modal
        open={open} size="sm" onClose={() => !busy && setOpen(false)} title={t("resetModalTitle")} description={t("resetModalBody")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)} disabled={busy}>{common("cancel")}</button>
          <button type="button" className="btn btn-danger" disabled={busy || !resetConfirmed(typed, resetWord, locale)} data-testid="reset-confirm" onClick={async () => {
            setBusy(true);
            const ok = await onReset(scope);
            setBusy(false);
            if (ok) setOpen(false);
          }}>{busy && <Spinner />}{t("resetButton")}</button>
        </>}
      >
        <fieldset>
          <legend className="label">{t("resetWhat")}</legend>
          <div className="group">
            {(["memory", "memory+skills"] as const).map((s) => (
              <label key={s} className="group-row kn-radio">
                <input type="radio" name="reset-scope" value={s} checked={scope === s} onChange={() => setScope(s)} data-testid={`reset-scope-${s}`} />
                <span>{s === "memory" ? t("scopeMemory") : t("scopeAll")}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <label htmlFor="reset-typed" className="label kn-reset-label">{t("typeReset", { word: resetWord })}</label>
        <input id="reset-typed" className="input" autoComplete="off" autoCapitalize="characters" value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="reset-typed" />
        <p className="field-help">{t("resetUndoNote")}</p>
      </Modal>
    </div>
  );
}

