// Showing and opening stored files (`hermes-file:<id>`). Phones load images straight from the edge with the auth
// headers; the web build fetches the bytes and uses an object URL (an <img> can't send headers).
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { openFile as openStoredFile } from "./fileCache";
import { hermes } from "./hermes";

export type ImageSrc = { uri: string; headers?: Record<string, string> };
const webCache = new Map<string, Promise<string>>();

function webObjectUrl(id: string, thumb: boolean): Promise<string> {
  const k = `${id}:${thumb ? "t" : "f"}`;
  let p = webCache.get(k);
  if (!p) {
    p = hermes.fetchFile(id, { thumb }).then((r) => r.blob()).then((b) => URL.createObjectURL(b));
    p.catch(() => webCache.delete(k));
    webCache.set(k, p);
  }
  return p;
}

/** Image source for a stored file (thumbnail by default), or null while it loads / when it can't. */
export function useFileImage(id: string | null | undefined, thumb = true): ImageSrc | null {
  const [src, setSrc] = useState<ImageSrc | null>(null);
  useEffect(() => {
    if (!id) { setSrc(null); return; }
    let alive = true;
    if (Platform.OS === "web") void webObjectUrl(id, thumb).then((uri) => { if (alive) setSrc({ uri }); }).catch(() => { if (alive) setSrc(null); });
    else void hermes.authHeaders().then((headers) => { if (alive) setSrc({ uri: hermes.fileUrl(id, { thumb }), headers }); }).catch(() => undefined);
    return () => { alive = false; };
  }, [id, thumb]);
  return src;
}

/** Opens a stored file: a download on web; on phones the system preview (Quick Look) or the share sheet (Save to Files). */
export async function openFile(id: string, name: string, mime?: string): Promise<void> {
  if (Platform.OS === "web") {
    const r = await hermes.fetchFile(id, { download: true });
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a");
    a.href = url; a.download = name; a.rel = "noopener"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return;
  }
  await openStoredFile(id, { name, mime: mime ?? "" });
}

/**
 * Screenshots Hermes' cloud browser saves on the instance (`screenshot_path`, overwritten on every capture): each
 * step's image is registered (files/resolve) and loaded once, as soon as it is the newest, and cached by step.
 * Phones get a data URL (an <Image> source needs no auth headers then); web gets an object URL. Fails soft.
 */
const shotCache = new Map<string, Promise<string | null>>();
/** The instance has no files store yet (resolve keeps failing with 404/501): stop asking for this app session. */
let shotsUnavailable = false;
let shotMisses = 0;
const onShotError = (key: string, e: { status?: number }) => {
  if (e?.status === 404 || e?.status === 501) { if (++shotMisses >= 2 || e.status === 501) shotsUnavailable = true; }
  shotCache.delete(key); // retried later (unless the store is missing)
  return null;
};
function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}
export function useResolvedShots<F extends { image?: string; imagePath?: string; imageCallId?: string }>(frames: F[], live: boolean): F[] {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const latest = [...frames].reverse().find((f) => f.imagePath && f.imageCallId)?.imageCallId;
  const keys = [...new Set(frames.map((f) => f.imageCallId).filter((k): k is string => !!k && (shotCache.has(k) || (live && k === latest))))];
  const sig = keys.join(",");
  useEffect(() => {
    let alive = true;
    for (const key of keys) {
      let p = shotCache.get(key);
      if (!p) {
        const path = frames.find((f) => f.imageCallId === key)?.imagePath;
        if (!path || shotsUnavailable) continue;
        p = hermes.resolveFile(path)
          .then((info) => hermes.fetchFile(info.id))
          .then((r) => r.blob())
          .then((b) => { shotMisses = 0; return Platform.OS === "web" ? URL.createObjectURL(b) : blobToDataUrl(b); })
          .catch((e: { status?: number }) => onShotError(key, e));
        shotCache.set(key, p);
      }
      void p.then((u) => { if (alive && u) setUrls((m) => (m[key] === u ? m : { ...m, [key]: u })); });
    }
    return () => { alive = false; };
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  return frames.map((f) => (!f.image && f.imageCallId && urls[f.imageCallId] ? { ...f, image: urls[f.imageCallId] } : f));
}
