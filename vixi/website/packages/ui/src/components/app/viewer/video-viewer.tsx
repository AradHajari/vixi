"use client";
// Video: the poster frame (the instance's cached thumbnail) shows at once with a Play button. Play streams the file with
// Range requests from a signed edge URL (client.mediaUrl, docs/MEDIA.md "Playback": a 4 GB film starts at once and seeks
// anywhere); an edge without signed URLs, or a stream the element rejects, falls back to fetching the bytes into a local
// blob with progress, a Retry on failure and the same Download button as every file.
import { useEffect, useRef, useState } from "react";
import { fileMediaPath } from "@hermes/client";
import { errorMessage } from "../../../lib/hermes";
import { useApp } from "../app-root";
import { useFileUrl } from "../file-data";

type State = { k: "idle" } | { k: "loading"; pct: number } | { k: "ready"; url: string; streamed?: boolean } | { k: "error"; message: string };

export function VideoViewer({ id, size, labels, onDeleted }: { id: string; size?: number; labels: { play: string; retry: string; loading: string }; onDeleted: () => void }) {
  const { client } = useApp();
  const poster = useFileUrl(id, { thumb: true, allowFull: false });
  const [state, setState] = useState<State>({ k: "idle" });
  const ctrl = useRef<AbortController | null>(null);
  const url = useRef<string | null>(null);

  useEffect(() => () => { ctrl.current?.abort(); if (url.current) URL.revokeObjectURL(url.current); }, []);

  const play = async () => {
    setState({ k: "loading", pct: 0 });
    try {
      setState({ k: "ready", url: await client.mediaUrl(fileMediaPath(id)), streamed: true });
    } catch {
      await load();
    }
  };

  const load = async () => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setState({ k: "loading", pct: 0 });
    try {
      const res = await client.fetchFile(id, { signal: c.signal });
      const total = Number(res.headers.get("content-length")) || size || 0;
      const reader = res.body?.getReader();
      if (!reader) { url.current = URL.createObjectURL(await res.blob()); setState({ k: "ready", url: url.current }); return; }
      const parts: Uint8Array[] = [];
      let got = 0, last = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value); got += value.length;
        const now = performance.now();
        if (total && now - last > 150) { last = now; setState({ k: "loading", pct: Math.min(99, Math.round((got / total) * 100)) }); }
      }
      url.current = URL.createObjectURL(new Blob(parts as BlobPart[], { type: res.headers.get("content-type") ?? "video/mp4" }));
      setState({ k: "ready", url: url.current });
    } catch (e) {
      if (c.signal.aborted) return;
      if ((e as { status?: number } | null)?.status === 404) return onDeleted();
      setState({ k: "error", message: errorMessage(e) });
    }
  };

  if (state.k === "ready") {
    // eslint-disable-next-line jsx-a11y/media-has-caption
    return <video src={state.url} poster={poster.url ?? undefined} controls autoPlay playsInline className="files-preview-video" onClick={(e) => e.stopPropagation()}
      onError={state.streamed ? () => void load() : undefined} />;
  }
  return (
    <div className="files-preview-videobox" onClick={(e) => e.stopPropagation()} data-busy={state.k === "loading" || undefined}>
      {poster.url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={poster.url} alt="" className="files-preview-poster" draggable={false} />
      ) : poster.error ? null /* no poster (media downloads have no thumbnail): the black box, not a shimmer that never ends */
        : <span className="files-thumb-shimmer files-preview-poster" />}
      {state.k === "loading" ? (
        <span className="files-preview-videostate" role="status">{labels.loading} {state.pct ? `${state.pct}%` : ""}</span>
      ) : (
        <button type="button" className="files-preview-play" onClick={play}>{state.k === "error" ? labels.retry : labels.play}</button>
      )}
      {state.k === "error" && <span className="files-preview-videostate" role="alert">{state.message}</span>}
    </div>
  );
}
