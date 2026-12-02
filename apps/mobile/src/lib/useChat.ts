// Chat hook: loads a session (cached first), streams turns over SSE via HermesClient.chat, supports stop.
// Cross-device: a run already live on the session (started here earlier, on another device or by vixi-node) is
// followed with client.attach and the same reducer; Stop always calls stopRun(runId) because closing a stream no longer ends a run.
import { friendly } from "./chatErrors";
import {
  HermesApiError, continuedFrom, editRefusal, followCursor, editSteer as editSteerText, holdSteers, nextQueued, pendingSteerOf, releaseHeld, removeSteer, restoreSteers, setSteerState, steerItem, steersAfterTurn, steersToKeep, storedUserId,
  type ApprovalChoice, type ApprovalRequest, type ChangeRecord, type ChatEvent, type FileInfo, type HeldSteerState, type Session, type SteerItem,
} from "@hermes/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { beginBusy } from "./busy";
import { setPrefill } from "./composerPrefill";
import { thinkingOnce, withThinking } from "./thinkingPref";
import { hermes } from "./hermes";
import { swarmClose, swarmOpen, swarmRefresh, swarmTap } from "./swarm";
import { TRANSCRIPT_POLL_LIMIT, TRANSCRIPT_POLL_MS, browsingAfter, nextPollLimit, transcriptPollDue, waitRunsEnded } from "@hermes/client";
import { cacheStore } from "./storage";
import { CLOUD_ORIGIN, eventRunId, isActiveState, isRunning, isTerminalEvent, originLabel, originOf, pendingApprovalEvent, runActiveId, runIdOf, type SessionOrigin } from "./liveSessions";
import { getState, refreshSessions, upsertSession, useStore } from "./store";
import { isNetworkError } from "./trust/network";
import { isOnline, markOffline, markOnline, useOnline } from "./trust/netState";
import { alreadyDelivered, blockedBy, newEntry, nextDue, nextDueAt, type OutboxEntry } from "./trust/outbox";
import { outbox, recordApproval, registerChat, useOutbox } from "./trust/outboxStore";
import { isWaking, transient } from "./trust/flusher";
import { toMs } from "./format";
import { nt } from "../components/chat/notices";
import { alignRunStart, applyEvent, assistantTurn, carryApprovals, contentText, finish, keepOutcome, lostTurn, markInterrupted, mergeTranscript, messagesToTurns, newId, seedFollowedRun, setApproval, tappedOutcome, type Turn, type TurnAttachment, userTurn } from "./turns";

/** A file uploaded from the composer, sent with the message. `local`: preview URI on this device. */
export type SentFile = FileInfo & { local?: string };

const NO_CHANGES: ChangeRecord[] = [];
const msgKey = (id: string) => `hermes.msgs2.${id}`;
const steerKey = (id: string) => `hermes.steers.${id}`;

/** A queued message shown in the thread like a sent one, with a delivery caption. */
export function queuedTurn(e: OutboxEntry, blocked = false): Turn {
  const atts: TurnAttachment[] | undefined = e.files?.map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, local: f.local }));
  return { ...userTurn(e.text, atts), id: e.id, ...(hermes.deviceId ? { fromDevice: hermes.deviceId } : {}), delivery: e.state === "failed" ? "failed" : e.state === "sending" ? "sending" : blocked ? "blocked" : "queued" };
}

/** Why an edit / branch was refused (same English as the web app's app.chat.edit, so the catalog translates it). */
const EDIT_COPY = {
  busy: "Vixi is still working in this chat. Stop it first, or wait until it’s done.",
  helpersBusy: "Vixi’s helpers are still working in this chat. Stop them first.",
  cantEdit: "This message can’t be changed anymore.",
} as const;

export function titleFrom(text: string) {
  const t = text.replace(/^\[voice\]\s*/i, "").replace(/\s+/g, " ").trim();
  return t.length > 48 ? t.slice(0, 47) + "…" : t || "New chat";
}

/** Whether the session has a live run, from the sessions list. Not loaded yet (cold open / deep link): treat it as live so an unanswered last call is not flashed as Stopped; the list arriving re-derives the turns. */
function runningFor(id: string | null): boolean {
  const row = getState().sessions.find((x) => x.id === id);
  return row ? isRunning(row) : true;
}

