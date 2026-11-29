"use client";
import { useEffect, useState } from "react";
import type { DiffFile } from "./diff-core";
import { parseDiff } from "./diff-core";

let worker: Worker | null | undefined;
let seq = 0;
const pending = new Map<number, { ok: (f: DiffFile[]) => void; fail: (e: unknown) => void }>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL("./diff-worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number; files?: DiffFile[]; error?: string }>) => {
      const p = pending.get(e.data.id); if (!p) return; pending.delete(e.data.id);
      if (e.data.files) p.ok(e.data.files); else p.fail(new Error(e.data.error));
    };
    worker.onerror = () => { for (const p of pending.values()) p.fail(new Error("worker")); pending.clear(); worker = null; };
  } catch { worker = null; }
  return worker;
}

/** Parses and highlights a diff off the main thread (main-thread fallback when Workers are blocked). Parsed (unhighlighted)
 *  files show at once, so the list never waits on the highlighter. */
export function useRenderedDiff(text: string): { files: DiffFile[]; highlighting: boolean; ms: number | null } {
  const [state, setState] = useState<{ files: DiffFile[]; highlighting: boolean; ms: number | null }>(() => ({ files: parseDiff(text), highlighting: !!text, ms: null }));
  useEffect(() => {
    let live = true;
    const t0 = performance.now();
    setState({ files: parseDiff(text), highlighting: !!text, ms: null });
    if (!text) return;
    const done = (files: DiffFile[]) => { if (live) setState({ files, highlighting: false, ms: Math.round(performance.now() - t0) }); };
    const w = getWorker();
    if (w) {
      const id = ++seq;
      pending.set(id, { ok: done, fail: () => { void import("./diff-worker").then((m) => done(m.renderDiff(text))); } });
      w.postMessage({ id, text });
    } else void import("./diff-worker").then((m) => done(m.renderDiff(text)));
    return () => { live = false; };
  }, [text]);
  return state;
}
