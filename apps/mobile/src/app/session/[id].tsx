// Session view: the chat thread (text and tool groups in order, approvals, payments), the live browser pane and the
// history sheet, and the composer with attachments and the approval-mode pill.
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { browserAction, isBrowserTool, paymentsForSession, pendingElsewhere, type ApprovalChoice } from "@hermes/client";
import type { Starter } from "@hermes/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type GlyphName } from "@/components/Glyph";
import { NewChatButton, TabHeader } from "@/components/ScreenHeader";
import { EmptyChatHero, StarterGrid } from "@/components/chat/Starters";
import { KeyboardAvoid } from "@/components/KeyboardAvoid";
import { Composer, Thread, TurnView, type ThreadHandle } from "@/components/Chat";
import { EditingBar, SteerQueue } from "@/components/chat/SteerQueue";
import { OfflineBar } from "@/components/chat/OfflineBar";
import { BackgroundChip } from "@/components/chat/BackgroundChip";
import { usedNodeOf } from "@/lib/liveSessions";
import { OriginBadge, RemovedDeviceBar, RunningOnBar } from "@/components/chat/OriginBadge";
import { BrowserDock } from "@/components/BrowserDock";
import { hasLiveBrowser } from "@/lib/browserPane";
import { BrowserSheet } from "@/components/chat/BrowserSheet";
import { LiveCardsProvider } from "@/components/chat/live";
import { ChangesProvider } from "@/components/chat/ChangesCard";
import { PermissionPill, PermissionSheet } from "@/components/chat/PermissionSheet";
import { DeviceChip, DeviceSheet, useSessionDevices } from "@/components/chat/DeviceSheet";
import { PaymentCard } from "@/components/PaymentCard";
import { Button, CHROME_MAX_SCALE, Empty, IconButton, Skeleton, tap } from "@/components/ui";
import { missingPayments, placePayments } from "@/lib/payments";
import { refreshPayments, useStore } from "@/lib/store";
import { DURATION, motion } from "@/lib/motion";
import { browserCalls, deviceMarks, type Turn, type TurnApproval } from "@/lib/turns";
import { deviceLabel, removedOrigin, useDeviceDirectory } from "@/lib/deviceNames";
import { hermes } from "@/lib/hermes";
import { useApprovalMode } from "@/lib/useApprovalMode";
import { useModelChoice } from "@/lib/useModelChoice";
import { ModelPill, ModelSheet } from "@/components/chat/ModelSheet";
import { useBrowserPane } from "@/lib/useBrowserPane";
import { useChat } from "@/lib/useChat";
import { useChatHandoff } from "@/lib/handoff";
import { buildContinue, setPendingContinue, takePendingContinue } from "@/lib/continueChat";
import { useOpenSession } from "@/lib/push";
import { StudyBar } from "@/components/learn/StudyModeChip";
import { useStudyMode } from "@/lib/learn/useStudyMode";
import { ChatWorkspaceSheet, WorkspaceChip, WorkspaceNotices } from "@/components/workspaces/WorkspaceSheets";
import { useWorkspaces } from "@/lib/workspaces";
import { useStarterRunner, useStarters } from "@/lib/starters";
import { colors, font, radius, size, space, type, themed, weight } from "@/theme";

const COMPUTER_SUGGESTION = { text: "How much disk space is free on my Mac?", glyph: "laptop" as GlyphName };

