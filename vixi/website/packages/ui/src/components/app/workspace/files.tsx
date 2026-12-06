"use client";
// Files panel: files sent and made in this chat (client.listFiles({ sessionId })), as a grid or a list. Every file opens
// in the in-app preview (←/→ walk this list); "See all files" goes to the Files page.
import { useCallback, useEffect, useMemo, useState } from "react";
import { fileKindOf, type FileInfo } from "@hermes/client";
import Link from "../../../platform/router";
import type { FileLink } from "@hermes/protocol";
import { useApp } from "../app-root";
import { useT } from "../../i18n/provider";
import { FileCard, FilePreview, FileThumb, downloadFile, useKindLabel } from "../files-ui";
import { useWorkspace } from "./context";
import { Empty, Skeleton } from "../../ui";
import { Glyph, Spin, cx } from "./glyphs";
import { formatBytes } from "./model";
import { PublicPill, ShareLinkButton } from "./share-link";

type Dir = "all" | "in" | "out";
type State = { status: "loading" } | { status: "ready"; files: FileInfo[] } | { status: "unsupported" } | { status: "error"; message: string };

const status = (e: unknown) => (e && typeof e === "object" && "status" in e ? Number((e as { status: unknown }).status) : 0);

export function FilesPanel() {
  const t = useT("app.workspace.files");
  const tc = useT("app.common");
  const kindLabel = useKindLabel();
  const { client } = useApp();
  const w = useWorkspace();
  const sessionId = w.feed.sessionId;
  const [state, setState] = useState<State>({ status: "loading" });
  const [dir, setDir] = useState<Dir>("all");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [viewer, setViewer] = useState<number | null>(null);
  // Active public links by file id; null = this Vixi has no links API yet (older instance): the link button is hidden.
  const [links, setLinks] = useState<Record<string, FileLink[]> | null>({});

  const load = useCallback(async (quiet = false) => {
    if (!sessionId) { setState({ status: "ready", files: [] }); return; }
    if (!quiet) setState({ status: "loading" });
    try {
      const files = await client.listFiles({ sessionId, limit: 200 });
      setState({ status: "ready", files: [...files].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
    } catch (e) {
      const s = status(e);
      // Older instances don't have the files API yet.
      if (s === 404 || s === 405 || s === 501) setState({ status: "unsupported" });
      else setState({ status: "error", message: e instanceof Error ? e.message : t("loadError") });
    }
  }, [client, sessionId, t]);
  useEffect(() => { void load(); }, [load]);
  // A turn just finished: it may have made files.
  const streaming = w.feed.streaming;
  useEffect(() => { if (!streaming) void load(true); }, [streaming, load]);
  // Public links (docs/FILES.md §6): loaded with the list and after each turn (Vixi may have made one).
  const loadLinks = useCallback(async () => {
    try {
      const all = await client.listFileLinks();
      const by: Record<string, FileLink[]> = {};
      for (const l of all) (by[l.fileId] ??= []).push(l);
      setLinks(by);
    } catch (e) {
      const s = status(e);
      if (s === 404 || s === 405 || s === 501) setLinks(null);
    }
  }, [client]);
  useEffect(() => { if (!streaming) void loadLinks(); }, [streaming, loadLinks]);
  const setFileLinks = useCallback((id: string, l: FileLink[]) => setLinks((m) => (m ? { ...m, [id]: l } : m)), []);

  const files = useMemo(() => (state.status === "ready" ? state.files.filter((f) => dir === "all" || f.direction === dir) : []), [state, dir]);

  if (state.status === "loading") {
    return (
      <div className="p-4 pt-1" aria-busy="true" aria-label={t("loading")}>
        <Skeleton className="h-9 w-56 !rounded-[10px]" />
        <div className="mt-4 grid grid-cols-2 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i}><Skeleton className="aspect-[4/3] !rounded-[12px]" /><Skeleton className="mt-2.5 h-3 w-3/4" /><Skeleton className="mt-1.5 h-2.5 w-1/2" /></div>
          ))}
        </div>
      </div>
    );
  }
  if (state.status === "unsupported" || (state.status === "ready" && state.files.length === 0)) {
    return (
      <div className="vx-rise grid h-full place-items-center">
        <Empty icon={<Glyph name="folder" size={22} />} title={t("empty.title")}>{state.status === "unsupported" ? t("empty.unsupported") : t("empty.body")}</Empty>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="vx-rise grid h-full place-items-center">
        <Empty icon={<Glyph name="alert" size={22} />} title={state.message}
          action={<button type="button" className="btn btn-secondary" onClick={() => void load()}><Glyph name="reload" size={16} />{tc("retry")}</button>} />
      </div>
    );
  }

  const counts = { all: state.files.length, in: state.files.filter((f) => f.direction === "in").length, out: state.files.filter((f) => f.direction === "out").length };
  return (
    <div className="flex min-h-full flex-col">
      <div className="sticky top-0 z-[1] flex items-center gap-1 bg-bg px-4 pb-3 pt-1">
        <div className="seg min-w-0" role="radiogroup" aria-label={t("which")} style={{ ["--n" as string]: 3, ["--i" as string]: DIRS.indexOf(dir) }}>
          <span className="seg-thumb" aria-hidden />
          {([["all", t("all")], ["in", t("sent")], ["out", t("madeByVixi")]] as const).map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={dir === k} onClick={() => setDir(k)} disabled={k !== "all" && !counts[k]} className="seg-opt !px-2.5 disabled:opacity-40">
              <span className="truncate">{l}</span><span className="text-faint-text tabular-nums">{counts[k]}</span>
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <button type="button" className="icon-btn" aria-label={t("layout")} title={view === "grid" ? t("list") : t("grid")} onClick={() => setView(view === "grid" ? "list" : "grid")}>
          <Glyph key={view} name={view === "grid" ? "rows" : "grid"} size={18} className="vx-pop" />
        </button>
        <Link href="/app/files" className="icon-btn" aria-label={t("seeAll")} title={t("seeAll")} data-testid="files-see-all"><Glyph name="external" size={18} /></Link>
      </div>
      {view === "list" ? (
        <ul key="list" className="vx-stagger space-y-2 px-4 pb-6">
          {files.map((f, i) => (
            <li key={f.id}>
              <FileCard id={f.id} name={f.name} mime={f.mime} size={f.size} kind={f.kind} className="w-full" onOpen={() => setViewer(i)}
                isPublic={!!links?.[f.id]?.length} shareLink={links !== null} onLinksChange={(l) => setFileLinks(f.id, l)} />
            </li>
          ))}
        </ul>
      ) : (
        <ul key="grid" className="vx-stagger grid grid-cols-2 gap-x-3 gap-y-4 px-4 pb-6 @[560px]:grid-cols-3">
          {files.map((f, i) => {
            const kind = f.kind ?? fileKindOf(f.name, f.mime);
            return (
              <li key={f.id} className="group relative">
                <button type="button" className="ws-file-tile block w-full text-start" onClick={() => setViewer(i)} aria-label={t("view", { name: f.name })} title={t("view", { name: f.name })}>
                  <FileThumb id={f.id} hasThumb={f.hasThumb} name={f.name} mime={f.mime} kind={kind} badge className="ws-file-thumb" />
                  <span className="mt-2 block truncate px-0.5 text-fs-13 font-medium">{f.name}</span>
                  <span className="flex items-center gap-1.5 px-0.5 text-fs-12 text-muted">
                    <span className="min-w-0 truncate">{[kindLabel(kind), formatBytes(f.size), f.direction === "out" ? t("fromVixi") : ""].filter(Boolean).join(" · ")}</span>
                    {!!links?.[f.id]?.length && <PublicPill />}
                  </span>
                </button>
                <div className={cx("absolute end-2 top-2 flex gap-1.5 transition-opacity duration-200", "opacity-0 focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100")}>
                  {links !== null && <ShareLinkButton file={f} className={HOVER_BTN} size={14} onChange={(l) => setFileLinks(f.id, l)} />}
                  <DownloadButton file={f} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {viewer !== null && files[viewer] && (
        <FilePreview items={files} index={viewer} onClose={() => setViewer(null)} />
      )}
    </div>
  );
}

const DIRS: Dir[] = ["all", "in", "out"];
const HOVER_BTN = "icon-btn icon-btn-sm ws-float-btn";

function DownloadButton({ file }: { file: FileInfo }) {
  const t = useT("app.workspace.files");
  const { client, toast } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" aria-label={t("download", { name: file.name })} title={t("downloadTip")} disabled={busy}
      onClick={async () => { setBusy(true); try { await downloadFile(client, file); } catch (e) { toast(e instanceof Error ? e.message : t("downloadFailed"), "error"); } finally { setBusy(false); } }}
      className={HOVER_BTN}>
      {busy ? <Spin size={14} /> : <Glyph name="download" size={14} />}
    </button>
  );
}