export function useChat(initialSessionId: string | null, opts: {
  onDelta?: (t: Turn) => void; onDone?: (t: Turn) => void;
  /** Runs (awaited) after a new chat's session is created, before the first message: e.g. apply its approval mode. */
  onSessionCreated?: (sessionId: string) => Promise<void> | void;
} = {}) {
  const [sessionId, setSessionId] = useState<string | null>(initialSessionId);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [loading, setLoading] = useState(!!initialSessionId);
  const [error, setError] = useState<string | null>(null);
  /** The saved chat could not be loaded (and nothing is cached): the screen shows an error with Retry, not the new-chat prompt. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  /** The chat's file change records (docs/CODING.md): with the history, and again after each turn ends. */
  const [changes, setChanges] = useState<{ sid: string; list: ChangeRecord[] }>({ sid: "", list: [] });
  const abortRef = useRef<AbortController | null>(null);
  const liveRef = useRef<Turn | null>(null);
  const frame = useRef<number | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  /** The run shown live now (sent here or attached): Stop and approvals target it. */
  const runRef = useRef<{ runId: string | null; stopRequested: boolean } | null>(null);
  /** Set while following a run this hook did not start (attach stream). */
  const attachRef = useRef<AbortController | null>(null);
  /** "MacBook Pro" / "Vixi cloud" while an attached run is live (the screen shows "Running on <name>"). */
  const [runningOn, setRunningOn] = useState<string | null>(null);
  /** Messages sent while a turn ran (@hermes/client chat-edit.ts): queued as the next message, or steered in by Send now. */
  const [steers, setSteers] = useState<SteerItem<HeldSteerState>[]>([]);
  const steersRef = useRef(steers);
  steersRef.current = steers;
  /** The queued message being edited in place: the queue waits for it (Save or Cancel). */
  const [editingSteer, setEditingSteer] = useState<string | null>(null);
  /** Items read back from the phone: the chat's turn may still run (not followed here yet), so the instance is asked
   *  before the first of them goes. */
  const restoredSteers = useRef(new Set<string>());
  const checkingRun = useRef<string | null>(null);
  /** The chat whose kept queue has been read back: only then is it written (an empty list must not wipe it first). */
  const [steersLoaded, setSteersLoaded] = useState<string | null>(null);
  // Each chat's queue is kept on the phone, so leaving the chat or the app closing does not lose what you typed.
  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    void cacheStore.get<unknown>(steerKey(sessionId)).then((raw) => {
      if (!alive) return;
      const kept = restoreSteers(raw).filter((x) => x.sessionId === sessionId);
      for (const k of kept) restoredSteers.current.add(k.id);
      setSteers((l) => [...l, ...kept.filter((k) => !l.some((x) => x.id === k.id))]);
      setSteersLoaded(sessionId);
    });
    return () => { alive = false; };
  }, [sessionId]);
  useEffect(() => {
    if (!sessionId || steersLoaded !== sessionId) return;
    void cacheStore.set(steerKey(sessionId), steersToKeep(steers.filter((x) => x.sessionId === sessionId)));
  }, [steers, sessionId, steersLoaded]);
  /** Chats whose turn took a steer: the stored transcript (your steer as its own message) replaces the view at the end. */
  const reloadAfter = useRef(new Set<string>());
  /** A turn of `sid` ended: what it read is in its transcript; text it took but never read is queued as the next message. */
  const turnEnded = useRef((sid: string, e: ChatEvent) => {
    if (steersRef.current.some((x) => x.sessionId === sid && x.state === "delivered")) reloadAfter.current.add(sid);
    const pending = pendingSteerOf(e);
    setSteers((l) => steersAfterTurn(l, sid, pending));
  }).current;

  // Instant open from cache, then the network.
  useEffect(() => {
    if (!initialSessionId) return;
    let alive = true;
    setLoadError(null);
    void cacheStore.get<Turn[]>(msgKey(initialSessionId)).then((c) => { if (alive && c?.length) { setTurns((cur) => (cur.length ? cur : c)); setLoading(false); } }).catch(() => {});
    hermes.history(initialSessionId, { changes: true })
      .then((h) => {
        if (!alive) return;
        setChanges({ sid: initialSessionId, list: h.changes });
        setLoadError(null); swarmOpen(initialSessionId, h.messages.some((m) => JSON.stringify(m).includes("delegate_task"))); const t = messagesToTurns(h.messages, h.runs, { running: runningFor(initialSessionId) }); setTurns((cur) => (cur.some((x) => x.status === "streaming") ? cur : t)); void cacheStore.set(msgKey(initialSessionId), t.slice(-60));
        // History first, then follow a run that is still going (from any device).
        void attachLive.current(initialSessionId);
      })
      .catch((e) => { if (alive) setLoadError(e instanceof Error && e.message ? e.message : "Couldn't load this chat."); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [initialSessionId, reloadKey]);
  const reload = useCallback(() => { setLoading(true); setReloadKey((k) => k + 1); }, []);

  useEffect(() => () => { abortRef.current?.abort(); attachRef.current?.abort(); attachRef.current = null; }, []);
  // Leaving the chat (or switching to another) stops its helper-run poll; the next chat opens the store itself.
  useEffect(() => { const id = sessionId; return () => { if (id) swarmClose(id); }; }, [sessionId]);

  const flush = useCallback(() => {
    frame.current = null;
    const live = liveRef.current;
    if (!live) return;
    setTurns((cur) => cur.map((t) => (t.id === live.id ? live : t)));
    optsRef.current.onDelta?.(live);
  }, []);
  const schedule = useCallback(() => {
    if (frame.current == null) frame.current = requestAnimationFrame(flush);
  }, [flush]);

  /**
   * Follows the session's live run (same reducer as send). `knownRunId`: from a 409 run_active; otherwise the
   * session state says whether anything runs. Replays the journal for that run, then tails it until it ends;
   * approval cards come from the state's pending list (resolved ones in the replay are not shown as pending).
   */
  const attachLive = useRef(async (_sid: string, _knownRunId?: string | null) => {});
  attachLive.current = async (sid: string, knownRunId?: string | null) => {
    if (liveRef.current || attachRef.current) return;
    const ac = new AbortController();
    attachRef.current = ac;
    const st = await hermes.sessionState(sid).catch(() => null);
    const runId = knownRunId || st?.activeRunId || null;
    if (ac.signal.aborted || attachRef.current !== ac || liveRef.current || (sidRef.current && sidRef.current !== sid) || !runId || (st && !knownRunId && !isActiveState(st.runState))) {
      if (attachRef.current === ac) attachRef.current = null;
      // Nothing runs, but a restart cut the last turn off without a boundary row (killed): its notice and Continue.
      if (st?.interrupted && !runId && !liveRef.current && (!sidRef.current || sidRef.current === sid)) setTurns((cur) => markInterrupted(cur, st.interruptedReason));
      return;
    }
    const row = getState().sessions.find((x) => x.id === sid);
    const origin = (st?.origin as SessionOrigin | null | undefined) ?? originOf(row);
    setRunningOn(originLabel(origin) ?? "another device");
    let a = assistantTurn();
    for (const raw of st?.pendingApprovals ?? []) a = applyEvent(a, pendingApprovalEvent(raw));
    liveRef.current = a;
    runRef.current = { runId, stopRequested: false };
    // /state describes this run (a 409's knownRunId may be newer than it): its user bubble and the live turn land together.
    const runSt = st?.activeRunId === runId ? st : null;
    setTurns((cur) => seedFollowedRun(cur, a, runSt));
    const replayedTo = typeof st?.lastSeq === "number" ? st.lastSeq : 0;
    const endBusy = beginBusy();
    let ended = false;
    const end = (lost = false) => {
      if (ended) return;
      ended = true;
      endBusy();
      ac.abort();
      if (attachRef.current === ac) attachRef.current = null;
      if (frame.current != null) { cancelAnimationFrame(frame.current); frame.current = null; }
      const done = liveRef.current?.id === a.id ? liveRef.current : null;
      let outcome: Turn | null = null;
      if (done) {
        liveRef.current = null;
        runRef.current = null;
        const fin = done.status !== "streaming" ? done : lost ? lostTurn(done) : finish(done, "done");
        outcome = fin;
        setTurns((cur) => cur.map((t) => (t.id === fin.id ? fin : t)));
        optsRef.current.onDone?.(fin);
      }
      setRunningOn(null);
      // The stored transcript is the truth once the run is over (user message, tool results, final text).
      void hermes.history(sid).then((h) => {
        if (sidRef.current !== sid || liveRef.current) return;
        swarmRefresh();
        const fresh = keepOutcome(messagesToTurns(h.messages, h.runs), outcome);
        if (fresh.length) setTurns((cur) => { const t = carryApprovals(cur, fresh); void cacheStore.set(msgKey(sid), t.slice(-60)); return t; });
      }).catch(() => {});
      void refreshSessions();
    };
    attachEnd.current = () => end();
    const onEvent = (e: ChatEvent & { seq?: number }) => {
      if (ended || liveRef.current?.id !== a.id) return;
      if (swarmTap(sid, e)) return;
      const rid = eventRunId(e.raw);
      if (rid ? rid !== runId : typeof e.seq === "number" && e.seq <= replayedTo) return;
      // Pending approvals were seeded from the state; replayed requests may already be answered.
      if (e.type === "approval.request" && typeof e.seq === "number" && e.seq <= replayedTo) return;
      // The replay starts at this run's run.started (followCursor): it re-confirms the seeded bubble and drops the stored
      // copy of the in-progress turn; the live one rebuilds it.
      if (e.type === "run.started") setTurns((cur) => alignRunStart(cur, a.id, e.raw));
      liveRef.current = applyEvent(liveRef.current, e);
      schedule();
      if (isTerminalEvent(e.type)) { turnEnded(sid, e); end(); }
    };
    // watchRun: a run that is gone without a terminal event ends the stream with a run_lost failure instead of spinning.
    try { await hermes.attach(sid, onEvent, { signal: ac.signal, after: followCursor(runSt, runId), watchRun: runId }); } catch { /* aborted or the instance went away */ }
    if (!ac.signal.aborted) { end(true); return; }
    if (ended) return;
    // Detached (chat closed or reset): drop the live view, the run itself keeps going.
    ended = true;
    endBusy();
    if (attachRef.current === ac) attachRef.current = null;
    if (liveRef.current?.id === a.id) { liveRef.current = null; runRef.current = null; }
    setRunningOn(null);
  };
  /** Ends the attached run view (terminal event, the list says it is over, or the chat closes). */
  const attachEnd = useRef<() => void>(() => {});

  /** The last message sent here. `reuse`: its turn ended with no word from the server on how the run ended (the stream broke),
   *  so Retry looks at the chat first and sends with the same id (the Idempotency-Key): the work never runs twice. */
  const lastSent = useRef<{ text: string; files?: SentFile[]; metadata?: Record<string, unknown>; clientId?: string; assistantId?: string; reuse?: boolean } | null>(null);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const sidRef = useRef(sessionId);
  /** "Continue in a new chat" (context UX-2): the title the next new chat gets ("Trip (continued)"), set by sendContinued. */
  const nextTitle = useRef<string | null>(null);
  sidRef.current = sessionId;
  const online = useOnline();
  const entries = useOutbox(sessionId);
  // While this chat is open the hook owns its queued sends; the app-level flusher handles every other chat.
  useEffect(() => registerChat(sessionId), [sessionId]);
  const [tick, setTick] = useState(0);

  /**
   * `metadata`: request context such as the study-mode chip's `{ edu: { mode, setId } }`.
   * `resume`: an offline-queue entry being sent now (its user turn is shown by the queue, then here while it runs).
   * With no signal, or messages already waiting in this chat, a new message is queued (and sent in order when back online).
   */
  const send = useCallback(async (text: string, files?: SentFile[], metadata?: Record<string, unknown>, resume?: OutboxEntry, reuseId?: string) => {
    const msg = text.trim();
    if (!msg && !files?.length) return;
    // Vixi is working in this chat: the text goes to the running turn (or waits for it to end). Files wait for the turn.
    if (liveRef.current) { if (msg && !files?.length && !resume) steerRef.current(msg); return; }
    setError(null);
    const clientId = resume?.id ?? reuseId ?? newId("m");
    // A retry with the same id replaces the turn that broke (its bubble and the failed answer).
    const replaced = reuseId && lastSent.current?.clientId === reuseId ? lastSent.current.assistantId : undefined;
    lastSent.current = { text: msg, files, metadata, clientId };
    if (!resume && (!isOnline() || outbox.all().some((e) => e.sessionId === sidRef.current))) {
      outbox.enqueue(newEntry({ id: clientId, sessionId: sidRef.current, text: msg, files, metadata }));
      return;
    }
    const atts: TurnAttachment[] | undefined = files?.map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, local: f.local }));
    // A continued chat's first message carries the full chat's summary: the bubble shows your words, the divider the summary.
    const cont = continuedFrom(msg);
    const u: Turn = {
      ...userTurn(cont ? cont.text : msg, atts), id: clientId, ...(hermes.deviceId ? { fromDevice: hermes.deviceId } : {}),
      ...(cont ? { contextBefore: { summary: cont.summary || null, continued: true } } : {}),
    };
    const a = assistantTurn();
    liveRef.current = a;
    lastSent.current.assistantId = a.id;
    setTurns((cur) => [...cur.filter((t) => t.id !== clientId && t.id !== replaced), u, a]);
    const ac = new AbortController();
    abortRef.current = ac;
    const run = { runId: null as string | null, stopRequested: false };
    runRef.current = run;
    const endBusy = beginBusy();
    let sid = sessionId;
    let foreignRun: string | null | undefined; // set on 409 run_active: follow that run once this send is cleaned up
    let gotEvent = false;
    let lastSeq = 0;
    let sent = false; // the chat request was made (the server may have it)
    let terminal = false; // the server (or the follow) said how the run ended
    let requeued = false;
    try {
      const thinking = await thinkingOnce(); // the stored Think choice, even on the first turn after launch
      if (!sid) {
        // Hermes rejects duplicate titles; fall back to an untitled session (Hermes titles it itself). A continued chat is
        // named after the one it continues ("Trip (continued)", else "… 2", "… 3"), never from its first message (that
        // one carries the earlier chat's summary).
        const named = nextTitle.current;
        nextTitle.current = null;
        const titles = named ? [named, `${named} 2`, `${named} 3`] : [titleFrom(cont ? cont.text : msg || files?.[0]?.name || "")];
        const s = await (async () => {
          for (const t of titles) {
            try { return await hermes.createSession(t); } catch (e) { if (!(e instanceof HermesApiError && e.status < 500)) throw e; }
          }
          return hermes.createSession();
        })();
        sid = s.id;
        setSessionId(sid);
        // Phones never host tools: the chat runs in the cloud (first write wins on the instance).
        void hermes.setSessionOrigin(sid, CLOUD_ORIGIN).catch(() => {});
        if (resume) outbox.rebind(clientId, sid);
        upsertSession({ ...s, title: s.title ?? titleFrom(cont ? cont.text : msg), last_active: Date.now() / 1000, preview: cont ? cont.text : msg });
        await optsRef.current.onSessionCreated?.(sid);
      }
      // While Vixi uses a browser, read the stored transcript every few seconds so screenshots show during the run.
      const liveSid = sid;
      // trailing: one more read after browsing stops, so the last browser step's screenshot shows before the turn ends.
      let browsing = false, trailing = false, polling = false;
      let limit: number | undefined = TRANSCRIPT_POLL_LIMIT;
      const poll = setInterval(() => {
        if (!transcriptPollDue({ browsing: browsing || trailing, inFlight: polling, aborted: ac.signal.aborted, appState: AppState.currentState })) return;
        polling = true; trailing = false;
        hermes.messagesPage(liveSid, { limit }).then((page) => {
          limit = nextPollLimit(limit, page);
          const h = page.rows;
          // Only into this run's turn (a late poll must not touch the next one).
          if (liveRef.current?.id === a.id && !ac.signal.aborted) { liveRef.current = mergeTranscript(liveRef.current, h, msg); schedule(); }
        }).catch(() => {}).finally(() => { polling = false; });
      }, TRANSCRIPT_POLL_MS);
      try {
        sent = true;
        try {
          if (endingRuns.current.size) await waitRunsEnded(() => hermes.sessionState(sid!).then((x) => x.activeRunId ?? null), endingRuns.current);
          endingRuns.current.clear();
          await hermes.chat(sid, msg, (e) => {
          if (!liveRef.current) return;
          if (swarmTap(sid, e)) return;
          gotEvent = true;
          const sq = (e.raw as { seq?: unknown } | null)?.seq;
          if (typeof sq === "number" && sq > lastSeq) lastSeq = sq;
          const rid = run.runId ? null : eventRunId(e.raw);
          if (rid) {
            run.runId = rid;
            if (run.stopRequested) void stopRemote(rid, ac);
          }
          const nextBrowsing = browsingAfter(browsing, e as { type: string; name?: unknown });
          if (browsing && !nextBrowsing) trailing = true;
          browsing = nextBrowsing;
          if (isTerminalEvent(e.type) && sid) { terminal = true; turnEnded(sid, e); }
          liveRef.current = applyEvent(liveRef.current, e);
          schedule();
        }, ac.signal, files?.map((f) => f.id), withThinking(metadata, thinking), { idempotencyKey: clientId });
        } catch (e) {
          // The server took the message and the run started, then the stream broke (signal lost, app in the background):
          // the run goes on, so this is not a failed turn. Follow it from the last event seen (below). A refusal
          // (4xx), a stop, or a run with nothing to follow by keeps the old path.
          const refused = e instanceof HermesApiError && e.status >= 400 && e.status < 500;
          if (ac.signal.aborted || (e instanceof Error && e.name === "AbortError") || refused || !gotEvent || !(run.runId || lastSeq > 0)) throw e;
        }
        // The stream closed without a terminal event: the run may still be going (follow it from where we were) or be gone
        // (the follow ends with run_lost). Never a silent "done". The follow reconnects by itself until the run ends or Stop.
        if (liveRef.current?.status === "streaming" && !ac.signal.aborted && (run.runId || lastSeq > 0)) {
          const follow = new AbortController();
          const off = () => follow.abort();
          ac.signal.addEventListener("abort", off);
          try {
            await hermes.attach(liveSid, (e) => {
              if (!liveRef.current) return;
              if (swarmTap(liveSid, e)) return;
              const rid = eventRunId(e.raw);
              if (rid && run.runId && rid !== run.runId) return;
              liveRef.current = applyEvent(liveRef.current, e);
              schedule();
              if (isTerminalEvent(e.type)) { terminal = true; turnEnded(liveSid, e); follow.abort(); }
            }, { after: lastSeq, signal: follow.signal, ...(run.runId ? { watchRun: run.runId } : {}) });
          } catch { /* no live attach on this instance */ } finally { ac.signal.removeEventListener("abort", off); }
        }
      } finally { clearInterval(poll); }
      markOnline();
      if (resume) outbox.complete(clientId);
      if (liveRef.current) liveRef.current = ac.signal.aborted ? finish(liveRef.current, "stopped") : lostTurn(liveRef.current);
    } catch (e) {
      const aborted = ac.signal.aborted || (e instanceof Error && e.name === "AbortError");
      const duplicate = e instanceof HermesApiError && e.status === 409 && e.code === "duplicate_message";
      const active = runActiveId(e);
      if (active !== undefined) {
        // Another device's run is live on this chat: follow it, and give the message back to the composer (or keep it queued).
        foreignRun = active;
        requeued = true;
        liveRef.current = null;
        setTurns((cur) => cur.filter((t) => t.id !== clientId && t.id !== a.id));
        if (resume) outbox.release(clientId, { network: true, error: "Waiting for the current run to finish", now: Date.now(), jitter: Math.random() });
        else setPrefill(sid, { text: msg, files: files ?? [] });
      } else if (duplicate) {
        // The server already has this message (an earlier try got through): drop the queue entry and show the real transcript.
        if (resume) outbox.complete(clientId);
        requeued = true;
        liveRef.current = null;
        setTurns((cur) => cur.filter((t) => t.id !== a.id));
        if (sid) {
          const dsid = sid;
          void hermes.history(dsid).then((h) => { if (!liveRef.current) setTurns(messagesToTurns(h.messages, h.runs, { running: runningFor(dsid) })); }).catch(() => {});
          // Its run may still be going (the earlier try got through and the stream was lost): follow it.
          setTimeout(() => void attachLive.current(dsid), 0);
        }
      } else if (!aborted && !gotEvent && (resume ? transient(e) : isNetworkError(e) || isWaking(e))) {
        // No signal (or the server is waking): keep the message, show it as waiting, and send it when the link is back.
        if (isNetworkError(e)) markOffline();
        if (resume) outbox.release(clientId, { network: true, error: friendly(e), now: Date.now(), maybeDelivered: sent, jitter: Math.random() });
        else outbox.enqueue(newEntry({ id: clientId, sessionId: sid, text: msg, files, metadata, maybeDelivered: sent }));
        // The queue shows the message from here on; take the live pair out of the thread.
        requeued = true;
        liveRef.current = null;
        setTurns((cur) => cur.filter((t) => t.id !== clientId && t.id !== a.id));
      } else {
        if (resume) {
          // The server took it (it answered) or refused it for good: either way it leaves the queue's retry loop.
          if (gotEvent || aborted) outbox.complete(clientId);
          else { outbox.release(clientId, { network: false, error: friendly(e), now: Date.now() }); requeued = true; liveRef.current = null; setTurns((cur) => cur.filter((t) => t.id !== clientId && t.id !== a.id)); }
        }
        if (liveRef.current) liveRef.current = aborted ? finish(liveRef.current, "stopped") : { ...finish(liveRef.current, "error"), error: friendly(e) };
      }
    } finally {
      endBusy();
      if (frame.current != null) { cancelAnimationFrame(frame.current); frame.current = null; }
      const done = liveRef.current;
      liveRef.current = null;
      abortRef.current = null;
      if (runRef.current === run) runRef.current = null;
      if (lastSent.current?.clientId === clientId) lastSent.current.reuse = sent && !terminal && !ac.signal.aborted && done?.status === "error";
      if (done) {
        setTurns((cur) => {
          const next = cur.map((t) => (t.id === done.id ? done : t));
          if (sid) void cacheStore.set(msgKey(sid), next.slice(-60));
          return next;
        });
        optsRef.current.onDone?.(done);
      }
      if (!requeued || isOnline()) void refreshSessions();
      if (foreignRun !== undefined && sid) {
        const on = originLabel(originOf(getState().sessions.find((x) => x.id === sid)));
        setError(`Running on ${on ?? "another device"}. Your message is back in the box; send it when this finishes.`);
        void attachLive.current(sid, foreignRun);
      }
    }
  }, [sessionId, schedule]);

  // Offline queue: back online → send what is waiting, oldest first, one at a time per chat. Sign-in is required.
  const streamingNow = turns.some((t) => t.status === "streaming");
  useEffect(() => { if (online) outbox.wake(); }, [online]);
  useEffect(() => {
    if (!online || streamingNow || liveRef.current || !getState().signedIn) return;
    const due = nextDue(entries, sessionId, Date.now());
    if (due) {
      const mine = outbox.claim(due.id);
      if (!mine) return;
      void (async () => {
        if (mine.maybeDelivered && mine.sessionId) {
          // The last try may have reached the server before the link dropped: look before sending again.
          try {
            const { messages: msgs, runs } = await hermes.history(mine.sessionId);
            const user = msgs.filter((m) => m.role === "user").map((m) => ({ role: "user", text: contentText(m.content), at: toMs(m.timestamp) }));
            if (alreadyDelivered(mine, user)) { outbox.complete(mine.id); setTurns(messagesToTurns(msgs, runs, { running: runningFor(mine.sessionId) })); return; }
          } catch (e) {
            if (transient(e)) { if (isNetworkError(e)) markOffline(); outbox.release(mine.id, { network: true, now: Date.now(), maybeDelivered: true, jitter: Math.random() }); return; }
          }
        }
        await send(mine.text, mine.files, mine.metadata, mine);
      })();
      return;
    }
    const at = nextDueAt(entries, sessionId);
    if (at == null) return;
    const t = setTimeout(() => setTick((x) => x + 1), Math.max(250, at - Date.now()));
    return () => clearTimeout(t);
  }, [entries, online, sessionId, tick, streamingNow, send]);

  const queuedTurns = useMemo(() => entries.map((e) => queuedTurn(e, !!blockedBy(entries, e.id))), [entries]);
  const shown = useMemo(() => {
    if (!queuedTurns.length) return turns;
    const have = new Set(turns.map((t) => t.id));
    return [...turns, ...queuedTurns.filter((t) => !have.has(t.id))];
  }, [turns, queuedTurns]);
  const retryQueued = useCallback((id: string) => outbox.retryNow(id), []);
  const discardQueued = useCallback((id: string) => outbox.discard(id), []);
  /** Edit a message that was not sent: it leaves the queue and its text and attachments return to this chat's composer. */
  const editQueued = useCallback((id: string) => {
    const e = outbox.all().find((x) => x.id === id);
    if (!e || e.state === "sending") return;
    setPrefill(e.sessionId, { text: e.text, files: e.files ?? [] });
    outbox.discard(id);
  }, []);

  /** Updates a turn whether it is the live (streaming) one or already settled. */
  const patchTurn = useCallback((turnId: string, f: (t: Turn) => Turn) => {
    if (liveRef.current?.id === turnId) { liveRef.current = f(liveRef.current); schedule(); return; }
    setTurns((cur) => cur.map((t) => (t.id === turnId ? f(t) : t)));
  }, [schedule]);

  /** Answers an approval card (Approve once / Always / Deny) on the instance. */
  const answer = useCallback(async (turnId: string, a: ApprovalRequest, choice: ApprovalChoice) => {
    patchTurn(turnId, (t) => setApproval(t, a, "sending"));
    try {
      const r = await hermes.answerApproval(a.runId, choice, a.requestId, a.generation);
      const out = tappedOutcome(choice, r);
      patchTurn(turnId, (t) => setApproval(t, a, out.state, out.scope, out.timerAfter));
      if (r.ok) recordApproval(a, choice, sidRef.current);
    } catch (e) {
      patchTurn(turnId, (t) => setApproval(t, a, "pending"));
      setError(friendly(e));
    }
  }, [patchTurn]);

  /**
   * Sends the last message again (the Retry on a failed or finished turn). When the last try broke with no answer on how
   * its run ended, the chat is checked first: a run that is still going is followed, and otherwise the message goes with
   * the same id, so a try that did get through answers "already received" and the stored chat is shown (never a second run).
   */
  const retry = useCallback(() => {
    const u = [...turns].reverse().find((t) => t.role === "user");
    const l: NonNullable<typeof lastSent.current> | null = lastSent.current ?? (u ? { text: u.text } : null);
    if (!l) return;
    const sid = sidRef.current;
    if (!l.reuse || !l.clientId || !sid) { void send(l.text, l.files, l.metadata); return; }
    const { clientId, assistantId } = l;
    void (async () => {
      const st = await hermes.sessionState(sid).catch(() => null);
      if (sidRef.current !== sid || liveRef.current || attachRef.current) return;
      if (st?.activeRunId && isActiveState(st.runState)) {
        setTurns((cur) => cur.filter((t) => t.id !== assistantId));
        void attachLive.current(sid, st.activeRunId);
        return;
      }
      await send(l.text, l.files, l.metadata, undefined, clientId);
    })();
  }, [send, turns]);

  /** The stored transcript of `sid` replaces the view (unless a run is live here). */
  const reloadHistory = useCallback(async (sid: string) => {
    try {
      const t = messagesToTurns(await hermes.messages(sid));
      if (sidRef.current === sid && !liveRef.current) setTurns(t);
    } catch { /* keep what is shown */ }
  }, []);

  /** A message typed while the turn runs: queued as the next message (edit, remove or Send now until then). */
  const steerRef = useRef((_text: string) => {});
  steerRef.current = (text: string) => {
    const sid = sidRef.current;
    if (!sid) return;
    setSteers((l) => [...l, steerItem(sid, text, "queued")]);
  };
  /** Send now = upstream steer: Vixi reads it after its current step. A run that can't take it now (no run id yet, waiting
   *  on your OK, over) leaves it queued, first in line. */
  async function deliver(id: string, sid: string, text: string) {
    const runId = runRef.current?.runId;
    let ok = false;
    if (runId && liveRef.current && sidRef.current === sid) {
      try { ok = await hermes.steerRun(runId, text); } catch (e) { setError(friendly(e)); }
    }
    setSteers((l) => l.map((x) => (x.id === id && x.state === "sending" ? (ok ? { ...x, state: "delivered" } : { ...x, state: "queued", now: true }) : x)));
    // Accepted: it leaves the queue (delivered items are not listed) and shows now as the person's message; the stored
    // transcript replaces the view after the turn, with the steer where the turn really read it.
    if (ok && runId && sidRef.current === sid) {
      const bid = `sx:${runId}:${text.trim()}`;
      reloadAfter.current.add(sid);
      setTurns((cur) => (cur.some((t) => t.id === bid) ? cur : [...cur, { ...userTurn(text.trim()), id: bid }]));
    }
  }
  /** A queued message edited in place keeps its place in line (emptied, it leaves). */
  const saveSteer = useCallback((id: string, text: string) => { setSteers((l) => editSteerText(l, id, text)); setEditingSteer(null); }, []);
  const removeSteerItem = useCallback((id: string) => { setSteers((l) => removeSteer(l, id)); setEditingSteer((e) => (e === id ? null : e)); }, []);
  const steerNow = useCallback((id: string) => {
    const x = steersRef.current.find((s) => s.id === id);
    if (!x) return;
    setEditingSteer((e) => (e === id ? null : e));
    // Held after a Stop, or the turn is already over: it goes next, first in line.
    if (x.state === "held") { setSteers((l) => releaseHeld(l, id)); return; }
    if (x.state !== "queued") return;
    if (!liveRef.current || sidRef.current !== x.sessionId) { setSteers((l) => l.map((s) => (s.id === id ? { ...s, now: true } : s))); return; }
    setSteers((l) => setSteerState(l, id, "sending"));
    void deliverRef.current(id, x.sessionId, x.text);
  }, []);
  const deliverRef = useRef(deliver);
  deliverRef.current = deliver;
  // Idle again: a turn that took a steer shows its stored transcript, and queued messages go out, oldest first, one per turn.
  useEffect(() => {
    if (streamingNow || liveRef.current || !sessionId) return;
    if (reloadAfter.current.delete(sessionId)) void reloadHistory(sessionId);
    const q = nextQueued(steers, sessionId, editingSteer);
    if (!q) return;
    if (restoredSteers.current.has(q.id)) {
      if (checkingRun.current === sessionId) return;
      const sid = sessionId;
      checkingRun.current = sid;
      void hermes.sessionState(sid).then((st) => (isActiveState(st.runState) ? st.activeRunId ?? null : null), () => null).then((runId) => {
        checkingRun.current = null;
        if (runId) { void attachLive.current(sid, runId); return; }   // still running: the queue goes when it ends
        for (const x of steersRef.current) if (x.sessionId === sid) restoredSteers.current.delete(x.id);
        setSteers((l) => [...l]);
      });
      return;
    }
    setSteers((l) => removeSteer(l, q.id));
    void send(q.text);
  }, [streamingNow, steers, sessionId, reloadHistory, send, editingSteer]);

  /** A bubble's stored message id (a bubble sent on this phone is matched to the stored history), or null. */
  const storedId = useCallback(async (sid: string, turnId: string): Promise<number | null> => {
    const mine = turnsRef.current.map((t) => ({ id: t.id, role: t.role, content: t.text }));
    const known = storedUserId(mine, [], turnId);
    if (known !== null) return known;
    try { return storedUserId(mine, messagesToTurns(await hermes.messages(sid)).map((t) => ({ id: t.id, role: t.role, content: t.text })), turnId); } catch { return null; }
  }, []);
  const editError = (e: unknown) => {
    const k = e instanceof HermesApiError ? editRefusal(e.code) : null;
    setError(k ? EDIT_COPY[k] : friendly(e));
  };
  /** Edit and resend (upstream rewind): the chat is cut back to just before your message, then the new text is sent. */
  const editMessage = useCallback(async (turnId: string, text: string, files?: SentFile[]) => {
    const sid = sidRef.current;
    if (!sid) return;
    if (liveRef.current) { setError(EDIT_COPY.busy); return; }
    setError(null);
    const id = await storedId(sid, turnId);
    if (id === null) { setError(EDIT_COPY.cantEdit); return; }
    try { await hermes.rewindSession(sid, id); } catch (e) { editError(e); return; }
    if (sidRef.current !== sid) return;
    setTurns((cur) => { const i = cur.findIndex((t) => t.id === turnId); return i < 0 ? cur : cur.slice(0, i); });
    void send(text, files);
  }, [storedId, send]);
  /** Branch from here: a new chat with everything before your message, the message waiting in its composer. Returns its session. */
  const branchFrom = useCallback(async (turnId: string): Promise<Session | null> => {
    const sid = sidRef.current;
    if (!sid) return null;
    setError(null);
    const id = await storedId(sid, turnId);
    if (id === null) { setError(EDIT_COPY.cantEdit); return null; }
    try {
      const { session, text } = await hermes.branchSession(sid, id);
      upsertSession({ ...session, last_active: Date.now() / 1000 });
      setPrefill(session.id, { text: text || turnsRef.current.find((t) => t.id === turnId)?.text || "", files: [] });
      void refreshSessions();
      return session;
    } catch (e) { editError(e); return null; }
  }, [storedId]);

  /** Continue on a turn a restart cut off: the instance resumes it (nothing is re-sent), then this chat follows that run. */
  const resume = useCallback(async () => {
    const sid = sidRef.current;
    if (!sid || liveRef.current || attachRef.current) return;
    const mark = (resumed: boolean) => setTurns((cur) => {
      const i = cur.length - 1;
      const last = cur[i];
      if (!last || last.role !== "assistant" || last.notice !== "interrupted") return cur;
      return [...cur.slice(0, i), { ...last, resumed: resumed || undefined, status: resumed ? "done" : "error" }];
    });
    mark(true);
    setError(null);
    let runId: string | null | undefined;
    try {
      runId = (await hermes.resumeSession(sid)).runId;
    } catch (e) {
      runId = runActiveId(e);
      if (runId === undefined) {
        mark(false);
        // The chat moved on (another device continued it, or a newer message): show what is stored, no raw error text.
        if (e instanceof HermesApiError && e.code === "nothing_to_resume") void reloadHistory(sid);
        else setError(e instanceof HermesApiError && e.code === "instance_unavailable" ? friendly(e) : nt("wentWrong"));
        return;
      }
    }
    void attachLive.current(sid, runId);
  }, [reloadHistory]);

  /** Stops the run on the server (any device's run). The stream ends with run.cancelled; the local abort is the fallback. */
  const stop = useCallback(() => {
    const r = runRef.current;
    const ac = abortRef.current;
    // Nothing you queued goes out by itself after a Stop: it waits as "Not sent" (Send now / Discard).
    const sid = sidRef.current;
    if (sid) setSteers((l) => holdSteers(l, sid) as SteerItem<HeldSteerState>[]);
    if (!r) { ac?.abort(); return; }
    if (r.runId) { void stopRemote(r.runId, ac); return; }
    // The run has not said its id yet: stop it as soon as it does.
    r.stopRequested = true;
    if (ac) setTimeout(() => { if (abortRef.current === ac) ac.abort(); }, 5000);
  }, []);
  /** Runs we asked the server to end: the next send waits until they are over (a send during the stop is a 409 run_active). */
  const endingRuns = useRef(new Set<string>());
  async function stopRemote(runId: string, ac: AbortController | null) {
    endingRuns.current.add(runId);
    let ok = false;
    try { ok = await hermes.stopRun(runId); } catch { /* reported below */ }
    if (!ok) setError("Couldn't stop it. Try again.");
    // Our own stream: give the server a moment to send run.cancelled, then let go.
    if (ac) setTimeout(() => { if (abortRef.current === ac) ac.abort(); }, ok ? 3000 : 0);
  }

  const reset = useCallback(() => {
    abortRef.current?.abort();
    attachRef.current?.abort();
    setTurns([]);
    setSessionId(null);
  }, []);

  // Live list: this chat started running elsewhere (WS session.activity) -> follow it; the list says it ended -> close the view.
  const row = useStore((s) => (sessionId ? s.sessions.find((x) => x.id === sessionId) : undefined));
  const rowActive = isRunning(row);
  const rowRun = runIdOf(row);
  const wasActive = useRef(rowActive);
  // History loaded before the sessions list did (run state unknown, treated as live): re-derive once the row arrives.
  const rowKnown = !!row;
  useEffect(() => {
    if (!sessionId || !rowKnown || loading) return;
    const sid = sessionId;
    void hermes.history(sid).then((h) => setTurns((cur) => (cur.some((x) => x.status === "streaming") ? cur : carryApprovals(cur, messagesToTurns(h.messages, h.runs, { running: runningFor(sid) }))))).catch(() => {});
  }, [sessionId, rowKnown]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const was = wasActive.current;
    wasActive.current = rowActive;
    if (!sessionId || loading) return;
    if (rowActive && !liveRef.current && !attachRef.current) void attachLive.current(sessionId, rowRun);
    if (was && !rowActive && attachRef.current) {
      // The terminal event normally ends it first; this covers a missed one.
      const t = setTimeout(() => attachEnd.current(), 2000);
      return () => clearTimeout(t);
    }
  }, [rowActive, rowRun, sessionId, loading]);

  // The realtime socket came back (store `resync`): frames sent meanwhile are gone. Nothing live here -> show the stored
  // chat and follow a run that started while away. A run already followed keeps its own stream (it reconnects by itself).
  const resync = useStore((s) => s.resync);
  useEffect(() => {
    if (!resync || !sessionId || loading || liveRef.current || attachRef.current) return;
    const sid = sessionId;
    void hermes.history(sid).then((h) => {
      if (sidRef.current !== sid || liveRef.current || attachRef.current) return;
      setTurns((cur) => (cur.some((x) => x.status === "streaming") ? cur : carryApprovals(cur, messagesToTurns(h.messages, h.runs, { running: runningFor(sid) }))));
      void attachLive.current(sid);
    }).catch(() => {});
  }, [resync]); // eslint-disable-line react-hooks/exhaustive-deps

  // Another device steered the turn running in this chat (WS `session.steered`): show its text now, not when the turn
  // ends. Not for a steer sent here (it is in this chat's own queue); one bubble per run + text. The stored transcript
  // replaces the view after the turn, with the steer where it really landed.
  const steered = useStore((s) => s.steered);
  useEffect(() => {
    if (!steered || steered.sessionId !== sessionId || !liveRef.current) return;
    const following = runRef.current?.runId;
    if (following && following !== steered.runId) return; // an older run's steer
    const text = steered.text.trim();
    if (!text || steersRef.current.some((x) => x.sessionId === steered.sessionId && x.text === text)) return;
    const id = `sx:${steered.runId}:${text}`;
    reloadAfter.current.add(steered.sessionId);
    setTurns((cur) => (cur.some((t) => t.id === id) ? cur : [...cur, { ...userTurn(text), id }]));
  }, [steered, sessionId]);

  const streaming = streamingNow;
  const refreshChanges = useCallback(async () => {
    const sid = sidRef.current;
    if (!sid) return;
    const list = await hermes.sessionChanges(sid);
    if (sidRef.current === sid) setChanges({ sid, list });
  }, []);
  // A turn just ended: its change record is written at the turn's end, so fetch now and once more a moment later.
  const wasStreaming = useRef(false);
  useEffect(() => {
    const ended = wasStreaming.current && !streaming;
    wasStreaming.current = streaming;
    if (!ended) return;
    void refreshChanges();
    const t = setTimeout(() => void refreshChanges(), 2500);
    return () => clearTimeout(t);
  }, [streaming, refreshChanges]);
  const chatChanges = changes.sid && changes.sid === sessionId ? changes.list : NO_CHANGES;
  const mySteers = useMemo(() => steers.filter((x) => x.sessionId === sessionId), [steers, sessionId]);
  /** The first message of a chat continued from a full one (context UX-2): a new chat named `title`, then `text`. */
  const sendContinued = useCallback((text: string, title: string) => {
    if (sidRef.current) return;
    nextTitle.current = title;
    void send(text);
  }, [send]);
  return {
    sendContinued,
    sessionId, turns: shown, loading, error, loadError, reload, streaming, send, stop, reset, answer, retry, resume, online, queued: entries, retryQueued, discardQueued, editQueued, runningOn,
    steers: mySteers, editingSteer, editSteer: setEditingSteer, saveSteer, cancelEditSteer: () => setEditingSteer(null), removeSteer: removeSteerItem, steerNow, editMessage, branchFrom, changes: chatChanges, refreshChanges,
  };
}

