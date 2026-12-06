// The helper-tree fixture world (docs/handoffs/subagent-tree/ui.md §10.2): one scene's chat column mounted the way chat.tsx
// mounts it (a fake AppContext + client, TeamFocusContext, SwarmProvider over the thread and the composer), fed with the
// scene's wire events (team/fixtures.ts) through the real SwarmStore and the root turn's reducer. Shared by the harness page
// (team-harness.tsx) and the desktop render tests (apps/desktop/src/team-*.render.test.tsx). Never shipped.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccountEvents, ROOT_KEY, memberKey, parseMemberKey, toChatEvent, type ApprovalChoice, type HermesClient, type MemberKey } from "@hermes/client";
import { useT } from "@vixi/ui/components/i18n/provider";
import { RouterProvider, type RouterActions } from "@vixi/ui/platform/router";
import { applyChatEvent, setApprovalState, type UiApproval, type UiMessage } from "@vixi/ui/lib/chat";
import { callLabel, runningCall } from "@vixi/ui/lib/chat-ui";
import { describeTool } from "@hermes/client";
import { SwarmStore } from "@vixi/ui/lib/swarm-ui";
import { AssistantTurn, UserMessage } from "@vixi/ui/components/app/chat/message";
import type { ComposerHandle, ComposerProps } from "@vixi/ui/components/app/chat/composer";
import { ChatComposer } from "@vixi/ui/components/app/chat";
import { WorkspaceProvider } from "@vixi/ui/components/app/workspace";
import type { ApprovalAnswer } from "@vixi/ui/components/app/chat/approval-card";
import { AnswerTimerProvider } from "@vixi/ui/components/app/chat/answer-timer";
import { SwarmProvider, useSwarm, type RootInfo } from "@vixi/ui/components/app/chat/swarm/context";
import { OrphanRuns } from "@vixi/ui/components/app/chat/swarm/orphans";
import { TeamFocusContext, chatHref, parseHelperParam, useTeamFocusController } from "@vixi/ui/components/app/chat/team/focus";
import { helperAsks, useSwarmAccountFeed, type SwarmAccountSink } from "@vixi/ui/components/app/chat/team/wire";
import {
  fakeSwarmApi, isTeamSceneId, rootTurn, routeOf, settleEvents, teamScene, type RecordedCall, type TeamScene, type WireEvent,
} from "@vixi/ui/components/app/chat/team/fixtures";
// Sibling lanes' components by their contract paths (ui.md §4). Until a lane is merged, team-vite.mjs serves a labelled
// placeholder for it and these imports are untyped.
import { PinnedAsks } from "@vixi/ui/components/app/chat/team/pinned-asks";
import { MemberLayer } from "@vixi/ui/components/app/chat/team/member-layer";
import { TeamAppProvider, createTeamApp, type TeamToast } from "./team-app";

type Json = Record<string, unknown>;

/** What a test (or the page's window.__team) gets: the calls the UI made, its toasts, and a way to push wire events. */
export interface TeamHandle { scene: TeamScene; calls: RecordedCall[]; toasts: TeamToast[]; emit: (events: WireEvent[]) => void; playhead: () => number; store: SwarmStore; ready: boolean }

/* ---------------- a fake HermesClient (records calls; swarm answers from the scene) ---------------- */

const TIMER = { enabled: false, seconds: 30, defaultEnabled: false, defaultSeconds: 30, sessionEnabled: null, sessionSeconds: null, holdMs: 5000, cards: [] };
const MODEL = { tiers: [{ id: "smart", available: true }, { id: "fast", available: true }], default: "smart", choice: null, effective: "smart" };
const APPROVAL = { mode: "manual", sessionMode: null, effective: "manual", floors: [] };

