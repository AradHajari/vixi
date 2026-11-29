"use client";
// Full-size image view, progressive: a 32 px blur-up placeholder (~300 B) at once, then the rendition sized for this screen
// (pickWidth: smallest cached width covering the box at the device pixel ratio), then the 2048 px one in the background when
// it is sharper. Each step is decoded off-screen (img.decode) before it replaces the last, so there is never a blank frame or
// a half-painted picture. The box has the picture's aspect ratio from the first frame, so nothing shifts. Renditions are the
// server's cached, immutable WebP files (`/img?w=`); the app fetches them with the bearer and keeps the blob URLs in
// file-data's cache, so reopening an image is instant.
import { useEffect, useState, type ReactNode } from "react";
import { useFileUrl } from "../file-data";
import { fitBox, pickWidth, wantsHiRes } from "./image-pick";

type Why = "deleted" | "failed";

export function ImageViewer({ id, src, name, width, height, fallback }: {
  id?: string; src?: string; name: string; width?: number; height?: number; fallback: (why: Why) => ReactNode;
}) {
  const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  const vw = typeof innerWidth === "number" ? innerWidth : 1280;
  const vh = typeof innerHeight === "number" ? innerHeight : 800;
  const want = pickWidth(Math.max(vw, vh * (width && height ? width / height : 1.33)), dpr, width && height ? Math.max(width, height) : undefined);
  const lq = useFileUrl(src ? "" : id ?? "", { width: 32 });
  const mid = useFileUrl(src ? "" : id ?? "", { width: want });
  const [shown, setShown] = useState<string | null>(src ?? null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(width && height ? { w: width, h: height } : null);
  const saveData = typeof navigator !== "undefined" && !!(navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
  const hi = useFileUrl(src || !id || !mid.url || !wantsHiRes(want, natural, saveData) ? "" : id, { width: 2048 });

  // Swap to a better picture only once it has decoded.
  const best = src ?? (hi.url || mid.url || null);
  useEffect(() => {
    if (!best || best === shown) return;
    let live = true;
    const im = new Image();
    im.src = best;
    const done = () => { if (live) { setShown(best); if (!natural && im.naturalWidth) setNatural({ w: im.naturalWidth, h: im.naturalHeight }); } };
    if (im.decode) im.decode().then(done, done); else im.onload = done;
    return () => { live = false; };
  }, [best, shown, natural]);

  const error = !src && (mid.error || lq.error) && !shown;
  if (error) return fallback((mid.status || lq.status) === 404 ? "deleted" : "failed");
  const box = fitBox(natural?.w, natural?.h, Math.min(vw, 1600) - 32, vh - 120);
  return (
    <div className="files-viewer-imgbox" style={{ width: box.w, height: box.h }} onClick={(e) => e.stopPropagation()} data-ready={shown ? true : undefined}>
      {lq.url && !shown && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={lq.url} alt="" className="files-viewer-lq" draggable={false} onLoad={(e) => { const t = e.currentTarget; if (!natural && t.naturalWidth) setNatural({ w: t.naturalWidth * 125, h: t.naturalHeight * 125 }); }} /> /* ratio only: the placeholder is 32 px */
      )}
      {!shown && <span className="files-thumb-shimmer files-viewer-skeleton" />}
      {shown && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={shown} alt={name || ""} className="files-viewer-img" draggable={false} decoding="async"
          onLoad={(e) => { const t = e.currentTarget; if (!natural && t.naturalWidth) setNatural({ w: t.naturalWidth, h: t.naturalHeight }); }} />
      )}
    </div>
  );
}
