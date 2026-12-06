"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { eduApi, type EduApi } from "@hermes/client/edu/api"; // not the barrel: the chat loads this (sf3-bundle)
import { useApp } from "../../app/app-root";
import { errorMessage } from "../../../lib/hermes";

/** Typed education API for the signed-in user (contract §2). */
export function useEdu(): EduApi {
  const { client } = useApp();
  return useMemo(() => eduApi(client), [client]);
}

/** `status`: the HTTP status of the last failed load (403/404 → the friendly no-access page, see LoadState). */
export interface Loaded<T> { data: T | null; error: string | null; status: number | null; loading: boolean; reload: () => Promise<void>; setData: (f: T | ((d: T | null) => T)) => void }

/** Loads once per `key` (null = wait). Keeps showing old data while reloading. */
export function useLoad<T>(key: string | null, load: () => Promise<T>): Loaded<T> {
  const [data, setDataState] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null);
  const [loading, setLoading] = useState(!!key);
  const fn = useRef(load);
  fn.current = load;
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (!key) return;
    const n = ++seq.current;
    setLoading(true);
    try {
      const d = await fn.current();
      if (n === seq.current) { setDataState(d); setError(null); setStatus(null); }
    } catch (e) {
      if (n === seq.current) { setError(errorMessage(e)); setStatus((e as { status?: number }).status ?? null); }
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [key]);
  useEffect(() => { setDataState(null); void reload(); }, [reload]);
  const setData = useCallback((f: T | ((d: T | null) => T)) => setDataState((d) => (typeof f === "function" ? (f as (d: T | null) => T)(d) : f)), []);
  return { data, error, status, loading, reload, setData };
}
