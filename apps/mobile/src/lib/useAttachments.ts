// Composer attachments: uploads start as soon as files are picked; remove aborts (cancel); retry re-uploads (docs/FILES.md §5).
import { fileKindOf } from "@hermes/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { localSize, rangeReader } from "./fileCache";
import { attachProblem, type Attachment } from "./files";
import { hermes } from "./hermes";
import { isOnline } from "./trust/netState";
import type { SentFile } from "./useChat";

export interface PickedFile { uri: string; name: string; size?: number | null; mime?: string | null; blob?: Blob }

let seq = 0;
const OFFLINE = "You're offline. Retry when you're back online.";
const FAILED = "Couldn't upload. Check your connection and retry.";

/** The server's reason when it gave one (too large, no space), else a plain line. */
function uploadError(e: unknown): string {
  const status = (e as { status?: number } | null)?.status;
  if (status === 413) return "This file is too large.";
  if (status === 507) return "Your storage is full. Remove some files and retry.";
  if (status === 401 || status === 403) return "Your session expired. Sign in again and retry.";
  return FAILED;
}

export function useAttachments(sessionId: string | null) {
  const [items, setItems] = useState<Attachment[]>([]);
  const aborts = useRef(new Map<string, AbortController>());
  const sid = useRef(sessionId);
  sid.current = sessionId;
  const current = useRef(items);
  current.current = items;
  const patch = (key: string, p: Partial<Attachment>) => setItems((list) => list.map((a) => (a.key === key ? { ...a, ...p } : a)));

  const upload = useCallback((a: Attachment) => {
    if (!isOnline()) { patch(a.key, { status: "error", error: OFFLINE }); return; }
    const ac = new AbortController();
    aborts.current.set(a.key, ac);
    patch(a.key, { status: "uploading", sent: 0, error: undefined });
    // Native: a ranged reader (one <= 8 MiB slice in memory at a time). Web: the picked File itself.
    const reader = a.blob ? null : rangeReader(a.uri);
    let last = 0;
    hermes.uploadFile({ name: a.name, size: a.size, mime: a.mime || undefined, data: a.blob ?? reader!.read }, {
      sessionId: sid.current ?? undefined, signal: ac.signal,
      onContentCheck: (warning) => { if (!ac.signal.aborted) patch(a.key, { warning: warning ?? undefined }); },
      onProgress: (sent) => { const now = Date.now(); if (now - last > 120 || sent === a.size) { last = now; patch(a.key, { sent }); } },
    }).then(
      (info) => { if (!ac.signal.aborted) patch(a.key, { status: "done", sent: a.size, info, name: info.name, kind: info.kind, mime: info.mime }); },
      (e) => { if (!ac.signal.aborted) patch(a.key, { status: "error", error: isOnline() ? uploadError(e) : OFFLINE }); },
    ).finally(() => {
      reader?.close();
      if (aborts.current.get(a.key) === ac) aborts.current.delete(a.key);
    });
  }, []);

  const add = useCallback((files: PickedFile[]) => {
    const list: Attachment[] = files.map((f) => {
      const size = f.size && f.size > 0 ? f.size : f.blob ? f.blob.size : localSize(f.uri);
      const mime = f.mime ?? "";
      const name = f.name || "file";
      const problem = attachProblem({ name, size });
      return { key: `att${++seq}`, uri: f.uri, name, size, mime, kind: fileKindOf(name, mime), status: problem ? "error" : "uploading", sent: 0, ...(problem ? { error: problem } : {}), ...(f.blob ? { blob: f.blob } : {}) };
    });
    if (!list.length) return;
    setItems((cur) => [...cur, ...list]);
    for (const a of list) if (a.status === "uploading") upload(a);
  }, [upload]);

  /** Files that are already uploaded (an edited unsent message): shown as finished chips, sent by id. */
  const addUploaded = useCallback((infos: SentFile[]) => {
    const list = infos.map((i): Attachment => ({ key: `att${++seq}`, uri: i.local ?? "", name: i.name, size: i.size, mime: i.mime, kind: i.kind, status: "done", sent: i.size, info: i }));
    setItems((cur) => [...cur, ...list]);
  }, []);

  const remove = useCallback((key: string) => {
    aborts.current.get(key)?.abort();
    aborts.current.delete(key);
    setItems((list) => list.filter((x) => x.key !== key));
  }, []);

  const retry = useCallback((key: string) => {
    const a = current.current.find((x) => x.key === key);
    if (a && a.status === "error" && !attachProblem(a)) upload(a);
  }, [upload]);

  /** Takes the finished uploads for sending and clears the tray. */
  const take = useCallback((): SentFile[] => {
    const done = current.current.filter((a) => a.status === "done" && a.info);
    for (const ac of aborts.current.values()) ac.abort();
    aborts.current.clear();
    setItems([]);
    return done.map((a) => ({ ...a.info!, ...(a.kind === "image" && a.uri ? { local: a.uri } : {}) }));
  }, []);

  useEffect(() => () => { for (const ac of aborts.current.values()) ac.abort(); }, []);

  return { items, add, addUploaded, remove, retry, take };
}
