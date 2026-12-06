"use client";
// The chat page: chats sidebar · conversation (header, thread, composer) · workspace dock.
// Pieces live in ./chat/* (thread rendering, tools, approvals, sidebar, scroll, reveal); the composer is ./chat/composer.
import { bindChatToProject, FACTORY_REFRESH, takePendingProject } from "./code/factory";
import { ProjectChatBar } from "./code/chat-bar";
import { usePathname, useRouter, useSearchParams } from "../../platform/router";
import { findNoticeCard, noticeApproval } from "../../lib/notice-actions";
import { useT } from "../i18n/provider";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  HermesApiError, SESSION_ACTIVITY, SESSION_DELETED, SESSION_STEERED, type SessionSteered, applySessionActivity, applySessionDeleted, browserAction, browserTurnLive, followCursor, isBrowserTool,
  PLAN_LIMIT, continueMessage, continuedFrom, isDuplicateMessage, isRunActive, mergeSessionList, paymentsForSession, pendingSteerOf, planLimitOf, resyncAction, runActiveId, sessionStateWithRetry, toChatEvent,
  type ApprovalChoice, type ChangeRecord, type Origin, type SeqChatEvent, type Session, type SessionActivity, type SessionMessage, type SessionDeleted, type RunOutcome, type StoredApproval,
} from "@hermes/client";
import { type Interest, type ScreenDevice } from "@hermes/protocol";
import {
  alignRunStart, answeredCard, applyChatEvent, deviceMarks, fromHistory, isFollowedEvent, keepLiveFailure, markInterrupted, mergeTranscript, replayGate, runError, seedEndedApprovals, seededAsks, seedFollowedRun, setApprovalState, settle, stopTurn, uid, unplaceApprovals, withSteeredBubble, withStoredApprovals,
  type UiApproval, type UiMessage,
} from "../../lib/chat";
import { promptBefore } from "../../lib/chat-ui";
import { contextBus } from "../../lib/context-bus";
import { afterHistoryRead, cachedTranscript, forgetTranscript, transcriptKey } from "../../lib/transcript-cache";
import {
  canSendNow, editRefusal, steerAnswered, holdSteers, releaseHeld, messagesBefore, nextQueued, queuedSteers, removeSteer, setSteerState, steerItem, steersAfterTurn, storedUserId, editSteer, restoreSteers, steersToKeep,
  TRANSCRIPT_POLL_LIMIT, TRANSCRIPT_POLL_MS, documentAppState, nextPollLimit, transcriptPollDue,
  type HeldSteerState, type SteerItem,
} from "@hermes/client";
import { thinkingLevel } from "../../lib/composer";
import { sessionTitle } from "../../lib/format";
import { errorMessage } from "../../lib/hermes";
import { localNodeReader, originFrom, originSettled, type LocalNode } from "../../lib/origin";
import { useDevices } from "./use-devices";
import { getHost } from "../../platform/host";
import { reportWindowChat, useChatWindows } from "../../lib/chat-windows";
import { placePayments } from "../../lib/payments";
import { ErrorBox, Skeleton, cx } from "../ui";
import { useApp } from "./app-root";
import { PaymentCard } from "./payments";
import { useBrowserPane } from "./use-browser-pane";
import { WorkspaceProvider, WorkspaceToggle, useWorkspace } from "./workspace";
import { DefaultDeviceCtx, LiveBrowserCtx, OpenLiveDeviceCtx, OpenLivePaneCtx, type OpenLiveDevice } from "./workspace/context";
import { useSessionDevices } from "./live/use-session-devices";
import { useScreens } from "./live/use-screens";
import { devKey, useLivePane, useWatch } from "./live/use-live-pane";
import { OPEN_DEVICE_PICKER } from "./live/events";
import { LiveSteerCtx, type LiveSteer } from "./live/browser-steer";
import { SIGNIN_EVENT, takeSignIn, type PendingSignIn } from "../../lib/site-signin";
import { DevicePicker } from "./live/device-picker";
import { DeviceChips } from "./live/device-chips";
import { useSessionWorkspaceEvents, useWorkspaces } from "./workspaces/use-workspaces";
import { WorkspaceChip } from "./workspaces/workspace-chip";
import { WorkspaceSuggestionBanner, useAutoAssignToast } from "./workspaces/workspace-banner";
import { NEW_CHAT_PARAM } from "../../lib/workspaces-ui";
import { activeBrowserScreen, removedOrigin, resolveLiveDevice, runningBrowserCall, runningComputerCall } from "../../lib/devices-ui";
import { DropZone } from "./chat/attachments";
import { rebindDraft, setDraftText } from "./chat/draft-store";
import { sessionKey } from "../../lib/outbox";
import { MAX_TITLE, PAGE_ROWS, TURNS, TURNS_MORE, overLatest, retryWhileWaking, stopWithRetry, storedAhead, waitRunsEnded, prependRows, renameFailure, turnStart, wakeState } from "../../lib/chat-core";
import { prefetcher } from "../../lib/chat-prefetch";
import { type ComposerHandle, type OutgoingAttachment, type SendOptions } from "./chat/composer";
import { ChatComposer, type ChatComposerProps } from "./chat/chat-composer";
import { useFollowUpSuggestion } from "./chat/followup";
export { ChatComposer, type ChatComposerProps };
import { ACTIVITY_LOG_MS, contextKey, MAX_SESSIONS, newIdemKey, REPLAY_HOLD_MS, STUCK_CHECK_MS, STUCK_MIN_MS, takeQuickAskNonce, turnAnswered, UNDO_MS } from "./chat/chat-helpers";
import { applyMessageBatch, createStreamEventBatcher, type StreamEventBatcher } from "./chat/stream-batcher";
import { usePendingChatDeletes } from "./chat/use-pending-deletes";
import { useChatStarters } from "./chat/use-chat-starters";
import { ChatHero, ChatStarters } from "./chat/empty";
import { onboardingRetry, onboardingSeenHere, useSaveOnboarding } from "./onboarding";
import { effectiveSeenAt, markSeenSilently, needsOnboarding, onboardingUndecided, type WelcomeRole } from "./onboarding-logic";
import { Icon } from "./icons";
import { WakeStatus } from "./wake-status";
import { AssistantTurn, ContextDivider, UserMessage } from "./chat/message";
import { HELPER_REREADS_MS, staleRowDelay, staleRowVerdict } from "./chat/stale-row";
import { SteerQueue } from "./chat/steer-queue";
import { AnswerTimerProvider } from "./chat/answer-timer";
import type { ApprovalAnswer } from "./chat/approval-card";
import { useAllowInAuto } from "./auto-allow-confirm";
import { LiveCardsProvider } from "./chat/live/context";
import { SwarmProvider, type RootInfo } from "./chat/swarm/context";
import { confirmOnDevice } from "./chat/swarm/answer";
import { TeamFocusContext, useTeamFocusController } from "./chat/team/focus";
import { helperAsks, useHelperAsks, useSwarmAccountFeed, type SwarmAccountSink } from "./chat/team/wire";
import { callLabel, runningCall } from "../../lib/chat-ui";
import { describeTool, memberKey, parseMemberKey, ROOT_KEY, type MemberKey } from "@hermes/client";
import { ChangesProvider } from "./chat/changes";
import { OrphanRuns } from "./chat/swarm/orphans";
import { SwarmStore, anyRunActive, startsHelpers, isSwarmApprovalEvent, isSwarmEventType } from "../../lib/swarm-ui";
import { noticeAsk } from "./chat/swarm/ask-notice";
import { isControlLine } from "@hermes/protocol";
import { JumpPill, useStickToBottom } from "./chat/scroll";
import { ChatsSidebar, useDesktop } from "./chat/sidebar";
import { SidebarToggle, useSidebar } from "./side";
import { ContextMenu, useContextMenuTrigger, type ContextMenuItem, type ContextMenuPoint } from "./modals";
import { useScopeNotifyItem } from "./notify-scope";
import { UiGlyph } from "./chat/tool-icons";
import { BackgroundChip, useBackgroundProcesses } from "./chat/background-chip";
import { OriginBadge, originName } from "./chat/origin-badge";
import { useDeviceDirectory } from "./chat/device-mark";
import { useEduChat } from "../learn/chat/study-mode";
import { parseDeepLink, wantsSend } from "../learn/chat/logic";
import { LearnGlyph } from "../learn/ui/glyphs";
import { DueChip } from "../learn/chat/due-chip";
// The study overlay (flashcards, quizzes) loads when a study link opens it (QA #99).
const StudyOverlayHost = lazy(async () => ({ default: (await import("../learn/overlay/study-overlay")).StudyOverlayHost }));
import "./chat/chat.css";
import { lazyPart, prefetchParts } from "../lazy-part";

// Split out of the first load (sf3-bundle): panes, layers and cards the first screen does not need. Each loads when it
// first renders (its own Suspense, never the page's) and all are prefetched on idle once the chat is interactive.
const Workspace = lazyPart(async () => (await import("./workspace/dock")).Workspace);
const LivePane = lazyPart(async () => (await import("./live/live-pane")).LivePane);
const MemberLayer = lazyPart(async () => (await import("./chat/team/member-layer")).MemberLayer);
const PinnedAsks = lazyPart(async () => (await import("./chat/team/pinned-asks")).PinnedAsks);
/** The welcome's shape, nothing to press: shown while the chat list decides whether this account gets the welcome. */
function WelcomeHold() {
  return (
    <div className="ct-onb ct-onb-hold" aria-hidden data-testid="first-run-hold">
      <Skeleton className="size-[72px] rounded-full" />
      <Skeleton className="mt-3 h-[30px] w-40" />
      <Skeleton className="mt-2 h-[18px] w-64 max-w-full" />
      <div className="ct-interests">{Array.from({ length: 9 }, (_, i) => <span key={i} className="ct-interest" />)}</div>
    </div>
  );
}
const FirstRun = lazyPart(async () => (await import("./onboarding")).FirstRun, <div className="min-h-[420px]" aria-hidden />);

const NO_CHANGES: ChangeRecord[] = [];
const STEER_KEY = "vixi.steerQueue.v1";

export function Chat() {
  // Once the chat is up, fetch the split-out parts (panes, cards, dialogs) on idle so opening one is instant.
  useEffect(() => { prefetchParts(); }, []);
  return (
    <WorkspaceProvider>
      <ChatPage />
    </WorkspaceProvider>
  );
}