function fakeClient(scene: TeamScene, swarm: ReturnType<typeof fakeSwarmApi>, calls: RecordedCall[], onRootAnswer: (requestId: string, choice: ApprovalChoice) => void): HermesClient {
  const rec = (method: string, ...args: unknown[]) => calls.push({ method, args, at: Date.now() });
  const known: Record<string, (...a: never[]) => unknown> = {
    answerTimer: async () => TIMER, setAnswerTimer: async () => TIMER, holdAnswerTimer: async () => TIMER,
    sessionModel: async () => MODEL, setSessionModel: async () => MODEL,
    approvalState: async () => APPROVAL, setSessionApprovalMode: async () => APPROVAL,
    nodes: async () => [], devices: async () => [],
    answerApproval: async (runId: string, choice: ApprovalChoice, requestId: string | null) => {
      rec("answerApproval", runId, choice, requestId);
      if (requestId) onRootAnswer(requestId, choice);
      return { ok: true };
    },
    /** wire.ts falls back to the raw route when `client.swarm` lacks a §14 method. */
    request: async (_kind: string, path: string, init?: { method?: string; json?: Json }) => {
      rec("request", path, init?.method ?? "GET", init?.json ?? null);
      const u = new URL(path, "http://x");
      const p = u.pathname.replace(/^\/u\/hermes-cloud\/swarm/, "");
      let m: RegExpMatchArray | null;
      if (p === "/asks") return swarm.asks();
      if ((m = p.match(/^\/members\/([^/]+)\/transcript$/))) return swarm.transcriptAfter(u.searchParams.get("run") ?? "", decodeURIComponent(m[1]!), u.searchParams.get("after"));
      if ((m = p.match(/^\/runs\/([^/]+)\/members\/([^/]+)\/watch$/))) return init?.method === "DELETE" ? swarm.unwatch(m[1]!, decodeURIComponent(m[2]!)) : swarm.watch(m[1]!, decodeURIComponent(m[2]!));
      throw Object.assign(new Error(`harness: no route ${path}`), { status: 404 });
    },
  };
  // The account feed (§14.2): the real typed event hub; the world dispatches the scene's account events through it.
  const events = new AccountEvents();
  events.socketOpened({ reconnect: false, downMs: 0 });
  return new Proxy({ swarm, events, signedIn: true } as unknown as HermesClient, {
    get(target, k: string) {
      if (k in known) return known[k];
      if (k in target) return (target as unknown as Json)[k];
      if (k === "then") return undefined;
      // Anything else the chat calls: recorded, and refused like an unreachable server (callers handle errors).
      return async (...args: unknown[]) => { rec(k, ...args); throw Object.assign(new Error(`harness: ${k} is not faked`), { status: 503 }); };
    },
  });
}

/* ---------------- the router: the app's /app?s=…&helper=… kept in memory, mirrored as ?focus= ---------------- */

