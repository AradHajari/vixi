// The offline queue and unsent drafts on this phone (AsyncStorage), over the pure rules in ./outbox.
import { useMemo, useSyncExternalStore } from "react";
import { cacheStore } from "../storage";
import {
  claim as claimE, complete as completeE, rebind as rebindE, discard as discardE, enqueue as enqueueE, forSession, getDraft, getDraftFiles, parseDrafts, parseQueue, recover, release as releaseE,
  retryNow as retryE, setDraft as setDraftE, wake as wakeE, type DraftFile, type Drafts, type OutboxEntry,
} from "./outbox";
import { append, clearLog, entryFor, parseLog, type ApprovalLogEntry } from "./trustLog";
import type { ApprovalChoice, ApprovalRequest } from "@hermes/client";

const QUEUE_KEY = "hermes.outbox.v1";
const DRAFT_KEY = "hermes.drafts.v1";
const LOG_KEY = "hermes.trustlog.v1";

let queue: OutboxEntry[] = [];
let drafts: Drafts = {};
let log: ApprovalLogEntry[] = [];
let loaded: Promise<void> | null = null;
/** Bumped by clearTrustData: loads/saves that started before a sign-out must not repopulate the stores. */
let generation = 0;
const mountedChats = new Map<string | null, number>();
/** A chat screen registers while it is open so the app-level flusher leaves that chat's sends to it. Returns the unregister. */
export function registerChat(sessionId: string | null): () => void {
  mountedChats.set(sessionId, (mountedChats.get(sessionId) ?? 0) + 1);
  return () => { const n = (mountedChats.get(sessionId) ?? 1) - 1; if (n <= 0) mountedChats.delete(sessionId); else mountedChats.set(sessionId, n); };
}
export const isChatMounted = (sessionId: string | null) => mountedChats.has(sessionId);
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const sub = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** Loads everything once (idempotent). Entries left "sending" by a closed app come back queued and flagged for a transcript check. */
export function loadTrustStores(): Promise<void> {
  return (loaded ??= (async () => {
    const gen = generation;
    const [q, d, l] = await Promise.all([cacheStore.get<unknown>(QUEUE_KEY), cacheStore.get<unknown>(DRAFT_KEY), cacheStore.get<unknown>(LOG_KEY)]);
    if (gen !== generation) return; // signed out while loading
    // Merge with anything enqueued while loading.
    const fromDisk = recover(parseQueue(q), Date.now());
    queue = fromDisk.reduce((acc, e) => enqueueE(acc, e), queue);
    drafts = { ...parseDrafts(d, Date.now()), ...drafts };
    log = parseLog(l);
    emit();
  })());
}

const saveQueue = () => void cacheStore.set(QUEUE_KEY, queue);
const setQueue = (next: OutboxEntry[]) => { if (next !== queue) { queue = next; saveQueue(); emit(); } };

export const outbox = {
  all: () => queue,
  enqueue: (e: OutboxEntry) => setQueue(enqueueE(queue, e)),
  /** Returns the entry if this caller now owns the send (it was first in line and not already in flight). */
  claim(id: string, now = Date.now(), force = false): OutboxEntry | null {
    const next = claimE(queue, id, now, { force });
    if (next === queue) return null;
    setQueue(next);
    return queue.find((x) => x.id === id) ?? null;
  },
  release: (id: string, r: Parameters<typeof releaseE>[2]) => setQueue(releaseE(queue, id, r)),
  complete: (id: string) => setQueue(completeE(queue, id)),
  rebind: (id: string, sessionId: string) => setQueue(rebindE(queue, id, sessionId)),
  discard: (id: string) => setQueue(discardE(queue, id)),
  retryNow: (id: string, now = Date.now()) => setQueue(retryE(queue, id, now)),
  wake: (now = Date.now()) => setQueue(wakeE(queue, now)),
};

/** This chat's waiting messages, oldest first (null = the new-chat screen). Re-renders when the queue changes. */
export function useOutbox(sessionId: string | null): OutboxEntry[] {
  const q = useSyncExternalStore(sub, () => queue, () => queue);
  return useMemo(() => forSession(q, sessionId), [q, sessionId]);
}
export const useOutboxCount = () => useSyncExternalStore(sub, () => queue.length, () => queue.length);

// ---- drafts ----
const saveDrafts = () => void cacheStore.set(DRAFT_KEY, drafts);
export async function readDraft(key: string): Promise<string> { await loadTrustStores(); return getDraft(drafts, key, Date.now()); }
/** The files already uploaded for this draft (done chips to restore). */
export async function readDraftFiles(key: string): Promise<DraftFile[]> { await loadTrustStores(); return getDraftFiles(drafts, key, Date.now()); }
/** `files` undefined keeps the stored files (text-only save). */
export function writeDraft(key: string, text: string, files?: DraftFile[]) {
  const next = setDraftE(drafts, key, text, Date.now(), files);
  if (next !== drafts) { drafts = next; saveDrafts(); }
}

// ---- approval log ----
export const getApprovalLog = () => log;
export function recordApproval(a: ApprovalRequest, choice: ApprovalChoice, sessionId: string | null) {
  log = append(log, entryFor(a, choice, sessionId, Date.now()));
  void cacheStore.set(LOG_KEY, log);
}
export async function clearApprovalLog() { log = clearLog(); await cacheStore.remove(LOG_KEY); emit(); }

/** Sign-out: nothing typed or queued for this account stays on the phone. */
export async function clearTrustData() {
  generation++; queue = []; drafts = {}; log = []; loaded = null;
  await Promise.all([cacheStore.remove(QUEUE_KEY), cacheStore.remove(DRAFT_KEY), cacheStore.remove(LOG_KEY)]);
  emit();
}
