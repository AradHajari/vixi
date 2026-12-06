"use client";
// Public links for a file (docs/FILES.md §6): anyone with the URL can download it, no Vixi account needed. Control holds
// the links; the Files panel, the chat file card and the share_file tool card all use these pieces.
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { FILE_LINK_DEFAULT_DAYS, FILE_LINK_EXPIRY_DAYS, fileLinkState, type FileLink, type FileLinkExpiryDays } from "@hermes/protocol";
import { useApp } from "../app-root";
import { useLocale, useT } from "../../i18n/provider";
import { Modal, Skeleton, copyText, cx } from "../../ui";
import { Glyph, Spin } from "./glyphs";
import "./workspace.css";

const statusOf = (e: unknown) => (e && typeof e === "object" && "status" in e ? Number((e as { status: unknown }).status) : 0);
const codeOf = (e: unknown) => (e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code) : "");

export function useLinkDate() {
  const locale = useLocale();
  return useCallback((iso: string) => {
    try { return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(iso)); } catch { return iso.slice(0, 10); }
  }, [locale]);
}

/** One live link: the URL with Copy, "Expires … · Opened n times", and Stop sharing (with an inline confirm). */
export function LinkRow({ link, onStopped, compact }: { link: Pick<FileLink, "id" | "url" | "expiresAt"> & Partial<FileLink>; onStopped: (id: string) => void; compact?: boolean }) {
  // compact: the chat copy of a link (its open count isn't live there).
  const t = useT("app.workspace.files.link");
  const { client, toast } = useApp();
  const date = useLinkDate();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const copy = async () => { if (await copyText(link.url)) toast(t("copied"), "success"); };
  const stop = async () => {
    setBusy(true);
    try { await client.revokeFileLink(link.id); toast(t("stopped"), "success"); onStopped(link.id); }
    catch { toast(t("failed"), "error"); setBusy(false); }
  };
  return (
    <div className={cx(compact && "max-w-[520px]")} data-testid="file-link-row">
      <div className="flex items-center gap-2">
        <input readOnly value={link.url} aria-label={t("title")} onFocus={(e) => e.currentTarget.select()} className="input input-sm min-w-0 flex-1 truncate font-mono !text-fs-13" />
        <button type="button" className="btn btn-secondary shrink-0" onClick={() => void copy()}>
          <Glyph name="copy" size={16} />{t("copy")}
        </button>
      </div>
      <div className="mt-1.5 flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 px-0.5 text-fs-12 text-muted">
        <span className="tabular-nums">{compact ? t("expiresOn", { date: date(link.expiresAt) }) : t("meta", { date: date(link.expiresAt), opens: link.opens ?? 0 })}</span>
        {link.createdBy === "agent" && <span>{t("byVixi")}</span>}
        <span className="flex-1" />
        {confirm ? (
          <span className="flex items-center gap-2" role="group" aria-label={t("stopConfirm")}>
            <span className="text-text">{t("stopConfirm")}</span>
            <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => void stop()}>
              {busy ? <Spin size={12} /> : t("stop")}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirm(false)}>{t("cancel")}</button>
          </span>
        ) : (
          <button type="button" className="btn btn-ghost btn-sm -me-2 !text-danger-text" onClick={() => setConfirm(true)}>{t("stop")}</button>
        )}
      </div>
    </div>
  );
}

