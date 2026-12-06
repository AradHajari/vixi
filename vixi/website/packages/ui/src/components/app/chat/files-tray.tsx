"use client";
// The files a finished answer made or cites, in one tray under it (two or more): icon or thumbnail, name, size, Open
// (the preview walks all of them with the arrow keys) and Download. The cards in the text stay; the tray is the
// one place to see and grab everything. Reads the ids from the answer's own text (`hermes-file:<id>` links).
import { useMemo, useState } from "react";
import { fileKindOf, formatBytes, hermesFileIds } from "@hermes/client";
import { errorMessage } from "../../../lib/hermes";
import { useT } from "../../i18n/provider";
import { useApp } from "../app-root";
import { downloadFile, useFileMeta } from "../file-data";
import { FilePreview, type PreviewItem } from "../file-preview-lazy";
import { DownloadGlyph, FileThumb } from "../file-thumb";
import "../viewer/reader.css";

/** Ids that already stand as a file card in the text: a paragraph holding only `hermes-file:` links (how Markdown makes a card). */
export function cardIdsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const para of text.split(/\n\s*\n/)) {
    const rest = para.replace(/(?<!!)\[[^\]]*\]\(hermes-file:(f_[a-z2-7]{20})[^)]*\)/g, (_m, id: string) => { out.add(id); return ""; });
    if (rest.trim()) for (const m of para.matchAll(/(?<!!)\[[^\]]*\]\(hermes-file:(f_[a-z2-7]{20})[^)]*\)/g)) out.delete(m[1]!);
  }
  return out;
}

export function FilesTray({ text }: { text: string }) {
  const ids = useMemo(() => hermesFileIds(text), [text]);
  const cards = useMemo(() => cardIdsOf(text), [text]);
  // One file, or every file already a card in the text: nothing to add.
  if (ids.length < 2 || ids.every((id) => cards.has(id))) return null;
  return <Tray ids={ids.slice(0, 24)} />;
}

function Tile({ id, onOpen }: { id: string; onOpen: () => void }) {
  const { client, toast } = useApp();
  const t = useT("app.files");
  const meta = useFileMeta(id);
  const name = meta?.name ?? "";
  const kind = meta ? meta.kind ?? fileKindOf(meta.name, meta.mime) : "other";
  return (
    <li className="pr-tile" data-loading={!meta || undefined}>
      <button type="button" className="pr-tile-main" onClick={onOpen} disabled={!meta} aria-label={name ? t("open", { name }) : undefined}>
        <FileThumb id={id} name={name} mime={meta?.mime} kind={kind} size={meta?.size} className="pr-tile-thumb" />
        <span className="pr-tile-text"><span dir="auto">{name || "…"}</span><small>{meta ? formatBytes(meta.size) : ""}</small></span>
      </button>
      {meta && (
        <button type="button" className="pr-tile-dl" aria-label={t("download", { name })} title={t("downloadTitle")}
          onClick={async () => { try { await downloadFile(client, { id, name }); } catch (e) { toast(errorMessage(e), "error"); } }}>
          <DownloadGlyph className="size-[16px]" />
        </button>
      )}
    </li>
  );
}

function Tray({ ids }: { ids: string[] }) {
  const tp = useT("app.files.preview.tray");
  const [open, setOpen] = useState<number | null>(null);
  const [items, setItems] = useState<PreviewItem[]>([]);
  const { client } = useApp();
  const show = async (i: number) => {
    // Names and sizes come from the same cache the tiles use; the preview needs them all at once.
    const metas = await Promise.all(ids.map((id) => client.fileMeta(id).catch(() => null)));
    setItems(ids.map((id, k) => ({ id, name: metas[k]?.name ?? id, mime: metas[k]?.mime, size: metas[k]?.size, kind: metas[k]?.kind })));
    setOpen(i);
  };
  return (
    <>
      <ul className="pr-tray" aria-label={tp("label")} data-testid="files-tray">
        {ids.map((id, i) => <Tile key={id} id={id} onOpen={() => void show(i)} />)}
      </ul>
      {open !== null && items.length > 0 && <FilePreview items={items} index={open} onClose={() => setOpen(null)} />}
    </>
  );
}