function useHarnessRouter(sid: string, initial: string | null, mirrorUrl: boolean) {
  // The scene's own focus (e.g. helper-chat opens a helper) unless the URL names one; ?focus=root forces the main chat.
  const fromUrl = () => {
    const f = (mirrorUrl ? new URLSearchParams(location.search).get("focus") : null) ?? initial;
    return chatHref(sid, f === "root" ? null : parseHelperParam(f));
  };
  const [href, setHref] = useState(fromUrl);
  const stack = useRef<string[]>([]);
  useEffect(() => {
    if (!mirrorUrl) return;
    const on = () => setHref(fromUrl());
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const actions = useMemo<RouterActions>(() => {
    if (!mirrorUrl) {
      // In memory: a plain history stack.
      return {
        push: (h) => { setHref((cur) => { stack.current.push(cur); return h; }); },
        replace: (h) => setHref(h),
        back: () => { const prev = stack.current.pop(); if (prev) setHref(prev); },
        forward: () => undefined, refresh: () => undefined, prefetch: () => undefined,
      };
    }
    const mirror = (h: string, mode: "push" | "replace") => {
      const helper = new URL(h, location.origin).searchParams.get("helper");
      const u = new URL(location.href);
      if (helper) u.searchParams.set("focus", decodeURIComponent(helper)); else u.searchParams.delete("focus");
      if (mode === "push") history.pushState(null, "", u); else history.replaceState(null, "", u);
      setHref(h);
    };
    return { push: (h) => mirror(h, "push"), replace: (h) => mirror(h, "replace"), back: () => history.back(), forward: () => history.forward(), refresh: () => undefined, prefetch: () => undefined };
  }, [mirrorUrl]);
  const state = useMemo(() => ({ pathname: "/app", searchParams: new URL(href, location.origin).searchParams, params: {} }), [href]);
  return { state, actions };
}

/* ---------------- the page ---------------- */

export interface TeamWorldOptions {
  /** Replay the scene's events on real timers from `t0` (recordings); otherwise render it as it is at `at`. */
  play?: boolean;
  /** Static mode: the scene time to show (ms since its start; default its last event). */
  at?: number | null;
  /** Play mode: when the scene started (Date.now() clock). */
  t0?: number;
  /** Tabs of the same scene share actions through this BroadcastChannel name (null = none). */
  channel?: string | null;
  /** The fake server's reply delay for actions, ms. */
  latency?: number;
}

/** Builds a scene that starts now (static: ends now, so "4s" ages read like the real page). */
export function sceneFor(id: TeamScene["id"], o: TeamWorldOptions = {}): TeamScene {
  if (!o.play) return teamScene(id, Date.now());
  const t0 = o.t0 ?? Date.now();
  return teamScene(id, t0 + teamScene(id, 0).end);
}

/** Everything a scene needs, made once: the fake client and app, the store seeded up to `at` (static mode), the first turn. */
export function makeWorld(scene: TeamScene, o: TeamWorldOptions = {}) {
  const sid = scene.sid;
  const play = !!o.play;
  const T0 = o.t0 ?? Date.now();
  const tStatic = o.at ?? scene.end;
  const playhead = () => (play ? Math.max(0, Date.now() - T0) : tStatic);
  const calls: RecordedCall[] = [];
  const toasts: TeamToast[] = [];
  const holder: { store: SwarmStore | null; feed: (e: WireEvent) => void } = { store: null, feed: () => undefined };
  const channel = o.channel && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(o.channel) : null;
  // Actions on the page reply with wire events: applied here after a server-like beat, and sent to the scene's other tabs.
  const emit = (events: WireEvent[]) => {
    channel?.postMessage(events);
    setTimeout(() => { for (const e of events) holder.feed(e); }, o.latency ?? 120);
  };
  const swarmApi = fakeSwarmApi(scene, { now: playhead, emit, state: () => holder.store!.getState() }, calls);
  const client = fakeClient(scene, swarmApi, calls, (requestId, choice) => {
    const a = Object.values(holder.store!.getState().runs).flatMap((r) => r.approvals).find((x) => x.request_id === requestId);
    if (a) emit(settleEvents(scene.script, a.member_id, requestId, choice === "always" ? "session" : choice, "chat", playhead()));
  });
  const store = new SwarmStore(client);
  store.open(sid, false);
  holder.store = store;
  const app = createTeamApp(client, toasts);
  // Static mode: the store and the root turn as they are at `t`, before the first paint (no entry motion in shots).
  let turn = rootTurn(scene);
  if (!play) {
    for (const e of scene.events) {
      if (e.at > tStatic) break;
      const now = scene.script.o.base + e.at;
      const r = routeOf(e);
      if (e.ch === "account") {
        // What the account sink does (wire.ts), with the event's own time.
        if (e.type === "swarm.event") { const ev = e.data.event as Json; store.apply(sid, String(ev.type), ev, now, "account"); }
        else if (e.type === "swarm.ask") store.applyAsk(sid, e.data.ask as never, now);
        else if (e.type === "swarm.ask.done") store.applyAskDone(sid, e.data as never, now);
        continue;
      }
      if (r.swarm) store.apply(sid, e.type, e.data, now);
      if (r.turn) turn = applyChatEvent(turn, toChatEvent({ event: e.type, data: JSON.stringify(e.data) }), now);
    }
  }
  return { sid, play, T0, playhead, calls, toasts, holder, channel, emit, client, store, app, turn };
}
export type TeamWorld = ReturnType<typeof makeWorld>;

/**
 * The chat column of one scene, wired like chat.tsx. `mirror` keeps the open helper in the page URL as ?focus= (the
 * harness page; Back works); without it the router lives in memory (render tests). `onReady` gets the test handle.
 */
export function TeamWorldView({ scene, world: w, mirror = false, onReady }: {
  scene: TeamScene; world: TeamWorld; mirror?: boolean; onReady?: (h: TeamHandle) => void;
}) {
  const { sid, store, app, client, calls, toasts, playhead, channel, play, T0 } = w;
  const user: UiMessage = useMemo(() => ({ id: "u_1", role: "user", content: scene.user, tools: [], status: "done", sentAt: scene.script.o.base - 2000, startedAt: scene.script.o.base - 2000 }), [scene]);
  const [turn, setTurn] = useState<UiMessage>(w.turn);
  const [extra, setExtra] = useState<UiMessage[]>([]);

  // One live wire event, routed like chat.tsx: swarm types to the store, the root turn's events to its reducer, account
  // events through client.events (wire.ts useSwarmAccountFeed in Page takes them, as on the real page).
  w.holder.feed = (e: WireEvent) => {
    if (e.ch === "account") { client.events.dispatch(e.type, e.data); return; }
    const r = routeOf(e);
    if (r.swarm) store.apply(sid, e.type, e.data);
    if (r.turn) setTurn((m) => applyChatEvent(m, toChatEvent({ event: e.type, data: JSON.stringify(e.data) })));
  };
  useEffect(() => {
    if (!play) return;
    const ids = scene.events.map((e) => setTimeout(() => w.holder.feed(e), Math.max(0, e.at - (Date.now() - T0))));
    return () => ids.forEach(clearTimeout);
  }, [scene, w, play, T0]);
  useEffect(() => {
    if (!channel) return;
    channel.onmessage = (m) => { for (const e of m.data as WireEvent[]) w.holder.feed(e); };
    return () => { channel.onmessage = null; };
  }, [channel, w]);
  useEffect(() => {
    onReady?.({ scene, calls, toasts, emit: (events) => events.forEach((e) => w.holder.feed(e)), playhead, store, ready: true });
  }, [scene, calls, toasts, playhead, w, store, onReady]);

  const router = useHarnessRouter(sid, scene.focus ?? null, mirror);
  return (
    <RouterProvider state={router.state} actions={router.actions}>
      <TeamAppProvider value={app.value}>
        {/* chat.tsx's Chat(): the page sits in the workspace provider (tool rows read it). */}
        <WorkspaceProvider>
        <Page scene={scene} store={store} client={client} user={user} turn={turn} setTurn={setTurn} extra={extra} setExtra={setExtra} router={router.actions} helper={router.state.searchParams.get("helper")} />
        </WorkspaceProvider>
      </TeamAppProvider>
    </RouterProvider>
  );
}

function Page({ scene, store, client, user, turn, setTurn, extra, setExtra, router, helper }: {
  scene: TeamScene; store: SwarmStore; client: HermesClient; user: UiMessage; turn: UiMessage; setTurn: (f: (m: UiMessage) => UiMessage) => void;
  extra: UiMessage[]; setExtra: (f: (l: UiMessage[]) => UiMessage[]) => void; router: RouterActions; helper: string | null;
}) {
  const tsw = useT("app.chat.swarm");
  const sid = scene.sid;
  const streaming = turn.status === "streaming" || extra.some((m) => m.status === "streaming");
  const messages = useMemo(() => [user, turn, ...extra], [user, turn, extra]);

  // Who the composer talks to (chat.tsx: the same controller, parentOf from the store).
  const parentOf = useCallback((key: MemberKey): MemberKey => {
    const k = parseMemberKey(key);
    const run = k ? store.getState().runs[k.runId] : undefined;
    const p = k ? run?.members[k.memberId]?.parentId : null;
    return k && p && p !== "root" && run?.members[p] && run.members[p]!.kind !== "root" ? memberKey(k.runId, p) : ROOT_KEY;
  }, [store]);
  const focus = useTeamFocusController({ router, sessionId: sid, helper, parentOf });
  // A helper whose run this chat has not read (as chat.tsx): read it, so its composer stops waiting.
  const focusRun = focus.focus !== ROOT_KEY ? parseMemberKey(focus.focus)?.runId ?? null : null;
  useEffect(() => { if (focusRun) void store.ensure(focusRun); }, [focusRun, store]);
  // The account feed (§14.2), as chat.tsx wires it.
  useEffect(() => helperAsks(client).onSeed((asks) => { for (const a of asks) store.applyAsk(a.session_id, a); }), [client, store]);
  const sink = useMemo<SwarmAccountSink>(() => ({
    event: (s, type, raw) => store.apply(s, type, raw, Date.now(), "account"),
    ask: (s, a) => store.applyAsk(s, a),
    askDone: (s, b) => store.applyAskDone(s, b),
  }), [store]);
  useSwarmAccountFeed(client, sink);

  // The tree's root row (chat.tsx's rootInfo).
  const rootRun = streaming ? runningCall(turn.tools.filter((c) => !describeTool(c.name, c.args, c.preview).quiet)) : null;
  const rootLabel = rootRun ? callLabel(rootRun, "running") : null;
  const rootWaits = streaming && !!turn.approvals?.some((a) => !a.helper && (a.state === "pending" || a.state === "sending"));
  const root: RootInfo = rootWaits ? { status: "waiting", activity: tsw("team.waitingOn.approval") }
    : streaming ? { status: "running", activity: rootLabel ? (rootLabel.target ? `${rootLabel.label} · ${rootLabel.target}` : rootLabel.label) : tsw("team.rootWorking") }
    : { status: "idle", activity: null };

  const onAnswer = useCallback(async (msgId: string, a: UiApproval, picked: ApprovalAnswer) => {
    const choice = picked === "auto" ? "once" : picked;
    setTurn((m) => (m.id === msgId ? setApprovalState(m, a, "sending") : m));
    try { await client.answerApproval(a.runId, choice, a.requestId, a.generation); } catch { setTurn((m) => (m.id === msgId ? setApprovalState(m, a, "pending") : m)); }
  }, [client, setTurn]);
  const onSendRoot = useCallback<ComposerProps["onSend"]>((text) => {
    const now = Date.now();
    setExtra((l) => [...l, { id: `u_${now}`, role: "user", content: text, tools: [], status: "done", sentAt: now }, { id: `a_${now}`, role: "assistant", content: "Noted. (The harness answers every message with this line.)", tools: [], status: "done", startedAt: now, endedAt: now + 400 }]);
  }, [setExtra]);

  const composer = useRef<ComposerHandle>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLElement | null>(null);
  // chat.tsx's sendToMain: a finished helper's "Send to Vixi instead" goes back, then prefills the main composer.
  const [toMain, setToMain] = useState<string | null>(null);
  const [prefill, setPrefill] = useState<{ text: string; n: number } | undefined>(undefined);
  const sendToMain = useCallback((text: string) => { focus.close(); if (text) setToMain(text); }, [focus]);
  useEffect(() => {
    if (toMain === null || focus.focus !== ROOT_KEY) return;
    setPrefill((p) => ({ text: toMain, n: (p?.n ?? 0) + 1 }));
    setToMain(null);
  }, [toMain, focus.focus]);
  return (
    <div className="ct flex min-w-0" style={{ height: "100dvh" }}>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Conversation" data-testid="conversation" data-scene={scene.id}>
        <header ref={headRef} className="ct-head vx-edge">
          <div className="ct-head-title"><h1 className="flex min-w-0 items-center gap-1.5"><span className="ct-head-name">{scene.script.o.title}</span></h1></div>
        </header>
        <TeamFocusContext.Provider value={focus}>
          <AnswerTimerProvider client={client} sessionId={sid}>
            <SwarmProvider store={store} client={client} messages={messages} onError={() => undefined} root={root} foldBefore={null}>
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="relative flex min-h-0 flex-1 flex-col">
                  <div ref={scrollRef} className="ct-scroller min-h-0 flex-1 overflow-y-auto" data-testid="messages" role="region" aria-label="Conversation" tabIndex={0}>
                    <div className="mx-auto w-full max-w-[calc(var(--col)+2*var(--gutter))] px-[var(--gutter)] pb-10 pt-2 max-sm:px-4">
                      <ol className="ct-thread" aria-label="Messages">
                        {messages.map((m) => (m.role === "user"
                          ? <UserMessage key={m.id} m={m} />
                          : <AssistantTurn key={m.id} m={m} onAnswer={onAnswer} onRetry={() => undefined} canRetry={false} />))}
                        <OrphanRuns />
                      </ol>
                      <div className="ct-anchor" aria-hidden />
                    </div>
                  </div>
                  {/* chat.tsx: always mounted (its close motion), over the thread. */}
                  <MemberLayer memberKey={focus.focus} origin={focus.origin} onClose={focus.up} rootRef={scrollRef} coverRef={headRef} onSendToMain={sendToMain} />
                </div>
                {/* The page's own composer (chat.tsx ChatComposer): aimed at the chat on screen, TeamDock below, pinned asks above. */}
                <ChatComposer ref={composer} streaming={streaming} sessionId={sid} onSend={onSendRoot} onStop={() => undefined} prefill={prefill}
                  above={<PinnedAsks exclude={focus.focus} />} />
              </div>
            </SwarmProvider>
          </AnswerTimerProvider>
        </TeamFocusContext.Provider>
      </section>
    </div>
  );
}