/** The sheet behind a file's link button: make a link (1 / 7 / 30 days) or copy and stop the active ones. */
export function ShareLinkSheet({ file, open, onClose, onChange }: { file: { id: string; name: string }; open: boolean; onClose: () => void; onChange?: (links: FileLink[]) => void }) {
  const t = useT("app.workspace.files.link");
  const { client, toast } = useApp();
  const [links, setLinks] = useState<FileLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState<FileLinkExpiryDays>(FILE_LINK_DEFAULT_DAYS as FileLinkExpiryDays);
  const [making, setMaking] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLinks(null); setError(null); setMaking(false);
    client.listFileLinks(file.id).then(
      (l) => { if (live) setLinks(l); },
      () => { if (live) { setLinks([]); setError(t("failed")); } },
    );
    return () => { live = false; };
  }, [open, client, file.id, t]);

  const update = (next: FileLink[]) => { setLinks(next); onChange?.(next); };
  const create = async () => {
    setCreating(true); setError(null);
    try {
      const link = await client.createFileLink(file.id, { expiresInDays: days });
      update([link, ...(links ?? [])]);
      setMaking(false);
      // One tap to a link in the clipboard: that is what the user came for.
      if (await copyText(link.url)) toast(t("copied"), "success");
    } catch (e) {
      setError(statusOf(e) === 409 || codeOf(e) === "too_many_links" ? t("tooMany") : t("failed"));
    } finally { setCreating(false); }
  };

  const active = links ?? [];
  const form = links !== null && (active.length === 0 || making);
  // Portalled to <body>: opened from a chat file card the sheet would sit inside the `.tvx-md` markdown root, whose
  // unlayered prose rules (h2 size and margins, p margins, font-size) beat the sheet's own utilities.
  if (typeof document === "undefined") return null;
  return createPortal(
    <Modal open={open} onClose={onClose} size="sm" title={t("title")} description={t("body", { name: file.name })}
      footer={form ? (
        <>
          {active.length > 0 && <button type="button" className="btn btn-ghost" onClick={() => setMaking(false)}>{t("cancel")}</button>}
          <button type="button" className="btn btn-primary" disabled={creating} onClick={() => void create()} data-testid="file-link-create">
            {creating && <Spin size={14} />}{t("create")}
          </button>
        </>
      ) : undefined}>
      <div className="space-y-3" data-testid="file-link-sheet">
        {links === null && <div aria-hidden><Skeleton className="h-9 !rounded-[10px]" /><Skeleton className="mt-2.5 h-3 w-2/3" /></div>}
        {active.map((l) => <LinkRow key={l.id} link={l} onStopped={(id) => update(active.filter((x) => x.id !== id))} />)}
        {form ? (
          <div className="flex items-center justify-between gap-3">
            <span className="text-fs-13 text-muted">{t("expiresIn")}</span>
            <div className="seg" role="radiogroup" aria-label={t("expiresIn")} style={{ ["--n" as string]: FILE_LINK_EXPIRY_DAYS.length, ["--i" as string]: Math.max(0, FILE_LINK_EXPIRY_DAYS.indexOf(days)) }}>
              <span className="seg-thumb" aria-hidden />
              {FILE_LINK_EXPIRY_DAYS.map((d) => (
                <button key={d} type="button" role="radio" className="seg-opt" aria-checked={days === d} onClick={() => setDays(d)}>{t(`expires${d}`)}</button>
              ))}
            </div>
          </div>
        ) : links !== null && (
          <button type="button" className="btn btn-ghost btn-sm -ms-2" onClick={() => setMaking(true)}>
            <Glyph name="link" size={14} />{t("another")}
          </button>
        )}
        {error && <p className="text-fs-13 text-danger-text" role="alert">{error}</p>}
      </div>
    </Modal>,
    document.body,
  );
}

/** "Public": this file has an active link anyone can open. */
export function PublicPill({ className }: { className?: string }) {
  const t = useT("app.workspace.files.link");
  return <span className={cx("badge badge-accent shrink-0", className)} data-testid="file-public-pill">{t("public")}</span>;
}

/** Link button for a file (Files panel tiles, chat file cards). */
export function ShareLinkButton({ file, className, onChange, size = 14 }: { file: { id: string; name: string }; className?: string; onChange?: (links: FileLink[]) => void; size?: number }) {
  const t = useT("app.workspace.files.link");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label={t("share")} title={t("share")} className={className}
        onClick={(e) => { e.stopPropagation(); setOpen(true); }} data-testid="file-link-button">
        <Glyph name="link" size={size} />
      </button>
      <ShareLinkSheet file={file} open={open} onClose={() => setOpen(false)} onChange={onChange} />
    </>
  );
}

/** Under a share_file tool step that made a public link: Copy and Stop sharing right in the chat. */
export function PublicLinkRow({ link }: { link: { id: string; url: string; expiresAt: string; fileId?: string } }) {
  const t = useT("app.workspace.files.link");
  const { client } = useApp();
  const [stopped, setStopped] = useState(false);
  // The tool result is a snapshot from when the link was made. Ask control whether it still works (it may have been stopped
  // from the Files panel, by Vixi, or by deleting the file) so a dead link is never offered for Copy.
  const [active, setActive] = useState<FileLink[] | null>(null);
  useEffect(() => {
    if (!link.fileId) return;
    let live = true;
    client.listFileLinks(link.fileId).then((l) => { if (live) setActive(l); }, () => {});
    return () => { live = false; };
  }, [client, link.fileId]);
  const state = stopped ? "stopped" : fileLinkState(link, active);
  if (state === "stopped") return <p className="text-fs-12 text-muted" data-testid="file-link-stopped">{t("stopped")}</p>;
  if (state === "expired") return <p className="text-fs-12 text-muted" data-testid="file-link-expired">{t("expired")}</p>;
  return <LinkRow link={link} onStopped={() => setStopped(true)} compact />;
}
