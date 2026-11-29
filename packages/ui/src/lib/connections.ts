"use client";
// The user's connections, shared by the Connections page and every Connect card in chat: one `client.connections()`
// per connectionsVersion (bumped by the WS `connection` event and after a connect/disconnect), patched in place from
// the event's body so a card turns "connected" the moment the sign-in lands. Many cards cost one fetch.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Connection, HermesClient } from "@hermes/client";
import { useApp } from "../components/app/app-root";
import { errorMessage } from "./hermes";
import { connectionText } from "./proto-text";
import { uiLocale } from "./ui-text";

interface Entry { client: HermesClient; version: number; list: Connection[] | null; error: string | null; promise: Promise<void> | null }
let entry: Entry | null = null;
const subs = new Set<() => void>();
const emit = () => { for (const fn of subs) fn(); };

function load(client: HermesClient, version: number, force = false): void {
  if (!force && entry && entry.client === client && entry.version === version && (entry.promise || entry.list)) return;
  const keep = entry?.client === client ? entry.list : null;
  const e: Entry = { client, version, list: keep, error: null, promise: null };
  entry = e;
  e.promise = client.connections().then(
    (list) => { if (entry === e) { e.list = list; e.error = null; emit(); } },
    (err) => { if (entry === e) { e.error = errorMessage(err); emit(); } },
  ).finally(() => { e.promise = null; });
}

const changed = new Map<string, number>();
/** When this app last saw connection `id` change (a `connection` event or a sign-in started here); null if never. */
export const connectionChangedAt = (id: string): number | null => changed.get(id) ?? null;

/** Updates one connection in the shared list right away (a `connection` event body, or "connecting" on start). */
export function patchConnection(c: Partial<Connection> & { id: string }): void {
  changed.set(c.id, Date.now());
  if (!entry?.list || !entry.list.some((x) => x.id === c.id)) { emit(); return; }
  entry.list = entry.list.map((x) => (x.id === c.id ? { ...x, ...c } : x));
  emit();
}

const isConn = (v: unknown): v is Connection => !!v && typeof v === "object" && typeof (v as Connection).id === "string" && typeof (v as Connection).state === "string";

/** A connection with its catalog copy in the app language (plus the English, for search). */
export type LocalConnection = ReturnType<typeof connectionText<Connection>>;

/** The live connection list in the app language (null while loading), its load error, and a forced reload. */
export function useConnections(): { list: LocalConnection[] | null; error: string | null; reload: () => void } {
  const { client, connectionsVersion, onEvent } = useApp();
  const [, setTick] = useState(0);
  useEffect(() => {
    const fn = () => setTick((n) => n + 1);
    subs.add(fn);
    return () => { subs.delete(fn); };
  }, []);
  useEffect(() => { load(client, connectionsVersion); }, [client, connectionsVersion]);
  useEffect(() => onEvent("connection", (body) => { if (isConn(body)) patchConnection(body); }), [onEvent]);
  const reload = useCallback(() => load(client, connectionsVersion, true), [client, connectionsVersion]);
  const mine = entry && entry.client === client ? entry : null;
  const raw = mine?.list ?? null;
  const locale = uiLocale();
  const list = useMemo(() => raw?.map(connectionText) ?? null, [raw, locale]); // eslint-disable-line react-hooks/exhaustive-deps -- uiText reads the module-level locale
  return { list, error: mine?.error ?? null, reload };
}

export { connectedCountOf, connectionRank } from "./connections-rank";
