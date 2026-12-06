"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "../../i18n/provider";
import { ErrorBox, Spinner } from "../../ui";

/* ------------------------------------------------------------------ loading (the instance may be asleep) */

/** Loads `fn` once (and on reload). `slow` turns on after 1.5 s: the instance is probably waking. */
export function useLoad<T>(fn: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [slow, setSlow] = useState(false);
  const gen = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const reload = useCallback(async (quiet = false) => {
    const g = ++gen.current;
    if (!quiet) { setLoading(true); setFailed(false); }
    const timer = setTimeout(() => { if (g === gen.current) setSlow(true); }, 1500);
    try {
      const d = await fnRef.current();
      if (g === gen.current) { setData(d); setFailed(false); }
    } catch {
      if (g === gen.current) setFailed(true);
    } finally {
      clearTimeout(timer);
      if (g === gen.current) { setLoading(false); setSlow(false); }
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  return { data, setData, failed, loading, slow, reload };
}

/** Skeleton while loading (with a quiet "waking" line when it takes long), one plain sentence and Retry when it failed. */
export function LoadGate({ load, skeleton, children }: { load: { data: unknown; failed: boolean; loading: boolean; slow: boolean; reload: () => Promise<void> }; skeleton: ReactNode; children: ReactNode }) {
  const t = useT("app.knows");
  if (load.data) return <>{children}</>;
  if (load.failed) return <ErrorBox onRetry={() => void load.reload()}>{t("loadError")}</ErrorBox>;
  if (!load.loading) return null;
  return (
    <>
      {skeleton}
      <p className="kn-waking" data-on={load.slow} role="status" data-testid={load.slow ? "knows-waking" : undefined}>
        {load.slow && <><Spinner /><span><span className="kn-waking-title">{t("waking")}</span> {t("wakingHint")}</span></>}
      </p>
    </>
  );
}