export default function SessionView() {
  const { id, setId, classId, assignmentId, mode, prompt } = useLocalSearchParams<{ id: string; setId?: string; classId?: string; assignmentId?: string; mode?: string; prompt?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const initial = id && id !== "new" ? id : null;
  const approvalRef = useRef<ReturnType<typeof useApprovalMode> | null>(null);
  const modelRef = useRef<ReturnType<typeof useModelChoice> | null>(null);
  const chat = useChat(initial, { onSessionCreated: async (sid) => { await approvalRef.current?.applyPending(sid); await modelRef.current?.applyPending(sid); } });
  const session = useStore((s) => s.sessions.find((x) => x.id === (chat.sessionId ?? initial)));
  const thread = useRef<ThreadHandle>(null);
  const approval = useApprovalMode(chat.sessionId);
  approvalRef.current = approval;
  const model = useModelChoice(chat.sessionId);
  modelRef.current = model;
  const [modelMenu, setModelMenu] = useState(false);
  const [menu, setMenu] = useState(false);
  const [wsMenu, setWsMenu] = useState(false);
  const [deviceMenu, setDeviceMenu] = useState(false);
  const devices = useSessionDevices(chat.sessionId, session);
  // The chat's computer was removed (S4): the header names it "(removed)" and a bar above the composer offers another.
  const computers = useStore((s) => s.computers);
  const gone = devices.attached ? null : removedOrigin(session?.origin, computers);
  // The realtime link is down (or the phone has no signal): a followed run's bar says so instead of staying green.
  const linkDown = useStore((s) => s.live === "connecting" || s.live === "closed");
  const hasWorkspaces = useWorkspaces((s) => !!s.list?.some((w) => !w.archived));
  const study = useStudyMode({ setId, classId, assignmentId, mode });
  const [browser, setBrowser] = useState<{ open: boolean; focus: string | null }>({ open: false, focus: null });
  const answer = chat.answer;
  const onAnswer = useCallback((t: Turn, a: TurnApproval, c: ApprovalChoice) => void answer(t.id, a, c), [answer]);
  const sid = chat.sessionId ?? initial;
  useChatHandoff(sid, session?.title);
  useOpenSession(sid);
  // Deleted on another device while open here: leave it and say why (this device's own deletes don't count).
  const deletedElsewhere = useStore((s) => s.deletedElsewhere);
  useEffect(() => {
    if (!sid || deletedElsewhere !== sid) return;
    if (router.canGoBack()) router.back(); else router.replace("/sessions");
    Alert.alert("This chat was deleted on another device.");
  }, [deletedElsewhere, sid, router]);
  const allPayments = useStore((s) => s.payments);
  const payments = useMemo(() => paymentsForSession(allPayments, sid), [allPayments, sid]);
  const placed = useMemo(() => placePayments(chat.turns, payments), [chat.turns, payments]);
  const elsewhere = useMemo(() => pendingElsewhere(allPayments, sid), [allPayments, sid]);
  const usedNode = useMemo(() => usedNodeOf(chat.turns), [chat.turns]);
  const bCalls = useMemo(() => browserCalls(chat.turns, isBrowserTool), [chat.turns]);
  const browserLive = chat.streaming && bCalls.some((c) => c.status === "running");
  // A cloud browser step is running: the pane rises now, with a spinner, instead of when the first tab appears.
  const browserStarting = browserLive && bCalls.some((c) => c.status === "running" && browserAction(c.name, c.args)?.where === "cloud");
  const [composerFocused, setComposerFocused] = useState(false);
  const sendRef = useRef<(text: string) => void>(() => {});
  const sendDone = useCallback((text: string) => sendRef.current(text), []);
  const pane = useBrowserPane(chat.streaming, sid, sendDone, browserStarting);
  // The live pane owns anything drivable; the sheet is the record of an older run (no tabs left).
  const hasLive = hasLiveBrowser(pane.open, pane.dock.tabs.length, browserStarting);
  const showBrowser = useCallback((callId: string | null) => {
    if (hasLive) pane.openPane();
    else setBrowser({ open: true, focus: callId });
  }, [hasLive, pane.openPane]);
  const onOpenBrowser = useCallback((callId: string) => showBrowser(callId), [showBrowser]);
  useEffect(() => { if (pane.attention) tap(); }, [pane.attention]);
  // A request_payment call whose payment hasn't arrived over the WS yet: fetch it.
  const missing = missingPayments(chat.turns, payments);
  useEffect(() => {
    if (!missing) return;
    const t = setTimeout(() => void refreshPayments(), 1200);
    return () => clearTimeout(t);
  }, [missing, chat.turns.length]);
  const lastId = chat.turns[chat.turns.length - 1]?.id;
  // "From <device>" marks: only once more than one device wrote in this chat (or a message came from another one).
  const marked = useMemo(() => deviceMarks(chat.turns, hermes.deviceId), [chat.turns]);
  const markKey = [...new Set(chat.turns.flatMap((t) => (marked.has(t.id) && t.fromDevice ? [t.fromDevice] : [])))].sort().join(",");
  const devDir = useDeviceDirectory(markKey ? markKey.split(",") : []);
  // One label object per device, rebuilt only when the set of devices or their names change, so TurnView's memo holds while a reply streams.
  const labels = useMemo(() => new Map(markKey ? markKey.split(",").map((id) => [id, deviceLabel(id, hermes.deviceId, devDir)] as const) : []), [markKey, devDir, hermes.deviceId]);

  // Editing one of your messages: Send cuts the chat back to it (later messages are replaced) and sends the new text.
  const [editing, setEditing] = useState<Turn | null>(null);
  useEffect(() => { setEditing(null); }, [chat.sessionId]);
  const send = (text: string, files?: Parameters<typeof chat.send>[1]) => {
    if (editing && !chat.streaming) { const t = editing; setEditing(null); void chat.editMessage(t.id, text, files); }
    else void chat.send(text, files, study.metadata);
    setTimeout(() => thread.current?.toEnd(true), 30);
  };
  const onEditMessage = useCallback((t: Turn) => { setEditing(t); setDraft({ text: t.text.replace(/^\[voice\]\s*/, ""), n: Date.now(), attach: false }); }, []);
  const onBranch = useCallback((t: Turn) => {
    void chatRef.current.branchFrom(t.id).then((s) => { if (s) router.push(`/session/${s.id}`); });
  }, [router]);
  sendRef.current = (text) => send(text);

  // New chat: starters that work right now for this account (same endpoint and picker as Home and the web); at most one
  // connects its app first, then sends. Prefill / attach starters open the composer with the text.
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const [draft, setDraft] = useState<{ text: string; n: number; attach: boolean } | null>(null);
  const starter = useStarterRunner({
    send: (t) => send(t),
    draft: (t, attach) => setDraft({ text: t, n: Date.now(), attach }),
    isEmpty: () => !chatRef.current.turns.length,
  });
  const starters = useStarters(!initial && !prompt && !chat.turns.length, starter.version);

  // "Continue in a new chat" (context UX-2): the full chat's summary and the request that did not fit open a new chat,
  // named after this one, and go out once. This chat stays as it is.
  const onContinueNew = useCallback((turnId: string) => {
    const next = buildContinue(chatRef.current.turns, turnId, session?.title);
    if (!next) return;
    setPendingContinue(next);
    router.push("/session/new");
  }, [router, session?.title]);
  const tookContinue = useRef(false);
  useEffect(() => {
    if (initial || tookContinue.current) return;
    tookContinue.current = true;
    const c = takePendingContinue();
    if (c) { chat.sendContinued(c.text, c.title); setTimeout(() => thread.current?.toEnd(true), 30); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "Run on my Mac" (Computers screen) opens a new chat with the task already written; it is sent once, on open.
  const sentPrompt = useRef(false);
  useEffect(() => {
    if (!prompt || initial || sentPrompt.current) return;
    sentPrompt.current = true;
    send(String(prompt).slice(0, 4000));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prompt]);

  return (
    <KeyboardAvoid style={{ flex: 1, backgroundColor: colors.paper }}>
      {/* Header: drawer, the chat's title (with where it runs and its workspace), then the browser view and New chat. */}
      <TabHeader surface={colors.paper} largeTitle={false} scrolled
        titleNode={(
          <Animated.View entering={motion(FadeIn.duration(DURATION.base))} style={styles.titleRow}>
            <Text style={styles.title} numberOfLines={1} testID="session-title" accessibilityRole="header" maxFontSizeMultiplier={CHROME_MAX_SCALE}>{session?.title || (initial ? "Chat" : "New chat")}</Text>
            <OriginBadge session={session} compact testID="session-origin" usedNode={usedNode} liveOnly={!!chat.sessionId && !!devices.attached} removed={!!gone} />
            {chat.sessionId ? <DeviceChip api={devices} onPress={() => setDeviceMenu(true)} /> : null}
            {sid ? <WorkspaceChip workspace={session?.workspace} hasAny={hasWorkspaces} onPress={() => setWsMenu(true)} /> : null}
          </Animated.View>
        )}
        right={(
          <>
            {bCalls.length || pane.toggleVisible ? (
              <View>
                <IconButton glyph="globe" label="Open browser view" color={colors.text} active={pane.open} onPress={() => { if (pane.open) pane.toggle(); else showBrowser(null); }} testID="open-browser" />
                {browserLive || pane.attention ? <View pointerEvents="none" style={[styles.liveDot, pane.attention && !browserLive && { backgroundColor: colors.warning }]} /> : null}
              </View>
            ) : null}
            {initial || chat.turns.length ? <NewChatButton testID="session-new" /> : null}
          </>
        )} />
      <WorkspaceNotices sessionId={sid} inWorkspace={!!session?.workspace} />
      {elsewhere.length ? (
        <Pressable style={styles.banner} testID="payment-elsewhere" accessibilityRole="button"
          onPress={() => { const p = elsewhere[0]!; if (p.sessionId) router.push(`/session/${p.sessionId}`); else router.push("/inbox"); }}>
          <Ionicons name="card-outline" size={18} color={colors.warnText} />
          <Text style={[type.ui, { flex: 1 }]} numberOfLines={1}>
            {elsewhere.length === 1 ? `${elsewhere[0]!.merchant.name} payment is waiting for you` : `${elsewhere.length} payments are waiting for you`}
          </Text>
          <Text style={styles.bannerLink}>{elsewhere[0]!.sessionId ? "Open chat" : "Review"}</Text>
        </Pressable>
      ) : null}
      {/* Live cards: folded across the whole chat; a press is the user's next message on it. */}
      <LiveCardsProvider turns={chat.turns} streaming={chat.streaming} send={(text) => send(text)}>
      <ChangesProvider turns={chat.turns} changes={chat.changes} sessionId={chat.sessionId ?? null} busy={chat.streaming} refresh={chat.refreshChanges}>
        <Thread
          ref={thread}
          turns={chat.turns}
          render={(item) => <TurnView t={item} from={marked.has(item.id) && item.fromDevice ? labels.get(item.fromDevice) : undefined} onAnswer={onAnswer} onRetryQueued={chat.retryQueued} onDiscardQueued={chat.discardQueued} onEditQueued={chat.editQueued}
            onEditMessage={chat.sessionId && !chat.streaming ? onEditMessage : undefined} onBranch={chat.sessionId ? onBranch : undefined} payments={placed.byTurn[item.id]} onOpenBrowser={onOpenBrowser} onRetry={chat.retry} onContinue={chat.resume} onContinueNew={onContinueNew} last={item.id === lastId} />}
          footer={placed.trailing.length ? <View>{placed.trailing.map((p) => <PaymentCard key={p.id} p={p} />)}</View> : undefined}
          empty={chat.loading ? <ChatSkeleton /> : chat.loadError && initial ? <LoadError message={chat.loadError} online={chat.online} onRetry={chat.reload} /> : <EmptyChat starters={starters} connecting={starter.connecting} onStarter={(st) => void starter.run(st)} onPick={(t) => send(t)} />}
          testID="session-list"
          sessionId={chat.sessionId ?? null}
          onStudySet={study.setStudySet}
        />
      </ChangesProvider>
      </LiveCardsProvider>
      {chat.error ? <Text style={[type.small, { color: colors.dangerText, paddingHorizontal: space(4), paddingBottom: space(1) }]} accessibilityLiveRegion="polite">{chat.error}</Text> : null}
      {pane.open ? <BrowserDock {...pane.dock} hidden={composerFocused} /> : null}
      <RunningOnBar name={chat.runningOn} reconnecting={linkDown || !chat.online} />
      {gone && !chat.streaming && !chat.runningOn ? <RemovedDeviceBar name={gone.name} onChoose={() => setDeviceMenu(true)} /> : null}
      <BackgroundChip sessionId={chat.sessionId ?? null} />
      <OfflineBar online={chat.online} waiting={chat.queued.filter((e) => e.state !== "failed").length} />
      <View style={{ paddingHorizontal: space(3), paddingBottom: composerFocused && Platform.OS === "ios" ? space(2) : Math.max(insets.bottom, space(2)) + space(1), paddingTop: space(1) }}>
        <SteerQueue items={chat.steers.filter((x) => x.state !== "delivered")} streaming={chat.streaming} editing={chat.editingSteer} onEdit={chat.editSteer} onSave={chat.saveSteer} onCancelEdit={chat.cancelEditSteer} onRemove={chat.removeSteer} onSendNow={chat.steerNow} />
        {editing && !chat.streaming ? <EditingBar onCancel={() => { setEditing(null); setDraft({ text: "", n: Date.now(), attach: false }); }} /> : null}
        <Composer key={draft?.n ?? 0} initialText={draft?.text} openAttach={draft?.attach} draftKey={chat.sessionId} onSend={send} accessory={<StudyBar state={study.state} onChange={study.setMode} context={study.context} />} onStop={chat.stop} streaming={chat.streaming} sessionId={chat.sessionId}
          placeholder={chat.turns.length ? "Reply to Vixi" : "Ask Vixi anything"} autoFocus={!initial && !draft?.attach} onFocusChange={setComposerFocused}
          left={approval.state || model.state ? (
            <>
              {approval.state ? <PermissionPill state={approval.state} busy={approval.busy} open={menu} onPress={() => setMenu(true)} /> : null}
              {model.state ? <ModelPill state={model.state} busy={model.busy} open={modelMenu} onPress={() => setModelMenu(true)} /> : null}
            </>
          ) : undefined} />
      </View>
      <ChatWorkspaceSheet open={wsMenu} onClose={() => setWsMenu(false)} session={sid ? { id: sid, title: session?.title ?? null, workspace: session?.workspace ?? null } : null} />
      <DeviceSheet open={deviceMenu} onClose={() => setDeviceMenu(false)} api={devices} />
      <PermissionSheet open={menu} onClose={() => setMenu(false)} state={approval.state} onChat={(m) => void approval.setMode(m)} />
      <ModelSheet open={modelMenu} onClose={() => setModelMenu(false)} state={model.state} onChoice={(t) => void model.setChoice(t)} />
      <BrowserSheet open={browser.open} focusId={browser.focus} onClose={() => setBrowser((b) => ({ ...b, open: false }))} calls={bCalls} live={chat.streaming} />
    </KeyboardAvoid>
  );
}

/** Placeholder shaped like a chat while a saved one loads: your bubble, then lines of an answer. */
function ChatSkeleton() {
  return (
    <View style={{ paddingTop: space(4), gap: space(4) }} accessibilityLabel="Loading chat" accessibilityRole="progressbar">
      <Skeleton width="62%" height={44} radius={radius.xl} style={{ alignSelf: "flex-end" }} />
      <View style={{ gap: space(2) }}>{(["92%", "100%", "78%"] as const).map((w, i) => <Skeleton key={i} width={w} height={14} />)}</View>
      <Skeleton width="48%" height={44} radius={radius.xl} style={{ alignSelf: "flex-end" }} />
      <View style={{ gap: space(2) }}>{(["100%", "66%"] as const).map((w, i) => <Skeleton key={i} width={w} height={14} />)}</View>
    </View>
  );
}

/** A saved chat failed to load and nothing is cached: say so (never the new-chat prompt) and offer Retry. */
function LoadError({ message, online, onRetry }: { message: string; online: boolean; onRetry: () => void }) {
  return (
    <View style={styles.empty} testID="chat-load-error">
      <Empty icon={online ? "alert-circle-outline" : "cloud-offline-outline"} title="Couldn't load this chat" body={online ? message : "You're offline. Reconnect and try again."}
        action={<Button title="Retry" kind="secondary" size="md" onPress={onRetry} testID="chat-load-retry" hint="Loads this chat again" />} />
    </View>
  );
}

/** New chat: Vixi, a calm prompt and the account's starters (plus "free disk space" when a computer is online). */
function EmptyChat({ starters, connecting, onStarter, onPick }: {
  starters: Starter[] | null; connecting: string | null; onStarter: (s: Starter) => void; onPick: (t: string) => void;
}) {
  const hasComputer = useStore((s) => (s.computers ?? []).some((c) => c.online));
  return (
    <Animated.View entering={motion(FadeIn.duration(DURATION.slow))} style={styles.empty}>
      <EmptyChatHero>
        <StarterGrid starters={starters} connecting={connecting} onStarter={onStarter}
          extra={hasComputer ? [{ key: "computer", label: COMPUTER_SUGGESTION.text, glyph: COMPUTER_SUGGESTION.glyph, onPress: () => onPick(COMPUTER_SUGGESTION.text) }] : undefined} />
      </EmptyChatHero>
    </Animated.View>
  );
}

const styles = themed(() => StyleSheet.create({
  titleRow: { alignItems: "center", minWidth: 0, maxWidth: "100%" },
  title: { fontSize: size.input, fontWeight: weight.semibold, color: colors.text, fontFamily: font.text, letterSpacing: -0.2, textAlign: "center" },
  liveDot: { position: "absolute", top: 6, right: 6, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.success, borderWidth: 1.5, borderColor: colors.paper },
  banner: { flexDirection: "row", alignItems: "center", gap: space(2), marginHorizontal: space(4), marginTop: space(2), paddingHorizontal: space(3), minHeight: 44, borderRadius: radius.field, backgroundColor: colors.warnSoft },
  bannerLink: { color: colors.accentStrong, fontWeight: weight.semibold, fontSize: size.label, fontFamily: font.text },
  empty: { flex: 1, justifyContent: "center", paddingVertical: space(8) },
}));