function ChatPage() {
  const { client, toast, dismissToast, payments, setOpenSessionId, onEvent, settings, user: me, instance, onReconnect, devices: deviceStore, ws: socketState } = useApp();
  // Vixi asleep or waking: the chat stays usable (app-root's inline gate, WakeStatus above the composer and on the
  // welcome). A send waits at the edge while Vixi wakes.
  const running = instance.status === "running";
  const t = useT("app.chat.page");
  const to = useT("app.chat.origin");
  const tc = useT("app.common");
  const te = useT("app.chat.edit");
  const tcx = useT("app.chat.context");
  const tar = useT("app.chat.archive");
  const tsb = useT("app.chat.sidebar");
  const ws = useWorkspace();
  const router = useRouter();
  const params = useSearchParams();
  const active = params.get("s");
  // A new chat started inside a workspace (/app?ws=<id>, workspaces contract §D3): assigned before its first message runs.
  const pendingWs = active ? null : params.get(NEW_CHAT_PARAM);
  const pendingWsRef = useRef(pendingWs);
  pendingWsRef.current = pendingWs;
  const desktop = useDesktop();
  const [sessions, setSessions] = useState<Session[] | null>(null);
  // Workspaces (contract §D): the list's workspace fields stay live; Vixi's own moves toast with Undo.
  useSessionWorkspaceEvents(setSessions);
  useAutoAssignToast(active);
  const { store: wsStore } = useWorkspaces();
  const [sessError, setSessError] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  // Swarm runs of the open chat (Run cards): fed by every stream event below, snapshots on open and at turn end.
  const swarm = useMemo(() => new SwarmStore(client), [client]);
  useEffect(() => () => swarm.dispose(), [swarm]);
  // S11: the helper re-reads after a turn (refreshHelpersAfterTurn) end with the page or a chat switch.
  const helperRereads = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => { for (const t of helperRereads.current) clearTimeout(t); helperRereads.current = []; }, [swarm, active]);
  // Run notices are toasted, except one about a helper's ask ("<raw goal> is waiting for your approval"): the ask itself
  // already shows in this chat (its card, the pinned stack in a helper's chat, the dock row's "Needs you", a tap), and a
  // toast there only covered the composer and the dock.
  useEffect(() => {
    swarm.onNotice = (n) => {
      if (noticeAsk(swarm.getState(), n)) return;
      toast(n.text, n.level === "warn" ? "error" : "info");
    };
    return () => { swarm.onNotice = null; };
  }, [swarm, toast]);
  // The person's socket carries helpers' events and asks (§14.2): the store re-reads runs only while it is down.
  useEffect(() => { swarm.setSocket(socketState === "open"); }, [swarm, socketState]);
  // A socket closed for good (sign-out, the loop gave up): the store starts no fallback reads (§14.2 client signals).
  useEffect(() => client.events?.onSocket("closed", ({ final }) => { if (final) swarm.setSocket(false, true); }), [client, swarm]);
  // Who the composer talks to = the chat on screen: the main chat, or a helper's (`?helper=<run>:<member>`).
  const parentOf = useCallback((key: MemberKey): MemberKey => {
    const k = parseMemberKey(key);
    if (!k) return ROOT_KEY;
    const run = swarm.getState().runs[k.runId];
    let p = run?.members[k.memberId]?.parentId ?? null;
    // Not loaded yet (a cold start from a link): an ask of that helper carries its tree path, so Back goes to the same
    // place whether the run's rows arrived or not.
    if (!p && run) {
      const path = run.approvals.find((a) => a.member_id === k.memberId && a.path?.length)?.path;
      if (path && path.length > 1) p = path[path.length - 2]!.member_id;
    }
    return p && p !== "root" && (!run?.members[p] || run.members[p]!.kind !== "root") ? memberKey(k.runId, p) : ROOT_KEY;
  }, [swarm]);
  const teamFocus = useTeamFocusController({ router, sessionId: active, helper: params.get("helper"), parentOf });
  // Open helper asks per chat (§14.2, shared with every page's sidebar): the sidebar marks chats that need you, and each
  // GET asks answer lands in the swarm store, so a card shows even when its event was missed.
  const asksBySession = useHelperAsks(client);
  useEffect(() => helperAsks(client).onSeed((asks) => { for (const a of asks) swarm.applyAsk(a.session_id, a); }), [client, swarm]);
  const askSink = useMemo<SwarmAccountSink>(() => ({
    event: (sid, type, raw) => swarm.apply(sid, type, raw, Date.now(), "account"),
    ask: (sid, a) => {
      swarm.applyAsk(sid, a);
      // A helper newly needs the person while they look at Vixi: one light tap on phones (the card is on screen now).
      if (typeof document !== "undefined" && document.visibilityState === "visible") { const h = getHost(); if (h.caps.haptics) h.haptic?.("tap"); }
    },
    askDone: (sid, b) => swarm.applyAskDone(sid, b),
  }), [swarm]);
  useSwarmAccountFeed(client, askSink);
  const [msgState, setMsgState] = useState<"idle" | "loading" | "error">("idle");
  const [msgError, setMsgError] = useState<string | null>(null);
  /** The open chat's history read is waiting for Vixi to wake (shown under the skeleton). */
  const [waking, setWaking] = useState(false);
  useEffect(() => { if (msgState !== "loading") setWaking(false); }, [msgState]);
  const tgate = useT("app.nav.gate");
  const [streaming, setStreaming] = useState(false);
  /** Messages sent while a turn ran (@hermes/client chat-edit.ts): queued as the next message, or steered in by Send now.
   *  Kept per tab across a reload (sessionStorage: one tab's queue must never be sent by another tab too). */
  const [steers, setSteers] = useState<SteerItem<HeldSteerState>[]>(() => { try { return restoreSteers(JSON.parse(sessionStorage.getItem(STEER_KEY) ?? "[]")); } catch { return []; } });
  const steersRef = useRef(steers);
  steersRef.current = steers;
  useEffect(() => { try { sessionStorage.setItem(STEER_KEY, JSON.stringify(steersToKeep(steers))); } catch { /* private mode */ } }, [steers]);
  /** Items read back after a reload: the chat's turn may still run (this tab just does not follow it yet), so the
   *  instance is asked before the first of them goes. */
  const restoredSteers = useRef(new Set(steers.map((x) => x.id)));
  const checkingRun = useRef<string | null>(null);
  /** The queued message being edited in place: the queue waits for it (Save or Cancel). */
  const [editingSteer, setEditingSteer] = useState<string | null>(null);
  /** Chats whose turn took a steer: its stored transcript (with your steer as its own message) replaces the live view at the end. */
  const reloadAfterTurn = useRef(new Set<string>());
  /** The open chat shows remembered rows because its read failed (Vixi asleep or waking): read it again once Vixi runs. */
  const staleTranscript = useRef<string | null>(null);
  /** Chats whose turn you stopped -> the texts waiting there at that moment: they are held ("Not sent") instead of going
   *  out as the next turn (QA #15). A message typed after Stop is not in it and goes next as usual. Consumed by that
   *  turn's end. */
  const stoppedBy = useRef(new Map<string, Set<string>>());
  /** Turns whose stream we closed ourselves to make room for a Send now (the instance did not yield in time): "Done", not "Stopped". */
  const sendNowAborts = useRef(new WeakSet<AbortController>());
  /** Runs we asked the instance to end (Stop, or Send now's fallback): the next send waits until they are over (waitRunsEnded). */
  const endingRuns = useRef(new Set<string>());
  /** The approval mode in effect for this chat (from the composer's permission pill); Auto cards depend on it. */
  const [chatMode, setChatMode] = useState<string | null>(null);
  // The app sidebar (side.tsx) holds the chat list: a column on desktop, a drawer below 768 px.
  const side = useSidebar();
  const setDrawer = (open: boolean) => { if (!side.desktop) side.setOpen(open); };
  const collapsed = !side.open;
  const [scrolled, setScrolled] = useState(false);
  /** Chats deleted in the last few seconds (Undo still possible) or whose DELETE is in flight: hidden from the list. */
  const abortRef = useRef<AbortController | null>(null);
  const runRef = useRef<{ ac: AbortController; runId: string | null; stopRequested: boolean } | null>(null);
  /** Set while this tab follows a run it did not start (another device, or a reload): the composer says where it runs. */
  const activeRef = useRef(active);
  activeRef.current = active;
  // Where new chats run: this computer when the desktop shell's node is paired, else the cloud. Never decided once and
  // kept: it follows the device store (so it is right again after Vixi wakes, after pairing, on a presence event), and a
  // shell that did not answer the first time is asked again.
  const dev = useDevices();
  const localReader = useMemo(() => localNodeReader(getHost()), []);
  const [localNode, setLocalNode] = useState<LocalNode | null>(null);
  useEffect(() => {
    if (!localReader.has || localNode) return;
    let live = true;
    void localReader.get().then((l) => { if (live && l) setLocalNode(l); });
    return () => { live = false; };
  }, [localReader, localNode, dev.version, running]);
  const origin = useMemo(() => originFrom(dev.computers, localNode), [dev.computers, localNode]);
  const originRef = useRef(origin);
  originRef.current = origin;
  const skipLoad = useRef<string | null>(null);
  const composer = useRef<ComposerHandle>(null);
  const chatTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const scheduleChatTimer = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      chatTimersRef.current.delete(id);
      fn();
    }, ms);
    chatTimersRef.current.add(id);
    return id;
  }, []);
  useEffect(() => () => {
    for (const id of chatTimersRef.current) clearTimeout(id);
    chatTimersRef.current.clear();
  }, []);
  const background = useBackgroundProcesses(client, active, running);
  const searchMessages = useCallback((q: string) => client.searchSessions(q), [client]);
  const { scrollRef, contentRef, away, scrollToBottom } = useStickToBottom(streaming);
  const messagesRef = useRef(messages);
  /** The journal seq of the last turn this tab ran or followed to its end (session.activity: was a turn missed?). */
  const lastRunSeq = useRef<{ sid: string; seq: number } | null>(null);
  messagesRef.current = messages;

  // Study mode + study context (education contract §4), and "Turn into…" / teacher deep links (/app?q=…&set=…&mode=…&edu=…).
  const eduChat = useEduChat(active);
  const [prefill, setPrefill] = useState<{ text: string; n: number } | null>(null);
  const deepLink = params.get("q") ?? params.get("set") ?? params.get("mode") ?? params.get("class") ?? params.get("assignment") ?? params.get("edu");
  useEffect(() => {
    if (!deepLink) return;
    const { prefill: text, ctx } = parseDeepLink(params);
    // A deep link defines the whole study context: drop any set/class/assignment left from an earlier one.
    if (ctx) eduChat.update({ setId: undefined, classId: undefined, assignmentId: undefined, ...ctx });
    // Mac quick ask: sends only with the nonce the native app injected into this web view (quickask-contract.md); any other link pre-fills.
    const nonce = takeQuickAskNonce();
    if (text && wantsSend(params, nonce.value, nonce.used)) { nonce.consume(); void send(text); }
    else if (text) { setDraftText(sessionKey(me.id, active), text); setPrefill((p) => ({ text, n: (p?.n ?? 0) + 1 })); }
    router.replace(active ? `/app?s=${encodeURIComponent(active)}` : "/app");
  }, [deepLink]); // eslint-disable-line react-hooks/exhaustive-deps
  // Study overlays over this chat (/app?study=…, ?grade=…). Closing keeps the chat (only the param goes).
  const study = params.get("study");
  const grade = params.get("grade");
  const chatWindows = useChatWindows();
  const tw2 = useT("app.windows");
  const [headMenu, setHeadMenu] = useState<ContextMenuPoint | null>(null);
  const headTrig = useContextMenuTrigger(setHeadMenu);
  const closeHeadMenu = useCallback(() => setHeadMenu(null), []);
  const exportChat = useCallback((id: string) => router.push(`/app/learn/print/chat/${encodeURIComponent(id)}?print=1`), [router]);
  const closeOverlay = useCallback(() => router.replace(active ? `/app?s=${encodeURIComponent(active)}` : "/app", { scroll: false }), [router, active]);
  const [composerAction, setComposerAction] = useState<{ kind: "grade-files" | "grade-lms" | "attach"; n: number } | null>(null);

  // This chat's payments render inline (the banner shows the others).
  useEffect(() => { setOpenSessionId(active); return () => setOpenSessionId(null); }, [active, setOpenSessionId]);

  // The workspace sees this chat live (browser view, activity, files).
  const { setFeed } = ws;
  useEffect(() => { setFeed({ sessionId: active, messages, streaming }); }, [setFeed, active, messages, streaming]);


  // Local edits (rename/delete) bump this; a list fetched before the edit must not overwrite it.
  const listEpoch = useRef(0);
  const [sessLimit, setSessLimit] = useState(50);
  /** session.activity frames of the last minute: a list fetch answers from a snapshot taken before some of them. */
  const actLog = useRef<Array<{ at: number; a: SessionActivity }>>([]);
  const loadSessions = useCallback(async () => {
    const epoch = listEpoch.current;
    const asked = Date.now();
    try {
      // While Vixi wakes, control's index lists the chats at once; titles and previews merge in once it runs.
      const list = running ? await client.sessions(sessLimit) : await client.controlSessions(sessLimit);
      setSessError(null);
      // Frames that arrived while the list was on its way are newer than it: they go back on top, so a run that ended
      // (or started) meanwhile is not shown the old way until the next frame.
      if (epoch === listEpoch.current) setSessions(mergeSessionList(list, actLog.current.filter((x) => x.at >= asked).map((x) => x.a)));
    } catch (e) { setSessError(errorMessage(e)); setSessions((s) => s ?? []); }
  }, [client, sessLimit, running]);
  useEffect(() => { void loadSessions(); }, [loadSessions]);
  const loadSessionsRef = useRef(loadSessions);
  loadSessionsRef.current = loadSessions;
  const loadForDevice = useCallback((device: string) => client.controlSessions(MAX_SESSIONS, device), [client]);
  // Back online: the list reloads by itself and the "Can't reach Vixi" box goes away (QA-033).
  useEffect(() => {
    const up = () => void loadSessions();
    addEventListener("online", up);
    return () => removeEventListener("online", up);
  }, [loadSessions]);

  // First-run welcome (onboarding.tsx): once per account, on an empty new chat with no chats yet. An older server
  // without settings.onboarding cannot store it, so it never shows there.
  const onboarding = (settings as Partial<typeof settings>).onboarding;
  const saveOnboarding = useSaveOnboarding();
  const sawDeepLink = useRef(false);
  if (deepLink) sawDeepLink.current = true;
  const [obRetry] = useState(() => onboardingRetry(me.id));
  const workRoute = usePathname().startsWith("/app/work");
  // Seen on this device but the save has not reached the server before this reload (QA-171): the welcome stays away.
  const [obSeenHere] = useState(() => onboardingSeenHere(me.id));
  const gate = onboarding && !obRetry
    ? { seenAt: effectiveSeenAt(onboarding.seenAt, obSeenHere), sessions: sessError ? null : sessions, active, deepLink: sawDeepLink.current, work: workRoute }
    : null;
  // Someone who already put the cursor in the composer while the chat list was loading has skipped the welcome: it never
  // takes the composer away from under them (the draft would end up behind it). Counted as Skip once the list is in.
  const [composerUsed, setComposerUsed] = useState(false);
  // The welcome only ever comes first. Once this visit has shown the plain new chat (the list failed, then loaded), it
  // stays: nothing a person was given is swapped away under them. The welcome comes on the next visit.
  const [chatShown, setChatShown] = useState(false);
  const showWelcome = !!gate && needsOnboarding(gate) && !composerUsed && !chatShown;
  // Unseen account, chat list still loading (a failed list counts as decided): hold the empty state blank.
  const welcomeUndecided = !!gate && !sessError && onboardingUndecided(gate);
  const welcomeRef = useRef(showWelcome);
  welcomeRef.current = showWelcome;
  const picks = useRef<Interest[]>(onboarding?.interests ?? []);
  const pickedRole = useRef<WelcomeRole | undefined>(undefined);
  const obSaved = useRef(false);
  // `again`: a tap on Skip / Continue / Done always lands, even when an earlier finish already saved (so a Skip can never be
  // a dead button over a hidden composer). The boot-time paths below stay once-only: they re-run on every settings change.
  const finishOnboarding = useCallback(async (interests: Interest[], role?: WelcomeRole, o: { again?: boolean } = {}) => {
    if (obSaved.current && !o.again) return;
    obSaved.current = true;
    await saveOnboarding(interests, role);
    startersReload.current();
  }, [saveOnboarding]);
  // A save that failed last time is sent once more on this boot (also for an account that already saw the welcome:
  // an edit from Settings leaves the same retry key). Accounts with chats are marked seen silently.
  useEffect(() => {
    if (!onboarding) return;
    if (obRetry) { void finishOnboarding(obRetry); return; }
    if (onboarding.seenAt !== null) return;
    if (markSeenSilently({ seenAt: onboarding.seenAt, sessions })) void finishOnboarding(onboarding.interests);
  }, [sessions, onboarding, obRetry, finishOnboarding]);
  useEffect(() => {
    if (composerUsed && gate && needsOnboarding(gate)) void finishOnboarding(picks.current, pickedRole.current);
  }, [composerUsed, gate?.seenAt, gate?.sessions, finishOnboarding]); // eslint-disable-line react-hooks/exhaustive-deps
  const startersReload = useRef<() => void>(() => undefined);

  const [loadSeq, setLoadSeq] = useState(0);
  // A chat opens on its newest page of stored rows and draws its newest TURNS turns; reaching the top draws more, then
  // reads the page before (QA-030/037, sf3-page). `rows`: every stored row read so far, oldest first, contiguous up to the
  // newest; `read`: the run outcomes and cards of the last read (an older page is drawn with them, no second read).
  const rowsRef = useRef<SessionMessage[]>([]);
  const readRef = useRef<{ runs: RunOutcome[]; cards: StoredApproval[] }>({ runs: [], cards: [] });
  const [moreOlder, setMoreOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  const [turns, setTurns] = useState(TURNS);
  const moreOlderRef = useRef(moreOlder);
  moreOlderRef.current = moreOlder;
  // Older turns drawn above the view: keep what is on screen where it is (distance from the bottom, set before the draw).
  const keepFromBottom = useRef<number | null>(null);
  /** The open chat's file change records (docs/CODING.md): with the history, and again after each turn ends. */
  const [changes, setChanges] = useState<{ sid: string; list: ChangeRecord[] }>({ sid: "", list: [] });
  const refreshChanges = useCallback(async () => {
    const sid = activeRef.current;
    if (!sid) return;
    const list = await client.sessionChanges(sid);
    if (activeRef.current === sid) setChanges({ sid, list });
  }, [client]);
  // A turn just ended: its record is written at the turn's end, so fetch now and once more a moment later.
  const wasStreaming = useRef(false);
  useEffect(() => {
    const ended = wasStreaming.current && !streaming;
    wasStreaming.current = streaming;
    if (!ended) return;
    void refreshChanges();
    const t = setTimeout(() => void refreshChanges(), 2500);
    return () => clearTimeout(t);
  }, [streaming, refreshChanges]);
  /** Loads a chat's history; returns it (null on error). `quiet`: no skeleton, and never replaces a live turn (a run this
   *  tab is sending or following owns the list until it ends). */
  // A row the pointer rests on starts its chat's read (lib/chat-prefetch): the open below takes it over.
  const openReads = useMemo(() => prefetcher((id: string) => Promise.all([client.history(id, { changes: true, limit: PAGE_ROWS }), client.sessionApprovals(id)])), [client]);
  const prefetchChat = useCallback((id: string) => {
    if (id === activeRef.current || isRunActive(sessionsRef.current?.find((s) => s.id === id)?.run_state)) return;
    openReads.start(id);
  }, [openReads]);
  const loadMessages = useCallback(async (id: string, opts: { quiet?: boolean; keepPlace?: boolean } = {}): Promise<UiMessage[] | null> => {
    // A chat read before shows its remembered rows at once (Vixi may be asleep or waking: the read below can be held or
    // fail); the stored transcript replaces them when it arrives (QA #16).
    const key = transcriptKey(me.id, id);
    const prior = cachedTranscript<UiMessage>(key);
    if (!opts.quiet) {
      setMsgError(null); setWaking(false);
      if (prior && !abortRef.current) { setMessages([...prior]); setMsgState("idle"); if (!opts.keepPlace) setLoadSeq((n) => n + 1); }
      else setMsgState("loading");
    }
    try {
      // The cards the turns showed come from the instance's journal (the stored transcript does not carry them).
      // Vixi waking (an on-device runner reconnecting after a restart): the read waits and tries again for up to ~2 min,
      // the skeleton says "Waking Vixi…"; only then the calm error with Try again.
      let pre = opts.quiet ? null : openReads.take(id);
      const [h, cards] = await retryWhileWaking(() => { const r = pre ?? Promise.all([client.history(id, { changes: true, limit: PAGE_ROWS }), client.sessionApprovals(id)]); pre = null; return r; }, {
        stop: () => activeRef.current !== id,
        onWaiting: () => { if (!opts.quiet && activeRef.current === id) setWaking(true); },
      });
      if (activeRef.current !== id) return null;
      // Older pages read before stay in front of the newest page (it slides forward while the chat grows).
      const merged = rowsRef.current.length > h.messages.length ? overLatest(rowsRef.current, h.messages, h.more) : null;
      rowsRef.current = merged ?? h.messages;
      readRef.current = { runs: h.runs, cards };
      if (!merged || merged.length === h.messages.length) { moreOlderRef.current = h.more; setMoreOlder(h.more); }
      const ms = drawRows(id, merged ? moreOlderRef.current : h.more);
      setChanges({ sid: id, list: h.changes });
      swarm.open(id, ms.some((m) => m.tools.some((t) => startsHelpers(t.name))), true);
      // A turn this tab is sending or following owns the list until it ends, whichever load this is (QA-031: history
      // that resolves after Send must not replace the live turn). The stored transcript is shown once the turn ends.
      afterHistoryRead(key, { ok: true, rows: ms });
      if (abortRef.current) { reloadAfterTurn.current.add(id); setMsgState("idle"); return ms; }
      // A quiet read right after a turn failed can come before the instance recorded the failure: its card stays.
      if (opts.quiet) setMessages((cur) => keepLiveFailure(cur, ms)); else setMessages(ms);
      setMsgState("idle"); if (!opts.keepPlace) setLoadSeq((n) => n + 1);
      contextBus.refresh(id);   // a reload follows a rewind / edit / fork / compaction: the ring reads its figure again
      return ms;
    } catch (e) {
      // Vixi asleep, waking or in line: remembered rows stay on screen (no error) and are read again once it runs. A
      // definite answer (the chat is gone, not yours, a helper's) or a failure while it runs shows as before.
      const definite = e instanceof HermesApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
      if (definite && e.status === 404) forgetTranscript(key);
      if (!definite && !instanceRunningRef.current && activeRef.current === id && afterHistoryRead(key, { ok: false })) { staleTranscript.current = id; if (!opts.quiet) setMsgState("idle"); return null; }
      if (!opts.quiet && prior && activeRef.current === id && !abortRef.current) setMessages([]);
      if (!opts.quiet) { setMsgError(errorMessage(e)); setMsgState("error"); }
      return null;
    }
  }, [client, swarm, me.id, openReads]); // eslint-disable-line react-hooks/exhaustive-deps
  // Vixi runs again: a chat showing remembered rows (its read failed while asleep or waking) is read from the instance.
  const instanceRunning = instance?.status === "running";
  const instanceRunningRef = useRef(instanceRunning);
  instanceRunningRef.current = instanceRunning;
  useEffect(() => {
    const id = staleTranscript.current;
    if (!instanceRunning || !id || id !== active) return;
    staleTranscript.current = null;
    void loadMessages(id, { quiet: true });
  }, [instanceRunning, active, loadMessages]);
  /** Reaching the top ("Load earlier"): more turns already read are drawn first, then the page before them is read
   *  (QA-030/037). What is on screen stays put. While a turn runs, only turns already read are drawn (the live list is
   *  this tab's until it ends). */
  const olderBusy = useRef(false);
  const loadEarlier = useCallback(async () => {
    const id = activeRef.current;
    if (!id || olderBusy.current) return;
    const el = scrollRef.current;
    const keep = () => { if (el) keepFromBottom.current = el.scrollHeight - el.scrollTop; };
    if (turnStart(messagesRef.current, turns) > 0) { keep(); setTurns((n) => n + TURNS_MORE); return; }
    if (!moreOlderRef.current || abortRef.current) return;
    olderBusy.current = true; setLoadingOlder(true); setOlderFailed(false);
    try {
      const page = await client.messagesPage(id, { offset: rowsRef.current.length, limit: PAGE_ROWS });
      if (activeRef.current !== id || abortRef.current) return;
      rowsRef.current = prependRows(page.rows, rowsRef.current);
      setMoreOlder(page.more); moreOlderRef.current = page.more;
      // The turns already on screen keep their objects: only the new ones render (memoized rows).
      const had = new Map(messagesRef.current.map((m) => [m.id, m]));
      const ms = drawRows(id, page.more).map((m) => had.get(m.id) ?? m);
      keep();
      setMessages(ms); setTurns((n) => n + TURNS_MORE);
      afterHistoryRead(transcriptKey(me.id, id), { ok: true, rows: ms });
    } catch { setOlderFailed(true); } finally { olderBusy.current = false; setLoadingOlder(false); }
  }, [client, turns, me.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The stored rows read so far, as the thread shows them. While older rows exist, a turn cut by the page edge (its
  // message is on the page before) is left out until that page is read.
  function drawRows(id: string, more: boolean): UiMessage[] {
    const row = sessionsRef.current?.find((s) => s.id === id);
    const ms = withStoredApprovals(fromHistory(rowsRef.current, readRef.current.runs, { running: row ? isRunActive(row.run_state) : true }), readRef.current.cards);
    if (!more) return ms;
    const first = ms.findIndex((m) => m.role === "user" && !m.teamNote);
    return first > 0 ? ms.slice(first) : ms;
  }
  // Older turns drawn: the view stays on what it showed (CSS scroll anchoring does it in Chromium; WebKit has none).
  useLayoutEffect(() => {
    const el = scrollRef.current, keep = keepFromBottom.current;
    if (!el || keep === null) return;
    keepFromBottom.current = null;
    el.scrollTop = el.scrollHeight - keep;
  }, [messages, turns]); // eslint-disable-line react-hooks/exhaustive-deps
  // Rows drawn once in full are marked for content-visibility (chat.css): their remembered height is then the real one.
  useEffect(() => {
    let b = 0;
    const a = requestAnimationFrame(() => { b = requestAnimationFrame(() => {
      for (const li of contentRef.current?.querySelectorAll<HTMLElement>("ol.ct-thread > li:not([data-cv])") ?? []) li.dataset.cv = "";
    }); });
    return () => { cancelAnimationFrame(a); cancelAnimationFrame(b); };
  }, [messages.length, turns, msgState]); // eslint-disable-line react-hooks/exhaustive-deps
  // Near the top: the next turns come by themselves (the button stays for keyboards and a failed read).
  const earlierRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const el = earlierRef.current, root = scrollRef.current;
    if (!el || !root || typeof IntersectionObserver === "undefined" || olderFailed) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting) && root.scrollHeight > root.clientHeight) void loadEarlier(); }, { root, rootMargin: "1200px 0px 0px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [loadEarlier, messages.length, turns, loadingOlder, olderFailed, msgState]); // eslint-disable-line react-hooks/exhaustive-deps
  // A freshly loaded chat opens at its latest message.
  useLayoutEffect(() => { if (loadSeq) scrollToBottom({ instant: true }); }, [loadSeq, scrollToBottom]);

  useLayoutEffect(() => {
    setDrawer(false);
    swarm.open(active, false);
    rowsRef.current = []; readRef.current = { runs: [], cards: [] }; setMoreOlder(false); moreOlderRef.current = false; setOlderFailed(false); setTurns(TURNS); keepFromBottom.current = null;
    if (!active) { leave(); setMessages([]); setMsgState("idle"); return; }
    if (skipLoad.current === active) { skipLoad.current = null; return; }
    leave();
    // History first, then follow a run that is still going (started on another device, or before a reload).
    void loadMessages(active).then((ms) => { if (ms && !abortRef.current) void follow(active); });
  }, [active, loadMessages]); // eslint-disable-line react-hooks/exhaustive-deps
  // A chat opened later (switching chats) gets the asks already known for it at once, and its runs' snapshots even when
  // the latest history page has no delegate_task call (helpers that outlived a long conversation).
  // A link or push that opens a helper (same chat, new ?helper=) closes the phone drawer like opening a chat does.
  useEffect(() => { if (teamFocus.focus !== ROOT_KEY) setDrawer(false); }, [teamFocus.focus]); // eslint-disable-line react-hooks/exhaustive-deps
  const asksHere = active ? asksBySession.get(active)?.size ?? 0 : 0;
  useEffect(() => {
    if (!active || !asksHere) return;
    for (const a of helperAsks(client).asksOf(active)) swarm.applyAsk(active, a);
    swarm.open(active, true);
  }, [active, asksHere, client, swarm]);
  // A link or push to a helper whose run this chat has not read (a cold start, a run older than the latest history page
  // with no open ask): read it now, so its status, Stop and composer come. Until then its composer waits ("loading").
  const focusRun = teamFocus.focus !== ROOT_KEY ? parseMemberKey(teamFocus.focus)?.runId ?? null : null;
  useEffect(() => { if (active && focusRun) void swarm.ensure(focusRun); }, [active, focusRun, swarm]);

  // History loaded before the sessions list did (run state unknown, treated as live): re-derive once the row arrives.
  // Only when the row arrived after this chat opened: a switch to a listed chat already read it with the row known, and a
  // second read here doubled every chat open (sf2-perf: 2 x 2.5 MB for a long chat).
  const activeRowKnown = !!(active && sessions?.some((s) => s.id === active));
  const rowSeen = useRef<{ id: string | null; known: boolean }>({ id: null, known: false });
  useEffect(() => {
    const prev = rowSeen.current;
    rowSeen.current = { id: active, known: activeRowKnown };
    if (!active || !activeRowKnown || abortRef.current) return;
    if (prev.id === active && !prev.known) void loadMessages(active, { quiet: true });
  }, [active, activeRowKnown]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving the page only stops following: runs belong to the account and keep going (Stop is explicit).
  useEffect(() => () => leave(), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Live list rows (origin, running) from session.activity; a run starting elsewhere in the open chat is followed here.
  useEffect(() => onEvent(SESSION_ACTIVITY, (body) => {
    const a = body as SessionActivity;
    if (!a || typeof a.sessionId !== "string") return;
    const before = sessionsRef.current?.find((x) => x.id === a.sessionId);   // the row as this tab knew it
    openReads.drop(a.sessionId);   // a read started on hover is older than this
    const now = Date.now();
    actLog.current = [...actLog.current.filter((x) => now - x.at < ACTIVITY_LOG_MS), { at: now, a }];
    setSessions((list) => (list ? applySessionActivity(list, a) : list));
    // follow() claims the chat synchronously, so a second activity for the same run is a no-op.
    if (a.sessionId === activeRef.current && isRunActive(a.runState) && !abortRef.current) void followRef.current(a.sessionId, { refresh: true });
    // A turn of the open chat ran and ended between two of these frames (a sub-second turn, a full chat failing at once),
    // so this tab never followed it; or it ended with no answer shown here: the stored transcript (with the recorded
    // outcome) brings it. A turn this tab ran or followed itself is no reason (its last seq is known).
    else if (a.sessionId === activeRef.current && !abortRef.current) {
      const own = lastRunSeq.current?.sid === a.sessionId ? lastRunSeq.current.seq : -1;
      const seen = Math.max(typeof before?.last_seq === "number" ? before.last_seq : -1, own);
      const missed = !isRunActive(before?.run_state) && seen >= 0 && a.lastSeq > seen;
      if (missed || messagesRef.current[messagesRef.current.length - 1]?.role === "user") void loadMessages(a.sessionId, { quiet: true });
    }
    // A helper of the open chat waits for the person (§14.1): make sure its card is here even if its event was missed.
    if (a.sessionId === activeRef.current && a.runState === "waiting_for_approval") swarm.refresh("asks");
  }), [onEvent, swarm, loadMessages, openReads]);

  // The realtime socket came back (sleep, a deploy, a network change): whatever it would have said meanwhile is lost.
  // The list is read again, and the open chat is checked against the instance: a run going there is followed, one that
  // finished meanwhile shows its stored answer. A run this tab already follows needs nothing (its journal resumes itself).
  useEffect(() => onReconnect(() => {
    void loadSessionsRef.current();
    const sid = activeRef.current;
    if (!sid || abortRef.current) return;
    const row = sessionsRef.current?.find((x) => x.id === sid);
    client.sessionState(sid).catch(() => null).then((st) => {
      if (activeRef.current !== sid) return;
      const act = resyncAction(st, { following: !!abortRef.current, lastSeq: typeof row?.last_seq === "number" ? row.last_seq : null, rowActive: isRunActive(row?.run_state) });
      if (act === "follow") void followRef.current(sid, { refresh: true });
      else if (act === "reload") void loadMessages(sid, { quiet: true });
    });
  }), [onReconnect, client, loadMessages]);

  // Another device steered the turn running in this chat: show its text now, not when the turn ends (QA-168).
  useEffect(() => onEvent(SESSION_STEERED, (body) => {
    const b = body as SessionSteered | null;
    if (!b || typeof b.sessionId !== "string" || typeof b.text !== "string" || typeof b.runId !== "string") return;
    if (b.sessionId !== activeRef.current || !abortRef.current) return;   // not the open chat, or no run followed here yet
    const sid = b.sessionId;
    reloadAfterTurn.current.add(sid);   // the stored transcript has the steer where it really landed
    setMessages((ms) => withSteeredBubble(ms, b, steersRef.current.filter((x) => x.sessionId === sid)));
  }), [onEvent]);

  // A chat deleted (or archived) on another device leaves this list live; if it was open here, say so and start fresh.
  const ownDeletes = useRef(new Set<string>());
  useEffect(() => onEvent(SESSION_DELETED, (body) => {
    const id = (body as SessionDeleted | null)?.sessionId;
    if (typeof id !== "string" || !id) return;
    listEpoch.current++;
    setSessions((list) => (list ? applySessionDeleted(list, id) : list));
    if (id === activeRef.current && !ownDeletes.current.has(id)) {
      router.replace("/app");
      // The event does not say which of the two happened. An archived chat is still in the archive, so look there
      // before telling someone their chat was deleted.
      void client.archivedSessions().then((list) => list.some((x) => x.id === id), () => false)
        .then((archived) => toast(archived ? tar("elsewhere") : t("chatDeletedElsewhere")));
    }
  }), [onEvent, router, toast, t, tar, client]);

  // A scheduled job answered (its row normally arrives first through session.activity). Belt and braces: refetch the
  // list once if the row is still missing (control was briefly unreachable), and refresh the chat if it is the open one.
  useEffect(() => onEvent("reminder_done", (body) => {
    const id = (body as { sessionId?: unknown } | null)?.sessionId;
    if (typeof id !== "string" || !id) return;
    if (!sessionsRef.current?.some((x) => x.id === id)) void loadSessions();
    if (id === activeRef.current && !abortRef.current) void loadMessages(id, { quiet: true });
  }), [onEvent, loadSessions, loadMessages]);

  const placed = placePayments(messages, paymentsForSession(payments, active));
  const paymentCount = placed.trailing.length + [...placed.at.values()].reduce((n, l) => n + l.length, 0);

  const update = (id: string, f: (m: UiMessage) => UiMessage) => setMessages((ms) => {
    for (let i = ms.length - 1; i >= 0; i--) {
      if (ms[i]!.id === id) {
        const next = f(ms[i]!);
        if (next === ms[i]) return ms;
        const copy = ms.slice();
        copy[i] = next;
        return copy;
      }
    }
    return ms;
  });
  const streamBatcherRef = useRef<StreamEventBatcher | null>(null);
  if (!streamBatcherRef.current) {
    streamBatcherRef.current = createStreamEventBatcher((id, batch) => {
      setMessages((ms) => applyMessageBatch(ms, id, batch));
    });
  }
  const streamBatcher = streamBatcherRef.current;
  useEffect(() => () => streamBatcher.cancel(), [streamBatcher]);

  const { allow: allowAuto, dialog: allowAutoDialog } = useAllowInAuto();
  const answer = useCallback(async (msgId: string, a: UiApproval, picked: ApprovalAnswer) => {
    // Installed apps: money, merges, releases, signing and deletion need Face ID / Touch ID / Hello before Allow leaves the card.
    // (swarm/answer.ts: the same rule every helper card uses, so a helper's ask is never a way around it.)
    if (picked !== "deny" && !(await confirmOnDevice(getHost(), a, t("confirmDevice")))) return;
    // "Allow in Auto from now on": turn the key on in Settings → Auto mode (confirming it's them when needed), then allow once.
    if (picked === "auto") {
      if (!a.autoKey) return;
      update(msgId, (m) => setApprovalState(m, a, "sending"));
      let on = false;
      try { on = await allowAuto(a.autoKey); } catch (e) { toast(errorMessage(e), "error"); }
      if (!on) { update(msgId, (m) => setApprovalState(m, a, "pending")); return; }
    }
    const choice = picked === "auto" ? "once" : picked;
    update(msgId, (m) => setApprovalState(m, a, "sending"));
    try {
      const r = await client.answerApproval(a.runId, choice, a.requestId, a.generation);
      update(msgId, (m) => setApprovalState(m, a, ...answeredCard(choice, picked === "auto" ? "auto" : undefined, r)));
    } catch (e) {
      update(msgId, (m) => setApprovalState(m, a, "pending"));
      toast(errorMessage(e), "error");
    }
  }, [client, toast, t, allowAuto]);

  // Approve / Deny pressed on a web push notification (sw.js opens `?s=<chat>&approve=<id>&choice=once|deny`): answered
  // once, through `answer` above (same edge route and proof as the card's buttons), only while that card is still pending
  // and never for money or a card that needs the device check (lib/notice-actions.ts). The params then leave the URL.
  const pushAsk = noticeApproval(params);
  const noticeDone = useRef(new Set<string>());
  useEffect(() => {
    if (!pushAsk || !active) return;
    const key = `${active}|${pushAsk.id}|${pushAsk.choice}`;
    if (noticeDone.current.has(key)) return;
    const clear = () => { noticeDone.current.add(key); router.replace(`/app?s=${encodeURIComponent(active)}`, { scroll: false }); };
    const hit = findNoticeCard(messages, pushAsk.id);
    if (hit) {
      clear();
      if (!hit.blocked) void answer(hit.msgId, hit.card, pushAsk.choice);
      return;
    }
    // Already answered elsewhere, expired, or the card never arrives: drop the request after a while, answer nothing.
    const timer = setTimeout(clear, 15_000);
    return () => clearTimeout(timer);
  }, [pushAsk?.id, pushAsk?.choice, active, messages, answer, router]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * One run's event sink, shared by send() and follow(): run id capture (Stop), Live Activity steps, the browser transcript
   * poll flag, and the message model update. `st.ended` once a terminal event arrived; `st.lastSeq` = journal cursor.
   */
  function runSink(sid: string, asstId: string, ac: AbortController) {
    const turnHost = getHost();
    const st = { browsing: false, status: "done" as "done" | "failed" | "stopped", ended: false, lastSeq: 0 };
    const apply = (e: SeqChatEvent) => {
      const raw = (e.raw ?? null) as { run_id?: unknown; seq?: unknown } | null;
      const seq = typeof e.seq === "number" ? e.seq : typeof raw?.seq === "number" ? raw.seq : null;
      if (seq !== null && seq > st.lastSeq) st.lastSeq = seq;
      // Helpers' events (subagent.* / swarm.*) feed the Run cards; their run_id is not this chat run's (never Stop's id).
      if (isSwarmEventType(e.type)) { swarm.apply(sid, e.type, e.raw); return; }
      // A helper's ask also goes to the store (the one list every view reads); the bubble keeps its inline card too.
      if (isSwarmApprovalEvent(e.type)) swarm.apply(sid, e.type, e.raw);
      // The context ring (components/app/chat/context-ring.tsx): the instance pushes the meter after every model call and compaction.
      if (e.type === "context.usage") { contextBus.push(sid, e.raw); return; }
      if (e.type === "context.compacting") contextBus.compacting(sid, (raw as { phase?: unknown } | null)?.phase === "start");
      else if (e.type === "context.compacted") { contextBus.compacting(sid, false); contextBus.refresh(sid); }
      if (e.type === "tool.started") turnHost.turnActivity?.({ id: sid, phase: "step", step: String((e as { name?: string }).name ?? "Working").replace(/[_.-]+/g, " ").slice(0, 40) });
      else if (e.type === "assistant.delta") turnHost.turnActivity?.({ id: sid, phase: "step", step: "Writing the answer" });
      else if (e.type === "run.failed") st.status = "failed";
      // `done` alone is not an end: it is what a stream closes with, run or no run. Only a terminal event ends the turn.
      // (`run.backgrounded` is an instance from before the 2026-11-22 safety change moving a Send-now turn to the background:
      // there is no background turn any more, so it ends this turn like a stop.)
      if (e.type === "run.backgrounded" || e.type === "run.completed" || e.type === "run.failed" || e.type === "run.cancelled") {
        st.ended = true; refreshHelpersAfterTurn();
        contextBus.compacting(sid, false); contextBus.refresh(sid);
        lastRunSeq.current = { sid, seq: st.lastSeq };
        // What the turn read is in its transcript now; text it took but never read comes back here and goes next.
        if (steersRef.current.some((x) => x.sessionId === sid && x.state === "delivered")) reloadAfterTurn.current.add(sid);
        const pending = pendingSteerOf(e);
        const waiting = stoppedBy.current.get(sid);
        stoppedBy.current.delete(sid);
        setSteers((l) => { const next = steersAfterTurn(l, sid, pending, e.type === "run.cancelled" && !waiting); return waiting ? holdSteers(next, sid, waiting) : next; });
        // Another device may have steered this turn (its text is a stored user message this tab never saw): when the
        // stored transcript holds more user messages than this tab shows, load it once the turn is over.
        void client.messagesPage(sid, { limit: PAGE_ROWS }).then(({ rows: h }) => {
          if (activeRef.current !== sid) return;
          // Counted as a reload shows them: a row the platform wrote (a helper's result delivered at the turn's end, a
          // compaction's hidden summary) is no message of anyone's, and reloading for it would drop this turn's cards.
          // Only the stretch the newest page covers is compared (older pages may be on screen too).
          if (storedAhead(fromHistory(h), messagesRef.current)) void loadMessages(sid, { quiet: true });
        }).catch(() => undefined);
      }
      if (e.type === "tool.started" && isBrowserTool((e as { name: string }).name)) st.browsing = true;
      // Vixi summarized the earlier messages during this turn (UX-1): once it ends, the stored transcript (the archived
      // messages, the divider and its summary) replaces the live view.
      if (e.type === "context.compacted" || (e.type === "context.compacting" && (raw as { phase?: unknown } | null)?.phase === "done")) reloadAfterTurn.current.add(sid);
      const r = runRef.current;
      const runId = raw?.run_id;
      if (r && r.ac === ac && !r.runId && typeof runId === "string") {
        r.runId = runId;
        if (r.stopRequested) stopRemote(runId, ac);
      }
      if (e.type === "done") { streamBatcher.flush(); return; }
      streamBatcher.push(asstId, e);
      // Send now ended this turn (run.cancelled is the harness's own interrupt): the answer so far stays and it reads as done, never "Stopped".
      if (e.type === "run.cancelled" && steersRef.current.some((x) => x.sessionId === sid && x.state === "interrupting")) update(asstId, (m) => (m.status === "stopped" && !m.stopReason ? { ...m, status: "done" } : m));
      // The chat's computer went offline mid-run: say which one (the card then offers "Try again" once it is back).
      if (e.type === "run.failed" && (raw as { code?: unknown } | null)?.code === "node_offline") {
        const list = devsRef.current.connected;
        const gone = list.find((d) => deviceStore.online(d.id) === false) ?? list.find((d) => d.online === false) ?? (list.length === 1 ? list[0] : undefined);
        if (gone) update(asstId, (m) => ({ ...m, offlineDevice: { id: gone.id, name: gone.name } }));
      }
    };
    return { st, apply };
  }

  /** Settles a turn's bubble once its stream is over. `dropEmpty`: a followed turn that showed nothing just goes away. */
  /**
   * A turn ended: re-read its helpers now, and once more a moment later. S11: a helper that finished right while the
   * follow-up ran had been read as still working at the turn's end, so the tray kept "Working" until the slow safety read.
   */
  function refreshHelpersAfterTurn() {
    for (const t of helperRereads.current) clearTimeout(t);
    helperRereads.current = HELPER_REREADS_MS.map((ms) => setTimeout(() => swarm.refresh(), ms));
  }

  function finishTurn(asstId: string, ac: AbortController, opts: { dropEmpty?: boolean } = {}) {
    streamBatcher.flush();
    if (opts.dropEmpty) setMessages((ms) => ms.filter((m) => m.id !== asstId || m.status !== "streaming" || !!m.content || m.tools.length > 0 || !!m.approvals?.length));
    update(asstId, (m) => {
      if (m.status !== "streaming") return m;
      if (ac.signal.aborted) return stopTurn(m, undefined, sendNowAborts.current.has(ac));
      // The stream ended without a terminal event (the connection or the run was lost): never "done". Partial text stays
      // above the error box; Retry sits on it.
      return { ...m, status: "error", error: runError({ code: "connection_lost" }), tools: settle(m.tools, "failed"), endedAt: m.endedAt ?? Date.now() };
    });
  }

  /**
   * Follows the session's journal from `after` into the sink until the run ends or `ac` aborts. False: no /stream here.
   * `only`: drops events that are not part of the followed run (a full replay also holds earlier runs).
   */
  async function followInto(sid: string, sink: ReturnType<typeof runSink>, ac: AbortController, after: number, only?: (e: SeqChatEvent) => boolean, watchRun?: string | null, gate?: (apply: (e: SeqChatEvent) => void) => { push: (e: SeqChatEvent) => void; release: () => void }): Promise<boolean> {
    if (sink.st.ended || ac.signal.aborted) return true;
    const att = new AbortController();
    const off = () => att.abort();
    ac.signal.addEventListener("abort", off);
    const apply = (e: SeqChatEvent) => { sink.apply(e); if (sink.st.ended) att.abort(); };
    const g = gate?.(apply);
    try {
      await client.attach(sid, (e) => {
        // A followed run's filter keys on the chat run id; helpers' events name their swarm run, so they go straight in.
        if (isSwarmEventType(e.type)) { swarm.apply(sid, e.type, e.raw); return; }
        // Helper asks name the chat run they were raised in, which may not be the followed one: the store takes them all.
        if (isSwarmApprovalEvent(e.type)) swarm.apply(sid, e.type, e.raw);
        if (only && !only(e)) return; if (g) g.push(e); else apply(e);
      }, { after, signal: att.signal, ...(watchRun ? { watchRun } : {}) });
      return true;
    } catch { return false; } finally { g?.release(); ac.signal.removeEventListener("abort", off); }
  }

  /** The chat a follow() is starting in (set synchronously, before any await): one follow per chat at a time. */
  const followingRef = useRef<string | null>(null);
  /**
   * Opens a run that is already going in `sid` (another device started it, or this tab reloaded). `/state` seeds the run
   * in one update: its user message, then a fresh live turn with the open approvals (same model as send()). The journal
   * is then followed from the run's own run.started (`followCursor`), which re-confirms the seeded bubble and drops the
   * stored copy of the in-progress turn, so every tool call shows once with its live status. Stop = stopRun(runId).
   * `refresh`: reload the history together with `/state` (a run that started after the chat was opened).
   * Nothing running but a restart cut the last turn off without a boundary row (killed): its notice and Continue.
   * False: no run was followed.
   */
  async function follow(sid: string, opts: { refresh?: boolean } = {}): Promise<boolean> {
    if (abortRef.current || activeRef.current !== sid || followingRef.current === sid) return false;
    followingRef.current = sid;
    try {
      // `/state` failing once (Vixi restarting, a blip) is not "nothing runs": while the chat's row still says a run is
      // going, it is asked again with backoff. An instance without the route answers null at once (no live attach).
      // The chat's cards that ended (the instance's journal): the stored transcript and `/state` carry neither.
      const ended = client.sessionApprovals(sid);
      const [hist, state, cards] = await Promise.all([
        opts.refresh ? Promise.all([client.messagesPage(sid, { limit: PAGE_ROWS }), ended]).then(([p, cards]) => {
          if (activeRef.current !== sid) return null;
          // The newest page over the older ones on screen (the turn's rows replace the tail; older pages stay).
          const merged = rowsRef.current.length > p.rows.length ? overLatest(rowsRef.current, p.rows, p.more) : null;
          rowsRef.current = merged ?? p.rows;
          readRef.current = { runs: readRef.current.runs, cards };
          if (!merged || merged.length === p.rows.length) { moreOlderRef.current = p.more; setMoreOlder(p.more); }
          return drawRows(sid, moreOlderRef.current);
        }).catch(() => null) : Promise.resolve(null),
        sessionStateWithRetry(client, sid, { keepTrying: () => activeRef.current === sid && !abortRef.current && isRunActive(sessionsRef.current?.find((x) => x.id === sid)?.run_state) }),
        ended,
      ]);
      if (activeRef.current !== sid || abortRef.current) return false;
      if (!state?.activeRunId) {
        if (hist) { setMessages(hist); setLoadSeq((n) => n + 1); }
        if (state?.interrupted) setMessages((ms) => markInterrupted(ms, state.interruptedReason));
        return false;
      }
      const runId = state.activeRunId, replayedTo = state.lastSeq;
      const ac = new AbortController();
      abortRef.current = ac;
      runRef.current = { ac, runId, stopRequested: false };
      setStreaming(true);
      const asstId = uid("a");
      const live: UiMessage = { id: asstId, role: "assistant", content: "", tools: [], status: "streaming", startedAt: Date.now() };
      setMessages((ms) => seedFollowedRun(hist ?? ms, live, state));
      if (hist) setLoadSeq((n) => n + 1);
      const sink = runSink(sid, asstId, ac);
      for (const raw of state.pendingApprovals ?? []) sink.apply(toChatEvent({ event: "approval.request", data: JSON.stringify(raw) }));
      // With the run's cards that already ended (answered on any screen before this one followed it), none placed yet:
      // the journal replay below puts each card where it was raised (under the Run card that asked).
      const seeded = seededAsks(runId, state.pendingApprovals ?? [], cards);
      update(asstId, (m) => unplaceApprovals(seedEndedApprovals(m, runId, cards)));
      const only = (e: SeqChatEvent) => {
        if (!isFollowedEvent(e, runId, replayedTo, seeded)) return false;
        if (e.type === "run.started") setMessages((ms) => alignRunStart(ms, asstId, e.raw));
        return true;
      };
      try {
        // The journal replay lands in one update and shows at once (`replayed`); only what comes after is typed in.
        const markReplayed = () => setMessages((ms) => ms.map((m) => (m.id === asstId ? { ...m, replayed: m.content.length } : m)));
        await followInto(sid, sink, ac, followCursor(state, runId), only, runId, (apply) => {
          const g = replayGate<SeqChatEvent>(replayedTo, apply, markReplayed);
          const timer = setTimeout(g.release, REPLAY_HOLD_MS); // a replay that never reaches its last row must not stall the view
          return { push: g.push, release: () => { clearTimeout(timer); g.release(); } };
        });
        finishTurn(asstId, ac, { dropEmpty: true });
      } finally {
        if (abortRef.current === ac) { abortRef.current = null; setStreaming(false); }
        void loadSessions();
      }
      return true;
    } finally {
      if (followingRef.current === sid) followingRef.current = null;
    }
  }
  const followRef = useRef(follow);
  followRef.current = follow;
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  /** Texts typed while the turn runs in a chat that has no id yet (see steer()). */
  const earlySteers = useRef<string[]>([]);
  useEffect(() => {
    if (!active || !earlySteers.current.length) return;
    for (const text of earlySteers.current.splice(0)) {
      setSteers((l) => [...l, steerItem(active, text, "queued")]);
    }
  }, [active]);
  /** A message typed while the turn runs: queued as the next message (edit, remove or Send now until then); `now`
   *  (⌘/Ctrl+Enter) steers it into the turn at once. */
  function steer(text: string, now = false) {
    const sid = activeRef.current;
    // A brand-new chat has no id for its first moments (the session is created as the first message goes out): the text is kept and
    // queued the moment the id exists (it used to be dropped here after the composer was already cleared, seen 2026-11-24).
    if (!sid) { earlySteers.current.push(text); return; }
    const item = steerItem(sid, text, now ? "sending" : "queued");
    setSteers((l) => [...l, item]);
    if (now) void deliver(item.id, sid, item.text);
  }
  /** Send now = upstream steer (`POST /v1/runs/:id/steer`): Vixi reads it after its current step. A run that can't take it
   *  now (no run id yet, waiting on your OK, already over) leaves it queued, first in line. */
  async function deliver(id: string, sid: string, text: string) {
    const runId = runRef.current?.runId;
    let ok = false;
    if (runId && abortRef.current && activeRef.current === sid) {
      try { ok = await client.steerRun(runId, text); } catch (e) { if (!wakeState(e)) toast(errorMessage(e), "error"); } // Vixi not reachable yet: it stays queued and goes with the turn
    }
    setSteers((l) => l.map((x) => (x.id === id && x.state === "sending" ? (ok ? { ...x, state: "delivered" } : { ...x, state: "queued", now: true }) : x)));
    // Accepted: it leaves the queue (delivered items are not listed) and shows at once as the person's message in the
    // transcript. The stored transcript has it where the turn really read it, so the chat reloads once the turn ends; a steer
    // the turn never read comes back from `pending_steer` and is queued (and sent) again.
    if (ok && runId && activeRef.current === sid) {
      reloadAfterTurn.current.add(sid);
      setMessages((ms) => withSteeredBubble(ms, { runId, text }, []));
    }
  }

  /**
   * `extra.idemKey`: Retry of a message whose first send has an unknown outcome reuses its idempotency key, so the
   * instance answers "already received" (409) instead of running the same work twice.
   */
  async function send(text: string, attachments: OutgoingAttachment[] = [], opts: SendOptions = {}, extra: { idemKey?: string; title?: string } = {}) {
    const msg = text.trim();
    if (!msg && !attachments.length) return;
    // Vixi is working in this chat: the text waits in the queue for the turn to end (Send now steers it in). Files wait for the turn.
    if (abortRef.current) { if (msg && !attachments.length) steer(msg, opts.now); return; }
    if (active) stoppedBy.current.delete(active);   // a new turn: its queue sends again by itself
    // Sending from the composer while the welcome shows counts as Skip, with the interests picked so far.
    if (welcomeRef.current) void finishOnboarding(picks.current, pickedRole.current);
    let sid = active;
    const ac = new AbortController();
    abortRef.current = ac;
    setStreaming(true);
    setMsgState((st) => (st === "loading" ? "idle" : st));   // history still loading: the live turn shows now (QA-031)
    const now = Date.now();
    const idemKey = extra.idemKey ?? newIdemKey();
    // "Continue in a new chat" (UX-2): the first message carries the full chat's summary; the bubble shows your words and
    // the divider above it the summary.
    const cont = continuedFrom(msg);
    const user: UiMessage = {
      id: uid("u"), role: "user", content: cont ? cont.text : msg, tools: [], status: "done", idemKey, ...(client.deviceId ? { fromDevice: client.deviceId } : {}),
      ...(cont ? { contextBefore: { summary: cont.summary || null, continued: true } } : {}),
      ...(attachments.length ? { attachments: attachments.map((a) => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, local: a.local })) } : {}),
    };
    const asst: UiMessage = { id: uid("a"), role: "assistant", content: "", tools: [], status: "streaming", startedAt: now };
    setMessages((ms) => [...ms, user, asst]);
    scrollToBottom();
    let busyElsewhere: string | null = null;
    /** The instance took the message (the response started): from then on a broken stream is not a failed run. */
    let accepted = false;
    try {
      if (!sid) {
        // A continued chat is named after the one it continues ("Trip (continued)", else "… 2", "… 3": the instance refuses
        // a taken title), never titled from its first message (that one carries the earlier chat's summary).
        const titled = async (name: string) => {
          for (const n of [name, `${name} 2`, `${name} 3`, `${name} ${Date.now() % 10_000}`]) {
            try { return await client.createSession(n.slice(0, MAX_TITLE)); } catch (e) { if (renameFailure(e) !== "taken") break; }
          }
          return client.createSession();
        };
        const s = extra.title ? await titled(extra.title) : await client.createSession();
        sid = s.id;
        skipLoad.current = sid;
        // Whatever was typed or attached while the session was being created stays in the composer: it moves with the chat.
        rebindDraft(sessionKey(me.id, null), sessionKey(me.id, sid));
        eduChat.adopt(sid);
        // Where this chat runs (first write wins on the instance): this paired computer in a desktop shell, else the cloud.
        // A desktop shell whose last lookup failed (the shell did not answer, or the computers never loaded from the
        // instance) looks once more, briefly, before it settles for the cloud: one early failure must not make every
        // new chat of the session a cloud chat.
        if (!originSettled(localReader, deviceStore.getState().source)) {
          await Promise.race([Promise.all([localReader.get(), deviceStore.refresh().catch(() => undefined)]), new Promise((r) => setTimeout(r, 1500))]);
        }
        const origin: Origin = originFrom(deviceStore.getState().computers, localReader.known());
        client.setSessionOrigin(sid, origin).catch(() => undefined); // older instance: no meta route, the chat is a cloud one
        const picked = devsRef.current.connected.map((d) => ({ id: d.id, name: d.name, os: d.os, online: d.online !== false, state: "connected" as const, isDefault: !!d.isDefault, lastUsedAt: null }));
        setSessions((list) => [{ ...s, title: s.title ?? ((cont ? cont.text : msg).slice(0, 48) || null), last_active: s.last_active ?? now / 1000, origin, run_state: "running", ...(picked.length ? { devices: picked } : {}) }, ...(list ?? [])]);
        const intoWs = pendingWsRef.current;
        router.replace(`/app?s=${encodeURIComponent(sid)}`);
        // Started inside a workspace: control has the assignment before the first turn, so that turn already gets its brief.
        if (intoWs) {
          try {
            const w = await wsStore.moveSession(sid, intoWs);
            const id = sid;
            setSessions((list) => list?.map((x) => (x.id === id ? { ...x, workspace: w } : x)) ?? list);
          } catch (e) { toast(errorMessage(e), "error"); }
        }
        // Started from a project ("New chat in <project>"): the chat is recorded under it (worktree per chat when possible).
        const intoProject = takePendingProject();
        if (intoProject) void bindChatToProject(client.factory, sid, intoProject).catch(() => undefined);
        if (opts.approvalMode !== undefined) {
          try { await client.setSessionApprovalMode(sid, opts.approvalMode); } catch (e) { toast(errorMessage(e), "error"); }
        }
        // The model picked before the chat existed: locked on the session before the first message runs.
        if (opts.modelTier !== undefined && opts.modelTier !== null) {
          try { await client.setSessionModel(sid, opts.modelTier); } catch (e) { toast(errorMessage(e), "error"); }
        }
        // Devices picked before the chat existed (devices-live §E1): connected before the first message runs.
        await devsRef.current.applyPending(sid);
      }
      runRef.current = { ac, runId: null, stopRequested: false };
      // While Vixi uses a browser, read the stored transcript every few seconds: screenshots then show up during the
      // run (when the instance has saved them), not only when it ends.
      const liveSid = sid;
      const sink = runSink(liveSid, asst.id, ac);
      // The newest 200 rows only, and no ticks while the tab is hidden (shared rules: @hermes/client transcript-poll).
      let polling = false;
      let pollLimit: number | undefined = TRANSCRIPT_POLL_LIMIT;
      const poll = setInterval(() => {
        if (!transcriptPollDue({ browsing: sink.st.browsing, inFlight: polling, aborted: ac.signal.aborted, appState: documentAppState(typeof document === "undefined" ? undefined : document) })) return;
        polling = true;
        client.messagesPage(liveSid, pollLimit === undefined ? {} : { limit: pollLimit })
          .then((page) => { pollLimit = nextPollLimit(pollLimit, page); update(asst.id, (m) => (m.status === "streaming" ? mergeTranscript(m, page.rows, msg) : m)); })
          .catch(() => {}).finally(() => { polling = false; });
      }, TRANSCRIPT_POLL_MS);
      ac.signal.addEventListener("abort", () => clearInterval(poll));
      // A turn never sits on "Thinking…" for good (owner's Mac run 2026-11-24: the instance had finished and stored both answers while
      // this stream went on showing the work, no terminal event ever reached it). Twice in a row the instance says nothing runs in
      // this chat while no end event came: let go of the stream and show what is stored.
      let idleReads = 0;
      const stuck = setInterval(() => {
        if (sink.st.ended || ac.signal.aborted || Date.now() - now < STUCK_MIN_MS) return;
        void client.sessionState(liveSid).then((st) => {
          if (sink.st.ended || ac.signal.aborted || activeRef.current !== liveSid) return;
          idleReads = st.activeRunId === null && st.runState === "idle" ? idleReads + 1 : 0;
          if (idleReads >= 2) { sendNowAborts.current.add(ac); ac.abort(); void loadMessages(liveSid, { quiet: true }); }
        }).catch(() => { idleReads = 0; });
      }, STUCK_CHECK_MS);
      ac.signal.addEventListener("abort", () => clearInterval(stuck));
      const turnHost = getHost();
      turnHost.turnActivity?.({ id: sid, phase: "start", title: msg.slice(0, 60), step: "Thinking" });
      let lostStream = false;
      try {
        try {
          if (sid && endingRuns.current.size) await waitRunsEnded(() => client.sessionState(sid!).then((s) => s.activeRunId ?? null), endingRuns.current);
          endingRuns.current.clear();
          await client.chat(sid, msg, sink.apply, ac.signal, attachments.length ? attachments.map((a) => a.id) : undefined, { ...eduChat.metadata(), thinking: thinkingLevel() },
            { idempotencyKey: idemKey, onAccepted: () => { accepted = true; } });
        } catch (err) {
          // A refused send (HTTP error, never reached the instance) is handled below. A stream that broke or went quiet
          // AFTER the instance took the message is not a failed run: the run goes on there, so it is followed instead.
          if (!accepted || ac.signal.aborted) throw err;
        }
        // Without a terminal event the stream is not over, however it ended (closed cleanly, threw, went silent): the run
        // may still be going (follow it from where we were) or may be gone (the follow ends with run_lost). Never a
        // silent "done", and never a failure for a run that is healthy.
        if (!sink.st.ended && !ac.signal.aborted) {
          let runId = runRef.current?.runId ?? null;
          let after = sink.st.lastSeq;
          if (!runId && after <= 0) {
            // Nothing arrived before the stream died: ask the instance which run this chat is on.
            // (for a bounded time: with no word from the instance at all, this turn ends as "connection lost" with Retry)
            const until = Date.now() + 20_000;
            const st = await sessionStateWithRetry(client, liveSid, { keepTrying: () => !ac.signal.aborted && activeRef.current === liveSid && Date.now() < until, maxMs: 4_000 });
            if (st?.activeRunId) { runId = st.activeRunId; after = followCursor(st, runId); }
          }
          if (after > 0 || runId) {
            if (runRef.current?.ac === ac && runId && !runRef.current.runId) runRef.current.runId = runId;
            lostStream = !(await followInto(liveSid, sink, ac, after, undefined, runId));
          } else lostStream = true;
        }
      } catch (err) { sink.st.status = "failed"; throw err; } finally { clearInterval(poll); turnHost.turnActivity?.({ id: sid, phase: "end", status: ac.signal.aborted ? "stopped" : sink.st.status }); }
      finishTurn(asst.id, ac);
      // The stream ended without an end and could not be followed: what became of the run is not known here. Retry asks
      // the instance first and reuses this message's key.
      if (lostStream && !sink.st.ended && !ac.signal.aborted) update(asst.id, (m) => (m.status === "error" ? { ...m, unconfirmed: true } : m));
    } catch (e) {
      const wake = attachments.length ? null : wakeState(e);
      if (wake) {
        // The instance is waking or this account is in line for capacity: not a failure. The message goes to the outbox
        // (the composer says so) and is sent again by itself until the instance answers (QA-028).
        setMessages((ms) => ms.filter((m) => m.id !== user.id && m.id !== asst.id));
        composer.current?.park(msg, wake, sid);
      } else if (runActiveId(e) && sid) {
        // Another device is running this chat: don't error, follow its run. The text stays in the composer while it runs
        // and goes out by itself when that run ends (QA-034), unless you changed it meanwhile.
        busyElsewhere = sid;
        setMessages((ms) => ms.filter((m) => m.id !== user.id && m.id !== asst.id));
        composer.current?.setText(msg);
      } else if (ac.signal.aborted) update(asst.id, (m) => (m.status === "streaming" ? stopTurn(m, undefined, sendNowAborts.current.has(ac)) : m));
      else if (isDuplicateMessage(e) && sid) {
        // A retry whose first send did arrive: nothing is sent twice. This bubble pair goes; what the instance has is shown
        // (the run if it is still going, else the stored answer).
        const dup = sid;
        setMessages((ms) => ms.filter((m) => m.id !== user.id && m.id !== asst.id));
        if (abortRef.current === ac) { abortRef.current = null; setStreaming(false); }
        void followRef.current(dup, { refresh: true }).then((ok) => { if (!ok && activeRef.current === dup && !abortRef.current) void loadMessages(dup, { quiet: true }); });
      } else {
        // 429 plan_limit: the plan's daily AI allowance is used up; the card keeps the server's reason and offers the plans.
        const limit = planLimitOf(e);
        // No HTTP answer at all (the connection failed while sending): the instance may or may not have the message.
        const unconfirmed = !accepted && !(e instanceof HermesApiError);
        update(asst.id, (m) => ({ ...m, status: "error", error: errorMessage(e), tools: settle(m.tools, "failed"),
          ...(limit ? { errorCode: PLAN_LIMIT, upgradeTo: limit.upgradeTo } : {}), ...(unconfirmed ? { unconfirmed: true } : {}) }));
      }
    } finally {
      // Only the run that still owns the composer resets it (a chat switch may have started another one).
      if (abortRef.current === ac) { abortRef.current = null; setStreaming(false); }
      void loadSessions();
      // Not on a phone: refocusing opens the keyboard over the answer that just finished (and after every Stop).
      if (!window.matchMedia?.("(pointer: coarse)").matches) composer.current?.focus();
    }
    if (busyElsewhere) {
      const name = originName(sessionsRef.current?.find((x) => x.id === busyElsewhere), to) ?? to("cloud");
      toast(to("busyElsewhere", { name }));
      await follow(busyElsewhere);
      // The other run may have stored this very text already (a steer of ours it took): never send it a second time.
      const stored = await client.messages(busyElsewhere).then((h) => h.filter((m) => m.role === "user").slice(-2).some((m) => typeof m.content === "string" && m.content.trim() === msg)).catch(() => false);
      if (stored && activeRef.current === busyElsewhere && composer.current?.getText().trim() === msg) composer.current.setText("");
      else if (activeRef.current === busyElsewhere && composer.current?.getText().trim() === msg) {
        composer.current.setText("");
        setSteers((l) => (l.some((x) => x.sessionId === busyElsewhere && x.state === "queued" && x.text === msg) ? l : [...l, steerItem(busyElsewhere!, msg, "queued")]));   // the chat's queue sends it once it is idle
      }
    }
  }
  // A cloud browser tool is running in the live turn: the pane opens now, not when the first tab appears.
  const browserLive = browserTurnLive(streaming, messages);
  const browserStarting = browserLive && messages.some((m) => m.role === "assistant" && m.status === "streaming" && m.tools.some((c) => c.status === "running" && browserAction(c.name, c.args)?.where === "cloud"));
  // Live pane (devices-live §E3): the chat's computers' screens plus the cloud browser's tabs, in the browser panel.
  const devs = useSessionDevices(active, sessions?.find((x) => x.id === active), localReader.has ? origin : null);
  const devsRef = useRef(devs);
  devsRef.current = devs;
  const live = useLivePane(active);
  const liveOpen = ws.open && ws.activeId === "browser";
  const browser = useBrowserPane(browserLive, active, (text) => void send(text), browserStarting, liveOpen && !live.focus && !live.pager);
  const [screenDevs, setScreenDevs] = useState<ScreenDevice[]>([]);
  const watch = useWatch(liveOpen, screenDevs, live, browser.count);
  // Frames only while this chat's run goes, or while you focused a device tile (QA #66).
  const screens = useScreens(active, { enabled: devs.connected.length > 0 || streaming || liveOpen, watch, runActive: streaming || browserLive, pinned: !!live.focus?.startsWith("d:") || !!live.expanded?.startsWith("d:") });
  // Tiles: devices connected to this chat (default first), then any other device this chat's activity is on.
  // A connected device the screens view has not listed (the view is still loading, or its read is being retried) gets a
  // placeholder tile that only says "Connecting…": nothing is claimed about its screen before the instance has spoken.
  const { tileDevices, placeholders } = useMemo(() => {
    const byId = new Map(screens.view.devices.map((d) => [d.deviceId, d]));
    const out: ScreenDevice[] = [];
    const ph = new Set<string>();
    for (const c of devs.connected) {
      const d = byId.get(c.id);
      if (!d) ph.add(c.id);
      out.push(d ?? { deviceId: c.id, name: c.name, os: c.os, online: c.online !== false, canView: false, sessions: active ? [active] : [], activity: null, lastActivityAt: null });
    }
    for (const d of screens.view.devices) if (!out.some((x) => x.deviceId === d.deviceId) && d.activity && d.activity.sessionId === active) out.push(d);
    return screens.available ? { tileDevices: out, placeholders: ph } : { tileDevices: [] as ScreenDevice[], placeholders: ph };
  }, [screens.view, screens.available, devs.connected, active]);
  const tileKey = tileDevices.map((d) => `${d.deviceId}:${d.online}:${d.canView}`).join(",");
  useEffect(() => { setScreenDevs(tileDevices); }, [tileKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const tl = useT("app.live");
  const hasLive = tileDevices.length > 0;
  // Steering a browser tile from the preview (take over, click, type, scroll) goes through the instance to the same browser tools Vixi uses.
  const liveSteer = useMemo<LiveSteer>(() => ({ takeover: (id, on) => client.screens.takeover(id, on), input: (id, i) => client.screens.input(id, i) }), [client]);
  // "Continue with Google/Apple" in the site-login sheet (QA-160): open the browser view now and say what to do, until Vixi's own
  // hand-over banner (a tab with a handoff) takes over or the user is done. A card-started sign-in also asks Vixi to open the site.
  const tcred = useT("app.modals.credential");
  const tbrowser = useT("app.browser");
  const [signIn, setSignIn] = useState<PendingSignIn | null>(null);
  const beginSignIn = useCallback((p: PendingSignIn) => {
    setSignIn(p);
    showPanelRef.current("browser");
    if (p.ask) void sendRef.current(p.ask);
  }, []);
  useEffect(() => {
    const first = takeSignIn();
    if (first) beginSignIn(first);
    const on = () => { const p = takeSignIn(); if (p) beginSignIn(p); };
    window.addEventListener(SIGNIN_EVENT, on);
    return () => window.removeEventListener(SIGNIN_EVENT, on);
  }, [beginSignIn]);
  const handedOver = browser.dock.tabs.some((x) => x.handoff);
  useEffect(() => { if (signIn && handedOver) setSignIn(null); }, [signIn, handedOver]);
  const signInBanner = signIn && !handedOver ? (
    <div className="mb-2 flex flex-col gap-2 rounded-xl border border-warn/40 bg-warn-soft p-3 @md:flex-row @md:items-center" data-testid="signin-banner" role="status">
      <p className="min-w-0 flex-1 text-fs-14 leading-snug">{tcred("social.started", { site: signIn.site })}</p>
      <button type="button" className="btn btn-primary btn-sm shrink-0 max-@md:w-full" data-testid="signin-done" onClick={() => setSignIn(null)}>{tbrowser("done")}</button>
    </div>
  ) : null;
  const liveBrowser = {
    dock: browser.open || hasLive || signInBanner
      ? <>{signInBanner}{browser.open || hasLive ? <LiveSteerCtx.Provider value={liveSteer}><LivePane devices={tileDevices} store={screens.store} placeholders={placeholders} browser={browser.open || browser.count > 0 ? browser.dock : null} state={live} watched={watch} /></LiveSteerCtx.Provider> : null}</>
      : null,
    tabs: browser.count + tileDevices.length, streaming, title: hasLive ? tl("title") : undefined,
  };
  // "Watch live" (tool cards, header chips, the device menu): the Live pane, focused on that computer.
  const tileDevicesRef = useRef(tileDevices);
  tileDevicesRef.current = tileDevices;
  const screensViewRef = useRef(screens.view);
  screensViewRef.current = screens.view;
  const openLiveDevice = useCallback<OpenLiveDevice>((target) => {
    // By device id, else by the step's call id on a screen, else the one computer this chat is working on; a name
    // decides only when exactly one computer has it (two can share "MacBook Pro").
    const tiles = tileDevicesRef.current;
    const others = screensViewRef.current.devices.filter((d) => !tiles.some((x) => x.deviceId === d.deviceId));
    const resolved = resolveLiveDevice(target, {
      devices: [...tiles, ...others], computers: devsRef.current.computers, sessionId: activeRef.current,
      defaultId: devsRef.current.connected[0]?.id ?? tiles[0]?.deviceId ?? null,
    });
    if (resolved) live.reveal(devKey(resolved)); else live.setFocus(null);
    showPanelRef.current("browser");
  }, [live.setFocus, live.reveal]); // eslint-disable-line react-hooks/exhaustive-deps
  // A computer step starting in this chat brings the Live pane forward on that computer (once per step, when following).
  const runningComputer = runningComputerCall(messages);
  const seenComputer = useRef<string | null>(null);
  useEffect(() => {
    if (!runningComputer || seenComputer.current === runningComputer.id) return;
    seenComputer.current = runningComputer.id;
    if (ws.follow) openLiveDevice({ callId: runningComputer.id, name: runningComputer.node });
  }, [runningComputer?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Vixi working in one of the user's own browsers (Chrome extension tab, Vixi's Chrome window, Safari): that browser's tile is the
  // one in front, not the Mac's whole screen. Once per step, when following.
  const runningBrowser = runningBrowserCall(messages);
  const browserScreen = activeBrowserScreen(tileDevices, active);
  const seenBrowser = useRef<string | null>(null);
  useEffect(() => {
    if (!runningBrowser || !browserScreen || seenBrowser.current === `${runningBrowser.id}:${browserScreen.deviceId}`) return;
    seenBrowser.current = `${runningBrowser.id}:${browserScreen.deviceId}`;
    if (ws.follow) { live.reveal(devKey(browserScreen.deviceId)); showPanelRef.current("browser"); }
  }, [runningBrowser?.id, browserScreen?.deviceId]); // eslint-disable-line react-hooks/exhaustive-deps
  const defaultDevice = useMemo(() => (devs.connected[0] || devs.computers?.length
    ? { name: devs.connected[0]?.name ?? "", os: devs.connected[0]?.os ?? "", all: (devs.computers ?? []).map((c) => ({ name: c.name, os: c.os })) }
    : null), [devs.connected, devs.computers]);
  // A tab handed to you comes forward even when the workspace is closed (it needs you); on phones that raises the sheet.
  const { show: showPanel } = ws;
  const showPanelRef = useRef(showPanel);
  showPanelRef.current = showPanel;
  useEffect(() => { if (browser.attention) showPanel("browser"); }, [browser.attention, showPanel]);
  const sendRef = useRef(send);
  sendRef.current = send;
  const deliverRef = useRef(deliver);
  deliverRef.current = deliver;
  const onSend = useCallback((t: string, a: OutgoingAttachment[], o: SendOptions) => void sendRef.current(t, a, o), []);
  // A live card click: the next user turn on this chat (refused while a run owns the composer).
  const swarmError = useCallback((e: unknown) => toast(errorMessage(e), "error"), [toast]);
  const liveSend = useCallback((t: string) => { if (abortRef.current) return false; void sendRef.current(t); return true; }, []);
  /** A bubble's stored message id (a bubble sent in this tab is matched to the stored history), or null. */
  const storedId = useCallback(async (sid: string, msgId: string): Promise<number | null> => {
    const known = storedUserId(messagesRef.current, [], msgId);
    if (known !== null) return known;
    try { return storedUserId(messagesRef.current, fromHistory(await client.messages(sid)), msgId); } catch { return null; }
  }, [client]);
  const editError = useCallback((e: unknown) => {
    const k = e instanceof HermesApiError ? editRefusal(e.code) : null;
    toast(k ? te(k) : errorMessage(e), "error");
  }, [toast, te]);
  /** Edit and resend (upstream rewind): the chat is cut back to just before your message, then the new text is sent. */
  const editMessage = useCallback(async (msgId: string, text: string) => {
    const sid = activeRef.current;
    if (!sid) return;
    if (abortRef.current) { toast(te("busy"), "error"); return; }
    const id = await storedId(sid, msgId);
    if (id === null) { toast(te("cantEdit"), "error"); return; }
    try { await client.rewindSession(sid, id); } catch (e) { editError(e); return; }
    if (activeRef.current !== sid) return;
    setMessages((ms) => messagesBefore(ms, msgId));
    void sendRef.current(text);
  }, [client, toast, te, storedId, editError]);
  /**
   * Retry (QA-029): like Edit with the same words. The chat is rewound to just before the message that asked, then it is
   * sent again, so the transcript keeps one user message and one answer. A message the instance never stored (the send
   * failed before it was saved) has nothing to rewind: it is simply sent again.
   */
  const retry = useCallback(async (msgId: string) => {
    const ms = messagesRef.current;
    const p = promptBefore(ms, msgId);
    if (!p) return;
    const sid = activeRef.current;
    const at = ms.findIndex((m) => m.id === msgId);
    const failed = at < 0 ? undefined : ms[at];
    const user = ms.slice(0, at < 0 ? ms.length : at).reverse().find((m) => m.role === "user");
    if (sid && !abortRef.current) {
      // Ask the instance first: a run still going in this chat is followed, never started a second time.
      const st = await client.sessionState(sid).catch(() => null);
      if (activeRef.current !== sid || abortRef.current) return;
      if (st?.activeRunId) {
        if (!(await followRef.current(sid, { refresh: true })) && activeRef.current === sid && !abortRef.current) void loadMessages(sid, { quiet: true });
        return;
      }
      // The first send has an unknown outcome (the connection broke before or during it). If the instance has the
      // message and its answer by now, show that. Else send again with the SAME key: a message that did arrive is
      // answered "already received" instead of running twice.
      if (failed?.unconfirmed && user) {
        const fresh = await loadMessages(sid, { quiet: true });
        if (activeRef.current !== sid || abortRef.current) return;
        if (fresh && turnAnswered(fresh, p)) return;
        const kept = fresh ? [...fresh].reverse().find((m) => m.role === "user") : undefined;
        if (fresh && kept && kept.content.trim() === p.trim() && /^\d+$/.test(kept.id)) {
          // The instance has the message but no answer and no run: that attempt is over. Retry as usual: cut the chat
          // back to just before it and send it as a new message.
          try { await client.rewindSession(sid, Number(kept.id)); } catch (e) { editError(e); return; }
          if (activeRef.current !== sid) return;
          setMessages(messagesBefore(fresh, kept.id));
          void sendRef.current(p);
          return;
        }
        // The instance has no trace of it: send it again under the same key.
        setMessages((cur) => (cur.some((m) => m.id === user.id) ? messagesBefore(cur, user.id) : cur));
        void sendRef.current(p, [], {}, { idemKey: user.idemKey });
        return;
      }
    }
    if (sid && user && !abortRef.current) {
      const stored = await storedId(sid, user.id);
      if (stored !== null) { await editMessage(user.id, p); return; }
    }
    void sendRef.current(p);
  }, [client, storedId, editMessage, editError, loadMessages]);
  /**
   * Fork chat from here (under an answer): a new chat holding the conversation up to and including that answer, the composer
   * empty and focused. The fork joins the chat's workspace and project (control copies them with the fork's first report;
   * `inheritSession` is the same call, so the row is already grouped when it appears), keeps its mode and model pick, and for a
   * project chat in its own git worktree gets a worktree of its own, as a new chat in that project does. Only the transcript is
   * carried: a coding agent's or a helper's runs stay with the original chat. The original is untouched.
   */
  const forkFrom = useCallback(async (msgId: string) => {
    const sid = activeRef.current;
    if (!sid) return;
    const ms = messagesRef.current;
    const at = ms.findIndex((m) => m.id === msgId);
    const ask = at < 0 ? undefined : [...ms.slice(0, at)].reverse().find((m) => m.role === "user" && !m.teamNote);
    const id = ask ? await storedId(sid, ask.id) : null;
    if (id === null) { toast(te("cantEdit"), "error"); return; }
    try {
      const { session } = await client.branchSession(sid, id, { through: true });
      const from = sessionsRef.current?.find((x) => x.id === sid);
      const inh = await client.inheritSession(session.id, sid).catch(() => null);
      // Same mode and model pick as the original (both live on the instance, per chat); a failure keeps the defaults.
      void Promise.all([
        client.approvalState(sid).then((a) => (a.sessionMode ? client.setSessionApprovalMode(session.id, a.sessionMode) : null)),
        client.sessionModel(sid).then((m) => (m.choice ? client.setSessionModel(session.id, m.choice) : null)),
      ]).catch(() => undefined);
      // A project chat in a worktree: the fork gets its own (never one worktree for two chats), before you can type into it.
      if (inh?.project?.parentMode === "worktree") await bindChatToProject(client.factory, session.id, { projectId: inh.project.projectId, repoId: inh.project.repoId }).catch(() => undefined);
      else if (inh?.project) window.dispatchEvent(new Event(FACTORY_REFRESH));
      listEpoch.current++;
      setSessions((list) => [{ ...session, origin: session.origin ?? from?.origin, workspace: inh?.workspace ?? from?.workspace ?? null, run_state: "idle" }, ...(list ?? []).filter((x) => x.id !== session.id)]);
      setDraftText(sessionKey(me.id, session.id), "");
      router.push(`/app?s=${encodeURIComponent(session.id)}`);
      if (!window.matchMedia?.("(pointer: coarse)").matches) scheduleChatTimer(() => composer.current?.focus(), 120);
      toast(te("forked"), "success");
    } catch (e) { editError(e); }
  }, [client, toast, te, storedId, editError, me.id, router]);
  /**
   * "Continue in a new chat" (UX-2): the chat is full even after summarizing. A new chat starts with this one's summary
   * (or, before any summary, its last messages) and the request that did not fit; this chat stays as it is. One tap: the
   * new chat opens and the request goes out (send() creates the chat, as for a first message).
   */
  const continuing = useRef<{ text: string; title: string } | null>(null);
  const continueNew = useCallback((msgId: string) => {
    const sid = activeRef.current;
    if (!sid || abortRef.current) return;
    const ms = messagesRef.current;
    const ask = promptBefore(ms, msgId);
    if (!ask) return;
    const at = ms.findIndex((m) => m.id === msgId);
    const before = ms.slice(0, at < 0 ? ms.length : at);
    const summary = [...before].reverse().find((m) => m.contextBefore?.summary)?.contextBefore?.summary ?? null;
    const asked = [...before].reverse().find((m) => m.role === "user");
    const recent = before.filter((m) => m.role === "user" && !m.teamNote && m !== asked && m.content).map((m) => m.content);
    const title = sessionsRef.current?.find((x) => x.id === sid)?.title ?? null;
    continuing.current = { text: continueMessage({ title, summary, recent, ask }), title: tcx("continuedTitle", { title: (title ?? ask).slice(0, 60).trim() }) };
    router.push("/app");
  }, [router, tcx]);
  // The new chat's page is open (no chat yet): its first message goes out now.
  useEffect(() => {
    const c = continuing.current;
    if (!c || active) return;
    continuing.current = null;
    void sendRef.current(c.text, [], {}, { title: c.title });
  }, [active]);
  const onEditMessage = useCallback((msgId: string, text: string) => void editMessage(msgId, text), [editMessage]);
  const onForkMessage = useCallback((msgId: string) => void forkFrom(msgId), [forkFrom]);

  // The open chat is idle again: its turn took a steer (show the stored transcript, your steer as its own message), and
  // messages queued while it ran go out, oldest first, one per turn.
  useEffect(() => {
    if (streaming || !active) return;
    if (reloadAfterTurn.current.delete(active)) void loadMessages(active, { quiet: true });
    // A "Send now" whose turn ended without a terminal event (the stream was lost): it still goes first.
    if (steers.some((x) => x.sessionId === active && x.state === "interrupting")) {
      // (one the turn had taken as a steer still goes: Send now cut the turn before it answered)
      const waiting = stoppedBy.current.get(active);
      if (waiting) { stoppedBy.current.delete(active); setSteers((l) => holdSteers(l, active, waiting)); return; }
      // One the turn had already read (`taken`) may have been answered before Send now ended it: then it is not sent again.
      const sid = active;
      const taken = steers.filter((x) => x.sessionId === sid && x.state === "interrupting" && x.taken).map((x) => x.text);
      const requeue = (answered: string[]) => setSteers((l) => l.flatMap((x) => (x.sessionId === sid && x.state === "interrupting" ? (answered.includes(x.text) ? [] : [{ ...x, state: "queued" as const }]) : [x])));
      if (!taken.length) { requeue([]); return; }
      void client.messages(sid).then((h) => requeue(taken.filter((t) => steerAnswered(h, t)))).catch(() => requeue([]));
      return;
    }
    const q = nextQueued(steers, active, editingSteer);
    if (!q) return;
    if (restoredSteers.current.has(q.id)) {
      if (checkingRun.current === active) return;
      const sid = active;
      checkingRun.current = sid;
      void client.sessionState(sid).then((st) => st.activeRunId ?? null, () => null).then((runId) => {
        checkingRun.current = null;
        if (runId) { void followRef.current(sid); return; }   // still running: the queue goes when it ends
        for (const x of steersRef.current) if (x.sessionId === sid) restoredSteers.current.delete(x.id);
        setSteers((l) => [...l]);
      });
      return;
    }
    setSteers((l) => removeSteer(l, q.id));
    // A steer the turn had read before Send now (`taken`) may have been answered already (the instance runs a leftover
    // steer as the turn's own follow-up): then sending it again shows the message and its answer twice.
    if (q.taken) { const sid = active; void client.messages(sid).then((h) => steerAnswered(h, q.text) ? undefined : sendRef.current(q.text)).catch(() => sendRef.current(q.text)); return; }
    void sendRef.current(q.text);
  }, [streaming, active, steers, loadMessages, editingSteer]);
  const steerSave = useCallback((id: string, text: string) => { setSteers((l) => editSteer(l, id, text)); setEditingSteer(null); }, []);
  const steerCancelEdit = useCallback(() => setEditingSteer(null), []);
  const steerRemove = useCallback((id: string) => { setSteers((l) => removeSteer(l, id)); setEditingSteer((e) => (e === id ? null : e)); }, []);
  /** "Send now": the message goes to the running turn at once, the same graceful path as any steer. The instance cancels only the
   *  model call that is waiting (upstream redirect) or hands the running command to the background list; the run is never ended,
   *  no process is stopped and nothing reads as an error. One the turn already holds (`delivered`) needs nothing more. */
  const steerNow = useCallback((id: string) => {
    const x = steersRef.current.find((s) => s.id === id);
    if (!x || !canSendNow(x)) return;
    // Held after a Stop: you asked for it, so it goes next (the chat is idle or the next turn takes it first).
    if (x.state === "held") { stoppedBy.current.get(x.sessionId)?.delete(x.text); setSteers((l) => releaseHeld(l, id)); return; }
    // The turn is already over (it ended while you pressed): just send it first.
    if (!abortRef.current || activeRef.current !== x.sessionId) {
      setSteers((l) => l.map((s) => (s.id === id ? { ...s, state: "queued", now: true } : s)));
      return;
    }
    if (x.state === "queued") {
      setEditingSteer((e) => (e === id ? null : e));
      setSteers((l) => setSteerState(l, id, "sending"));
      void deliverRef.current(id, x.sessionId, x.text);
    }
  }, []);

  /** Continue on a turn a restart cut off: the instance resumes it (nothing is re-sent), then we follow that run. */
  const resume = useCallback(async (msgId: string) => {
    const sid = activeRef.current;
    if (!sid || abortRef.current) return;
    update(msgId, (m) => ({ ...m, status: "done", resumed: true }));
    try {
      await retryWhileWaking(() => client.resumeSession(sid), { stop: () => activeRef.current !== sid });
    } catch (e) {
      if (!runActiveId(e)) {
        update(msgId, (m) => ({ ...m, status: "error", resumed: undefined }));
        // The chat moved on (another device continued it, or a newer message): show what is stored, no raw error text.
        if (e instanceof HermesApiError && e.code === "nothing_to_resume") void loadMessages(sid, { quiet: true });
        else toast(tc("somethingWrong"), "error");
        return;
      }
    }
    // The resumed run can be over before /state is read (nothing left to follow): the stored transcript holds its answer.
    if (!(await followRef.current(sid)) && activeRef.current === sid && !abortRef.current) void loadMessages(sid, { quiet: true });
  }, [client, toast, tc, loadMessages]);

  /** Ask the instance to stop the run (retrying while it is not active yet), then close the stream. */
  function stopRemote(runId: string, ac: AbortController) {
    endingRuns.current.add(runId);
    ac.abort();
    void stopWithRetry((id) => client.stopRun(id), runId, () => !!abortRef.current && abortRef.current !== ac);
  }

  /**
   * Leaving a chat: stop following its run and free the composer right away. The run itself keeps going on the instance
   * (runs belong to the account; any device can come back to it or Stop it).
   */
  function leave() {
    abortRef.current?.abort();
    abortRef.current = null;
    runRef.current = null;
    setStreaming(false);
  }

  /** Stop = POST /runs/:id/stop (never just dropping the socket: the run would keep going). */
  function stop() {
    const r = runRef.current;
    const ac = abortRef.current;
    if (!ac) return;
    // Nothing you queued goes out by itself after a Stop: it waits as "Not sent" (Send now / Discard).
    const stopped = activeRef.current;
    if (stopped) {
      const waiting = stoppedBy.current.get(stopped) ?? new Set<string>();
      for (const x of steersRef.current) if (x.sessionId === stopped && x.state !== "held") waiting.add(x.text);
      stoppedBy.current.set(stopped, waiting);
      setSteers((l) => holdSteers(l, stopped, waiting));
    }
    if (r && r.ac === ac && r.runId) { stopRemote(r.runId, ac); return; }
    // No run id yet: stop as soon as the run announces itself; if it hasn't after 4 s, ask the session which run is active.
    if (r && r.ac === ac) r.stopRequested = true;
    const sid = activeRef.current;
    const fallbackTimer = scheduleChatTimer(() => {
      if (ac.signal.aborted) return;
      const fallback = r?.runId ? Promise.resolve(r.runId) : sid ? client.sessionState(sid).then((s) => s.activeRunId, () => null) : Promise.resolve(null);
      void fallback.then((id) => { if (ac.signal.aborted) return; if (id) stopRemote(id, ac); else ac.abort(); });
    }, 4000);
    ac.signal.addEventListener("abort", () => {
      clearTimeout(fallbackTimer);
      chatTimersRef.current.delete(fallbackTimer);
    }, { once: true });
  }
  const stopRef = useRef(stop);
  stopRef.current = stop;
  const onStop = useCallback(() => stopRef.current(), []);

  /** Resolves false when the name was refused (taken, too long, offline): the list is read again and a toast says why. */
  async function rename(id: string, title: string): Promise<boolean> {
    listEpoch.current++;
    setSessions((list) => list?.map((s) => (s.id === id ? { ...s, title } : s)) ?? null);
    try { await client.renameSession(id, title.slice(0, MAX_TITLE)); return true; } catch (e) { toast(t(({ taken: "renameTaken", tooLong: "renameTooLong", failed: "renameFailed" } as const)[renameFailure(e)]), "error"); void loadSessions(); return false; }
  }

  async function pin(s: Session, pinned: boolean) {
    listEpoch.current++;
    setSessions((list) => list?.map((x) => (x.id === s.id ? { ...x, pinned } : x)) ?? null);
    try { await client.pinSession(s.id, pinned); } catch (e) { toast(errorMessage(e), "error"); void loadSessions(); }
  }
  /** Archive takes the chat out of the list (and home, if it was open); restore reloads the list so it comes back in place. */
  async function archive(s: Session, archived: boolean): Promise<boolean> {
    listEpoch.current++;
    const wasActive = activeRef.current === s.id;
    if (archived) {
      if (wasActive) router.replace("/app");
      setSessions((list) => list?.filter((x) => x.id !== s.id) ?? null);
    }
    let ok = true;
    try { await client.archiveSession(s.id, archived); } catch (e) { ok = false; toast(errorMessage(e), "error"); }
    if (!archived) listEpoch.current++;
    void loadSessions();
    // Archiving is reversible, so it never asks first: it says what happened and Undo puts the chat back (open again, if it was).
    if (archived && ok) {
      toast(tar("done"), "info", { ms: UNDO_MS, action: { label: t("undo"), onClick: () => {
        void archive(s, false).then((back) => { if (!back) return; if (wasActive && !activeRef.current) router.replace(`/app?s=${encodeURIComponent(s.id)}`); toast(t("chatRestored"), "success"); });
      } } });
    }
    return ok;
  }
  const loadArchived = useCallback(() => client.archivedSessions(), [client]);

  const { pendingDel, leaving, remove } = usePendingChatDeletes({
    client,
    activeRef,
    listEpoch,
    ownDeletes,
    loadSessions,
    setSessions,
    scheduleChatTimer,
    replaceRoute: (href) => router.replace(href),
    toast,
    dismissToast,
    labels: { deleted: t("chatDeleted"), undo: t("undo"), restored: t("chatRestored") },
  });

  const newChat = useCallback(() => {
    router.push("/app");
    setDrawer(false);
    requestAnimationFrame(() => composer.current?.focus());
  }, [router]);

  // ⌘K focuses the composer, ⌘⇧O starts a new chat. (⌘. toggles the workspace: WorkspaceProvider.)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "k" && !e.shiftKey) { e.preventDefault(); composer.current?.focus(); }
      else if (k === "o" && e.shiftKey) { e.preventDefault(); newChat(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newChat]);

  // A computer opens the chat with the cursor in the message box (a phone would get its keyboard in the face), and a
  // letter typed while the cursor is nowhere (after closing a menu, a card, a click on the page) lands there too.
  // Never while the first-run welcome is showing or still being decided: a cursor in the composer counts as skipping it
  // (composerUsed), and only the person may do that.
  const welcomeSettled = !welcomeUndecided && !showWelcome;
  const welcomeSettledRef = useRef(welcomeSettled);
  welcomeSettledRef.current = welcomeSettled;
  const openFocused = useRef(false);
  useEffect(() => {
    if (!welcomeSettled || openFocused.current) return;
    const r = requestAnimationFrame(() => {
      openFocused.current = true;   // once per visit, and only when the frame really ran (an effect run twice cancels the first)
      if (!window.matchMedia?.("(pointer: coarse)").matches && document.activeElement === document.body) composer.current?.focus();
    });
    return () => cancelAnimationFrame(r);
  }, [welcomeSettled]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.key.length !== 1 || e.key === " ") return;
      if (!welcomeSettledRef.current) return;
      const a = document.activeElement;
      if (a && a !== document.body && a !== scrollRef.current) return;
      // An open sheet or menu keeps its keys (closed menus stay in the page, inert).
      if (document.querySelector(':is([role="dialog"], [aria-modal="true"], [role="menu"], [role="listbox"]):not([inert])')) return;
      composer.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [scrollRef]);

  const activeSession = sessions?.find((s) => s.id === active);
  // The chat's computer was removed (S4): the header names it as removed and a quiet rail above the composer says Vixi
  // can't use it here anymore, with one tap to choose another (nothing else changes: the chat and its history stay).
  const goneDevice = removedOrigin(activeSession?.origin, dev.devices, dev.computers);
  // "Notify me when done" (session watch, docs/SWARM.md §7): offered while this chat or its helpers are working.
  const tsw = useT("app.chat.swarm");
  const swarmState = useSyncExternalStore(swarm.subscribe, swarm.getState, swarm.getState);
  const chatBusy = streaming || isRunActive(activeSession?.run_state) || anyRunActive(swarmState);
  const [watched, setWatched] = useState<ReadonlySet<string>>(() => new Set());
  const watching = !!active && watched.has(active);
  const toggleWatch = useCallback(async (sid: string) => {
    const on = !watched.has(sid);
    try {
      if (on) await client.swarm.watchSession(sid); else await client.swarm.unwatchSession(sid);
      setWatched((w) => { const n = new Set(w); if (on) n.add(sid); else n.delete(sid); return n; });
      toast(tsw(on ? "notifyOn" : "notifyStopped"), "success");
    } catch (e) { toast(errorMessage(e), "error"); }
  }, [client, watched, toast, tsw]);
  // Per-chat notifications on/off (docs/NOTIFICATIONS.md): the chat's own override beats its project, workspace and Settings.
  const chatNotifyItem = useScopeNotifyItem("chat");
  // One item list for the header ⋯ button and a right-click / long-press on the title (the shared ContextMenu).
  const headItems: ContextMenuItem[] = active ? [
    ...(chatWindows.supported ? [{ id: "new-window", testid: "menu-new-window", label: tw2("openInNew"), icon: <UiGlyph name="window" className="size-4" />, onSelect: () => { chatWindows.openIn(active, params.get("helper")); router.replace("/app"); } }] : []),
    { id: "rename", testid: "menu-rename", label: t("rename"), icon: <UiGlyph name="edit" className="size-4" />, onSelect: () => startHeadRename() },
    { id: "export", testid: "export-pdf", label: t("exportPdf"), icon: <LearnGlyph name="printer" className="size-4" />, onSelect: () => exportChat(active) },
    chatNotifyItem(active, activeSession?.workspace?.id ?? null),
    ...(chatBusy || watching ? [{ id: "watch", testid: "menu-watch", label: watching ? tsw("notifyOff") : tsw("notifyMe"), icon: <UiGlyph name="bell" className="size-4" />, onSelect: () => void toggleWatch(active) }] : []),
    ...(activeSession ? [{ id: "delete", testid: "menu-delete", label: tc("delete"), danger: true, icon: <LearnGlyph name="trash" className="size-4" />, onSelect: () => remove(activeSession) }] : []),
  ] : [];
  const title = active ? sessionTitle(activeSession ?? { title: null }) : t("newChat");
  // Rename in place: the title turns into a field right where it is. Enter or leaving the field saves, Esc cancels;
  // the keys hand focus back to the title.
  const [headTitle, setHeadTitle] = useState<string | null>(null);
  const headOpen = headTitle !== null;
  const headInput = useRef<HTMLInputElement>(null);
  const headName = useRef<HTMLButtonElement>(null);
  const headLive = useRef(false);
  const headBack = useRef(false);
  const startHeadRename = () => { headLive.current = true; setHeadTitle(title); };
  const endHeadRename = (save: boolean, back: boolean) => {
    if (!headLive.current || headTitle === null || !active) return;
    headLive.current = false;
    headBack.current = back;
    const next = headTitle.trim();
    setHeadTitle(null);
    if (!save || !next || next === title) return;
    const id = active;
    // A name refused after Enter (taken, too long) comes back in the field as typed, ready to adjust: nothing to retype.
    // A save by clicking away only says why: the field does not pull the cursor back from where the person went.
    void rename(id, next).then((ok) => { if (!ok && back && activeRef.current === id && !headLive.current) { headLive.current = true; setHeadTitle(next); } });
  };
  // Focused from an effect, after the header menu that asked for it has closed and handed focus back to its button.
  useEffect(() => {
    if (headOpen) { const el = headInput.current; if (el) { el.focus(); el.select(); el.scrollLeft = 0; } }   // a long name shows from its start
    else if (headBack.current) { headBack.current = false; headName.current?.focus(); }
  }, [headOpen]);
  useEffect(() => { headLive.current = false; setHeadTitle(null); }, [active]);
  // The shell learns which chat this window shows (native title, "one chat, one window", saved with the window). A chat that
  // already has another window is focused there and this window starts a new chat instead.
  const helperParam = params.get("helper");
  const windowTitle = active && activeSession ? title : null;
  useEffect(() => { reportWindowChat(getHost(), active, helperParam, windowTitle, () => router.replace("/app")); }, [active, helperParam, windowTitle]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant")?.id;
  // "From <device>" marks: only once more than one device wrote in this chat (or a message came from another one).
  const thisDevice = client.deviceId;
  const marked = deviceMarks(messages, thisDevice);
  const devDir = useDeviceDirectory(client, marked.size ? messages.flatMap((m) => (marked.has(m.id) && m.fromDevice ? [m.fromDevice] : [])) : []);
  const showChats = !desktop || collapsed;
  const empty = msgState === "idle" && messages.length === 0 && paymentCount === 0;
  const onboarding_ = empty && !welcomeUndecided && showWelcome;
  // Still being decided (an unseen account, the chat list on its way): the welcome's place is held and the message box
  // waits with it, so a slow list never shows a box that the welcome then takes away.
  const welcomeHold = empty && welcomeUndecided;
  useEffect(() => { if (empty && welcomeSettled && !active && !workRoute) setChatShown(true); }, [empty, welcomeSettled, active, workRoute]);

  const { starters, connectFlow, connectState, onStarter } = useChatStarters({
    empty,
    active,
    showWelcome,
    welcomeUndecided,
    interests: onboarding?.interests ?? [],
    startersReloadRef: startersReload,
    sendRef,
    setPrefill,
    setComposerAction,
  });

  // The input sits under the suggestions in a new chat and glides to the bottom once there is a conversation (and back).
  const composerBox = useRef<HTMLDivElement>(null);
  const followUp = useFollowUpSuggestion(client, active, messages, streaming);
  // The welcome hides the composer. A focused composer cannot stay behind it (keys would go nowhere, a phone keeps its
  // keyboard up), and when the welcome ends the composer takes the cursor back (not on touch screens: no surprise keyboard).
  const wasWelcome = useRef(false);
  useEffect(() => {
    if (onboarding_) {
      wasWelcome.current = true;
      const a = document.activeElement;
      if (a instanceof HTMLElement && composerBox.current?.contains(a)) a.blur();
    } else if (wasWelcome.current) {
      wasWelcome.current = false;
      if (!window.matchMedia?.("(pointer: coarse)").matches) requestAnimationFrame(() => composer.current?.focus());
    }
  }, [onboarding_]);
  const lastTop = useRef<number | null>(null);
  const lastEmpty = useRef(empty);
  const lastSeq = useRef(loadSeq);
  useLayoutEffect(() => {
    const el = composerBox.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    const prev = lastTop.current;
    // The glide is for a chat that fills (the first message). Opening a stored chat (loading, or its history just
    // landed) paints in its final geometry at once: the composer never slides down from the middle.
    const opened = msgState === "loading" || lastSeq.current !== loadSeq;
    lastSeq.current = loadSeq;
    if (!opened && lastEmpty.current !== empty && prev !== null && Math.abs(prev - top) > 8 && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.animate([{ transform: `translateY(${prev - top}px)` }, { transform: "none" }], { duration: 480, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
    lastEmpty.current = empty;
    lastTop.current = top;
  }, [empty, msgState, loadSeq]);

  // A finished helper's "Send to Vixi instead": back to the main chat with its answer in the composer (never sent by itself).
  // (Prefilled once the main chat is the one on screen, so the text lands in Vixi's draft, not the helper's.)
  const [toMain, setToMain] = useState<string | null>(null);
  /** The chat's header: on phones the helper layer covers it (one header in a helper's chat). */
  const headRef = useRef<HTMLElement | null>(null);
  const sendToMain = useCallback((text: string) => {
    teamFocus.close();
    if (text) setToMain(text);
  }, [teamFocus]);
  useEffect(() => {
    if (toMain === null || teamFocus.focus !== ROOT_KEY) return;
    setPrefill((p) => ({ text: toMain, n: (p?.n ?? 0) + 1 }));
    setToMain(null);
  }, [toMain, teamFocus.focus]);
  // The tree's root row: what Vixi itself is doing right now (the same words as the turn's live line).
  const lastAsst = useMemo(() => [...messages].reverse().find((m) => m.role === "assistant"), [messages]);
  const rootRun = streaming && lastAsst ? runningCall(lastAsst.tools.filter((c) => !describeTool(c.name, c.args, c.preview).quiet)) : null;
  const rootLabel = rootRun ? callLabel(rootRun, "running") : null;
  const rootWaits = streaming && !!lastAsst?.approvals?.some((a) => !a.helper && (a.state === "pending" || a.state === "sending"));
  // Another screen runs the turn (this one only follows it, or not yet): the chat's row still says it is going.
  const elsewhere = !streaming && isRunActive(sessions?.find((x) => x.id === active)?.run_state);
  // S11: the list row can stay "running" after this tab's own turn ended (a list read answered before the instance marked
  // the run over, and no later frame), so the tree's root kept "Vixi · Working on it" and the chat stayed busy. While the
  // row says running and nothing here follows it, ask the instance (stale-row.ts): no run there means idle. A run still
  // going is left alone (another device may drive it, or a Stop is still cancelling): never auto-followed from here.
  useEffect(() => {
    if (!elsewhere || !active) return;
    const sid = active;
    let n = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const ms = staleRowDelay(n++);
      if (ms == null) return;   // a run really going elsewhere, or an instance that cannot answer: the next list read decides
      timer = setTimeout(() => {
        void client.sessionState(sid).catch(() => null).then((st) => {
          if (activeRef.current !== sid || abortRef.current) return;
          if (staleRowVerdict(st) === "wait") { check(); return; }
          setSessions((list) => list?.map((x) => (x.id === sid && isRunActive(x.run_state) ? { ...x, run_state: "idle" } : x)) ?? list);
        });
      }, ms);
    };
    check();
    return () => clearTimeout(timer);
  }, [elsewhere, active, client]);
  const rootInfo: RootInfo = rootWaits ? { status: "waiting", activity: tsw("team.waitingOn.approval") }
    : elsewhere ? { status: "running", activity: tsw("team.rootWorking") }
    : streaming ? { status: "running", activity: rootLabel ? (rootLabel.target ? `${rootLabel.label} · ${rootLabel.target}` : rootLabel.label) : tsw("team.rootWorking") }
    : { status: "idle", activity: null };
  // Runs that ended before the person's last message fold into one "N finished helpers" row.
  const lastUser = useMemo(() => [...messages].reverse().find((m) => m.role === "user"), [messages]);
  const foldBefore = lastUser ? lastUser.sentAt ?? lastUser.startedAt ?? null : null;

  return (
    <div className="ct flex h-full min-w-0">
      <ChatsSidebar
        sessions={sessions?.filter((x) => !pendingDel.has(x.id) || leaving.has(x.id)) ?? null} error={sessError} active={active} leaving={leaving}
        onSelect={(id) => { setDrawer(false); if (id !== active) router.push(`/app?s=${encodeURIComponent(id)}`); }}
        onPin={(x, v) => void pin(x, v)} onArchive={(x, v) => void archive(x, v)} loadArchived={loadArchived}
        onNew={newChat} onRename={(id, title) => void rename(id, title)} onDelete={remove} onExport={(x) => exportChat(x.id)} onRetry={loadSessions}
        searchMessages={running ? searchMessages : undefined} loadForDevice={loadForDevice} needsYou={asksBySession} onPrefetch={running ? prefetchChat : undefined}
        onMore={sessions && sessions.length >= sessLimit && sessLimit < MAX_SESSIONS ? () => setSessLimit((n) => Math.min(MAX_SESSIONS, n + 150)) : undefined}
      />

      {/* The live browser is a workspace panel: a column beside the chat on desktop, a sheet on phones.
          The provider spans the conversation too, so a tool card's Watch can open the live pane. */}
      <OpenLivePaneCtx.Provider value={browser.openPane}>
      <OpenLiveDeviceCtx.Provider value={openLiveDevice}>
      <DefaultDeviceCtx.Provider value={defaultDevice}>
      <LiveBrowserCtx.Provider value={liveBrowser}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
      <DropZone onFiles={(f) => composer.current?.addFiles(f)} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={t("conversation")} data-testid="conversation">
          <header ref={headRef} className="ct-head vx-edge" data-scrolled={scrolled ? "true" : undefined}>
            <SidebarToggle />
            {showChats && active && (
              <button type="button" className="icon-btn icon-btn-lg" aria-label={t("newChat")} title={t("newChat")} onClick={newChat}>
                <UiGlyph name="compose" />
              </button>
            )}
            <div className="ct-head-title" {...(active && !headOpen ? headTrig : {})}>
              {active && activeSession ? (
                <h1 className="flex min-w-0 items-center gap-1.5">
                  {headOpen ? (
                    <form className="min-w-0 flex-1" onSubmit={(e) => { e.preventDefault(); endHeadRename(true, true); }}>
                      <input
                        ref={headInput} aria-label={tsb("titleLabel")} value={headTitle} maxLength={MAX_TITLE} enterKeyHint="done" autoComplete="off"
                        onChange={(e) => setHeadTitle(e.target.value)} onBlur={() => endHeadRename(true, false)}
                        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); endHeadRename(false, true); } }}
                        className="input input-sm ct-head-input" data-testid="head-rename"
                      />
                    </form>
                  ) : (
                    <button ref={headName} type="button" title={t("rename")} key={title} className="ct-head-name vx-fade" onClick={startHeadRename}>
                      {title}
                    </button>
                  )}
                  {/* With device chips beside it, the badge keeps only the running dot (the chips say where). */}
                  <OriginBadge session={{ ...(streaming ? { ...activeSession, run_state: "running" } : activeSession), ...(devs.connected.length ? { origin: undefined } : {}) }} removed={!!goneDevice && !devs.connected.length} className="vx-fade max-[360px]:hidden" />
                </h1>
              ) : (
                <h1 className="sr-only">{active ? "" : t("newChat")}</h1>
              )}
            </div>
            {active && <DeviceChips devices={devs.connected} view={screens.view} sessionId={active} onOpen={(id) => openLiveDevice({ id })} className="shrink-0 max-[360px]:hidden" />}
            <WorkspaceChip sessionId={active} fromRow={activeSession?.workspace} pendingId={pendingWs} onClearPending={() => router.replace("/app")} className="max-[360px]:hidden" />
            <ContextMenu at={headMenu} onClose={closeHeadMenu} label={t("options")} items={headItems} />
            {active && (
              <button type="button" className="icon-btn icon-btn-lg" aria-label={t("options")} title={t("options")} aria-haspopup="menu" aria-expanded={!!headMenu} data-testid="conversation-menu"
                onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setHeadMenu(headMenu ? null : { x: r.right - 200, y: r.bottom + 6 }); }}>
                <UiGlyph name="more" />
              </button>
            )}
            <WorkspaceToggle />
          </header>
          <ProjectChatBar sessionId={active} streaming={streaming} />

          <TeamFocusContext.Provider value={teamFocus}>
          <AnswerTimerProvider client={client} sessionId={active}>
          <SwarmProvider store={swarm} client={client} messages={messages} onError={swarmError} root={rootInfo} foldBefore={foldBefore}>
          <div className={cx("flex min-h-0 flex-1 flex-col", onboarding_ || welcomeHold ? "ct-onb-wrap" : empty && "ct-center")}>
          {welcomeHold && <WelcomeHold />}
          {onboarding_ && <FirstRun initial={onboarding?.interests ?? []} onChange={(i, r) => { picks.current = i; pickedRole.current = r; }} onFinish={(i, r) => void finishOnboarding(i, r, { again: true })} />}
          <div className={cx("relative flex min-h-0 flex-col", onboarding_ || welcomeHold ? "hidden" : empty ? "flex-none" : "flex-1")}>
            <div ref={scrollRef} onScroll={(e) => { const t = e.currentTarget.scrollTop > 2; if (t !== scrolled) setScrolled(t); }} className={cx("ct-scroller min-h-0 overflow-y-auto", empty ? "flex-none overflow-visible" : "flex-1")} data-testid="messages" role="region" aria-label={t("conversation")} tabIndex={0}>
              <div ref={contentRef} className={cx("mx-auto w-full max-w-[calc(var(--col)+2*var(--gutter))] px-[var(--gutter)] pt-2 max-sm:px-4", empty ? "pb-0" : "pb-10", msgState === "loading" && "flex min-h-full flex-col justify-end")}>
                {msgState === "loading" && (
                  <div className="space-y-6 pt-4" aria-label={t("loadingChat")} data-testid={waking ? "chat-waking" : undefined}>
                    {waking && <p className="text-center text-fs-13 text-muted" role="status" aria-live="polite">{tgate("wakingTitle")}</p>}
                    <Skeleton className="ml-auto h-11 w-2/5 rounded-[20px]" />
                    <div className="space-y-2"><Skeleton className="h-4 w-11/12" /><Skeleton className="h-4 w-4/5" /><Skeleton className="h-4 w-3/5" /></div>
                    <Skeleton className="ml-auto h-11 w-1/3 rounded-[20px]" />
                  </div>
                )}
                {msgState === "error" && (
                  <div className="mx-auto max-w-md pt-[10vh]"><ErrorBox onRetry={() => active && loadMessages(active)}>{msgError}</ErrorBox></div>
                )}
                {empty && !welcomeUndecided && !showWelcome && <ChatHero />}
                {msgState === "idle" && (
                  <LiveCardsProvider messages={messages} streaming={streaming} send={liveSend}>
                  <ChangesProvider client={client} sessionId={active} messages={messages} changes={changes.sid === active ? changes.list : NO_CHANGES} busy={streaming} refresh={refreshChanges}>
                  <ol className="ct-thread" aria-live="polite" aria-busy={streaming} aria-label={t("messages")}>
                    {(moreOlder || turnStart(messages, turns) > 0) && (
                      <li ref={earlierRef} className="ct-earlier" data-testid="load-earlier">
                        <button type="button" disabled={loadingOlder} onClick={() => void loadEarlier()} className="btn btn-ghost btn-sm">
                          {loadingOlder ? t("loadingEarlier") : t("loadEarlier")}
                        </button>
                        {olderFailed && <span className="text-fs-13 text-danger-text" role="alert">{t("loadEarlierFailed")}</span>}
                      </li>
                    )}
                    {messages.slice(turnStart(messages, turns)).flatMap((m) => [
                      // Vixi summarized the messages above (or this chat continues a full one): one quiet divider (UX-1).
                      // Keyed by its summary, not the message id: the turn's reload swaps the id, and an open divider stays open.
                      ...(m.contextBefore ? [<ContextDivider key={contextKey(m.contextBefore, m.id)} mark={m.contextBefore} />] : []),
                      m.role === "user" ? (
                        // A message a compaction archived is no longer a live message on the instance: no edit, no branch.
                        <UserMessage key={m.id} m={m} markDevice={marked.has(m.id)} thisDevice={thisDevice} devices={devDir}
                          onEdit={chatBusy || !running || m.compacted ? undefined : onEditMessage} />
                      ) : (
                        <AssistantTurn
                          key={m.id} m={m} payments={placed.at.get(m.id)} onAnswer={answer} onRetry={retry} onContinue={resume} onContinueNew={continueNew} autoChat={chatMode === "auto"}
                          canRetry={!streaming && m.id === lastAssistant} waking={!running} onFork={streaming || !running || m.compacted ? undefined : onForkMessage}
                        />
                      ),
                    ])}
                    <OrphanRuns />
                    {placed.trailing.length > 0 && (
                      <li className="flex flex-col gap-3" data-role="payments">
                        {placed.trailing.map((p) => <PaymentCard key={p.id} p={p} />)}
                      </li>
                    )}
                  </ol>
                  </ChangesProvider>
                  </LiveCardsProvider>
                )}
                <div className="ct-anchor" aria-hidden />
              </div>
            </div>
            <JumpPill show={away} live={streaming} onClick={() => scrollToBottom({ smooth: true })} />
            {/* A helper's own chat over the thread (docs/handoffs/subagent-tree/ui.md §4); always mounted for its close motion. */}
            {active && <MemberLayer memberKey={teamFocus.focus} origin={teamFocus.origin} onClose={teamFocus.up} rootRef={scrollRef} coverRef={headRef} onSendToMain={sendToMain} />}
          </div>

          <div ref={composerBox} className={cx(empty && "ct-dock", (onboarding_ || welcomeHold) && "hidden")} onFocusCapture={() => { if (!composerUsed) setComposerUsed(true); }}>
          <ChatComposer ref={composer} streaming={streaming} sessionId={active} onSend={onSend} onStop={onStop} onMode={setChatMode} onSendToMain={sendToMain} waitingOk={rootWaits}
            above={<>
              <WorkspaceSuggestionBanner sessionId={active} fromRow={activeSession?.workspace} />
              <WakeStatus typing reserve={empty} />
              {active && goneDevice && !devs.connected.length && !streaming && (
                <div className="ct-rail vx-fade" data-testid="removed-device" role="status">
                  <div className="ct-rail-row">
                    <UiGlyph name="laptop" className="size-4 shrink-0 text-muted" />
                    <span className="ct-rail-text ct-rail-wrap">{to("removedNotice", { name: goneDevice.name || to("computer") })}</span>
                    <button type="button" className="btn btn-ghost btn-sm shrink-0" onClick={() => window.dispatchEvent(new Event(OPEN_DEVICE_PICKER))}>{to("chooseComputer")}</button>
                  </div>
                </div>
              )}
              <BackgroundChip tasks={background} />
              <SteerQueue items={queuedSteers(steers, active)} streaming={streaming} waitingOk={rootWaits} editing={editingSteer} onEdit={setEditingSteer} onSave={steerSave} onCancelEdit={steerCancelEdit} onRemove={steerRemove} onSendNow={steerNow} />
              <DueChip refresh={study} />
              <PinnedAsks exclude={teamFocus.focus} />
            </>} action={composerAction} prefill={prefill}
            lastUserText={[...messages].reverse().find((m) => m.role === "user" && !isControlLine(m.content))?.content}
            followUp={followUp}
            devicePill={<DevicePicker api={devs} newChat={!active}
              isWorking={(id) => !!active && screens.view.devices.some((d) => d.deviceId === id && d.activity?.state === "running" && d.activity.sessionId === active)}
              canWatch={(id) => !!screens.view.devices.find((d) => d.deviceId === id && d.online && d.canView)}
              onWatch={(id) => openLiveDevice({ id })} />} />
          </div>
          {empty && !onboarding_ && !welcomeUndecided && <ChatStarters starters={starters.starters} loading={starters.loading} onStarter={onStarter} connect={connectState} />}
          </div>
          </SwarmProvider>
          </AnswerTimerProvider>
          </TeamFocusContext.Provider>
        </section>
      </DropZone>
      </div>

      <Workspace />
      </LiveBrowserCtx.Provider>
      </DefaultDeviceCtx.Provider>
      </OpenLiveDeviceCtx.Provider>
      </OpenLivePaneCtx.Provider>

      {(study || grade) && <Suspense fallback={null}><StudyOverlayHost study={study} grade={grade} onClose={closeOverlay} /></Suspense>}
      {connectFlow.dialogs}
      {allowAutoDialog}
    </div>
  );
}
