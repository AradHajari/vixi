// Home: Vixi and a greeting, what needs you, starters or recent chats, and the composer docked at the bottom like in a
// chat (at rest it is the ask bar). Tap Vixi or the ask bar to type, hold Vixi or the mic to talk (W7.6).
import { Ionicons } from "@expo/vector-icons";
import { errorHint, listen, speak, toVoiceTurn, voiceReady, wordSpans, type ListenSession, type SpeakHandle } from "@hermes/voice";
import { dt } from "@/lib/dictationStrings";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { easeLayout } from "@/lib/layoutAnim";
import { AppState, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { paymentsForSession } from "@hermes/client";
import { ApprovalCard, Composer, ToolGroup } from "@/components/Chat";
import { useFoldedApprovals } from "@/components/chat/useFoldedApprovals";
import { OfflineBar, QueuedList } from "@/components/chat/OfflineBar";
import { ThinkingPanel } from "@/components/chat/ThinkingPanel";
import { DoneLine, Shimmer } from "@/components/chat/Status";
import { PlanCard, planOf } from "@/components/chat/PlanCard";
import { settlePlan, statusLine } from "@/lib/turns";
import { PaymentCard } from "@/components/PaymentCard";
import { placePayments } from "@/lib/payments";
import { EngineChoice } from "@/components/EngineChoice";
import { Markdown } from "@/components/Markdown";
import { TavixLogo, TutiFace } from "@/components/brand";
import { Card, CHROME_MAX_SCALE, IconButton, Pill, Row, SectionTitle, tap, Tile, TITLE_MAX_SCALE, useScrolled } from "@/components/ui";
import { TabHeader } from "@/components/ScreenHeader";
import { KeyboardAvoid } from "@/components/KeyboardAvoid";
import { StarterGrid } from "@/components/chat/Starters";
import { Glyph } from "@/components/Glyph";
import { cleanAsk } from "@/lib/ask";
import { takePendingAsk } from "@/lib/askNative";
import { IS_E2E } from "@/lib/config";
import { friendlyFirstName, plainPreview } from "@/lib/format";
import { hermes } from "@/lib/hermes";
import { instanceView } from "@/lib/instance";
import { approvalPending, getState, inboxCount, setState, useStore } from "@/lib/store";
import { useStarterRunner, useStarters } from "@/lib/starters";
import { orbFor, type OrbState } from "@/lib/turns";
import { useChat } from "@/lib/useChat";
import { useOpenSession } from "@/lib/push";
import { SteerQueue } from "@/components/chat/SteerQueue";
import { StudyBar } from "@/components/learn/StudyModeChip";
import { useStudyMode } from "@/lib/learn/useStudyMode";
import { colors, depth, font, isDark, radius, size, space, themed, type, weight } from "@/theme";
import { DURATION, motion } from "@/lib/motion";
import { useHasScanDraft } from "@/lib/scanDraft";
import { useScreenReader } from "@/lib/a11y";

const NO_STEPS = { steps: [] } as const;

export default function Home() {
  const router = useRouter();
  const scanExtras = useMemo(() => [{ id: "scan", label: "Scan code from laptop", icon: "qr-code-outline" as const, onPress: () => router.push("/learn/scan") }], [router]);
  const insets = useSafeAreaInsets();
  const user = useStore((s) => s.user);
  const instance = useStore((s) => s.instance);
  const sessions = useStore((s) => s.sessions);
  const inbox = useStore(inboxCount);
  const live = useStore((s) => s.live);
  const [typing, setTyping] = useState(false);
  const [listening, setListening] = useState(false);
  const [partial, setPartial] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [word, setWord] = useState(-1);
  const [beat, setBeat] = useState(0);
  const [flash, setFlash] = useState<OrbState | null>(null);
  const screenReader = useScreenReader();
  const level = useSharedValue(0);
  const listenRef = useRef<ListenSession | null>(null);
  const speakRef = useRef<SpeakHandle | null>(null);
  const voiceTurn = useRef(false);

  // A finished scan (pages or a code) opens the composer with it attached.
  const scanned = useHasScanDraft();
  useEffect(() => { if (scanned) setTyping(true); }, [scanned]);
  const chat = useChat(null, {
    onDone: (t) => {
      if (t.status === "done" && voiceTurn.current && t.text) {
        setSpeaking(true);
        setWord(0);
        speakRef.current = speak(t.text, {
          onWord: (i) => { setWord(i); setBeat((b) => b + 1); },
          onDone: () => { setSpeaking(false); setWord(-1); },
        });
      }
      setFlash(t.status === "done" ? "done" : t.status === "error" ? "error" : null);
      setTimeout(() => setFlash(null), 2200);
    },
  });
  // A chat started here is "on screen" while Home is in front: its own notices stay quiet and the server skips its push.
  useOpenSession(chat.sessionId);
  const study = useStudyMode({});

  // "Ask Vixi" launches. Siri / Action Button (App Intent): the question comes through PhoneKit and is sent right away,
  // since the person just said it. tavix://ask?text=… (any app or web page can open this link): only pre-fills the composer.
  const { ask: askParam } = useLocalSearchParams<{ ask?: string }>();
  const [draft, setDraft] = useState<{ text: string; n: number; attach?: boolean } | null>(null);
  const chatRef = useRef(chat);
  chatRef.current = chat;
  useEffect(() => {
    const t = cleanAsk(askParam);
    if (!t) return;
    setDraft({ text: t, n: Date.now() });
    setTyping(true);
    router.setParams({ ask: "" });
  }, [askParam, router]);
  useEffect(() => {
    let alive = true;
    const check = () => {
      void takePendingAsk().then((t) => {
        if (!alive || !t) return;
        if (chatRef.current.streaming) { setDraft({ text: t, n: Date.now() }); setTyping(true); return; }
        voiceTurn.current = false;
        setHint(null);
        void chatRef.current.send(t);
      });
    };
    check();
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") check(); });
    return () => { alive = false; sub.remove(); };
  }, []);
  const last = chat.turns.length ? chat.turns[chat.turns.length - 1] : null;
  // S2: an answered command card folds into its "Ran a command" row here too (the preview never stacks cards).
  const lastFold = useFoldedApprovals(last ?? NO_STEPS);
  // Once a run starts the hero (mascot + greeting) gives its room to the answer: a 250 ms layout ease, off with Reduce Motion.
  const answering = !!last && last.role === "assistant" && (chat.streaming || last.status !== "done" || !!last.text);
  const wasAnswering = useRef(answering);
  if (wasAnswering.current !== answering) { wasAnswering.current = answering; easeLayout(250); }

  // A new account (no chats yet) gets a few starters that work right now; at most one connects its app first.
  const fresh = !sessions.length && !chat.turns.length;
  const starter = useStarterRunner({
    send: (t) => { voiceTurn.current = false; setHint(null); void chatRef.current.send(t); },
    draft: (t, attach) => { setDraft({ text: t, n: Date.now(), attach }); setTyping(true); },
    isEmpty: () => !chatRef.current.turns.length,
  });
  const starters = useStarters(fresh, starter.version);
  const allPayments = useStore((s) => s.payments);
  const homePlan = useMemo(() => (last ? settlePlan(planOf(last.steps), last.status) : []), [last?.steps, last?.status]);
  const chatPayments = useMemo(() => paymentsForSession(allPayments, chat.sessionId), [allPayments, chat.sessionId]);
  // Home shows only the latest turn, so only the payments placed at it (plus unplaced ones).
  const shownPayments = useMemo(() => {
    if (!last || !chatPayments.length) return [];
    const placed = placePayments(chat.turns, chatPayments);
    return [...(placed.byTurn[last.id] ?? []), ...placed.trailing];
  }, [chat.turns, chatPayments, last]);
  const orb: OrbState = listening ? "listening" : speaking ? "speaking" : last?.status === "streaming" ? orbFor(last) : flash ?? "idle";

  // Wake on open (the edge also wakes on demand; this makes the "Waking…" state visible sooner).
  useEffect(() => {
    if (instance && (instance.status === "asleep" || instance.status === "draining")) void hermes.wake().catch(() => {});
  }, [instance?.status]);
  // In line at capacity: while the app is in front, a wake every 30 s keeps the place (control drops a place nobody asks
  // about for 10 min unless this phone can be notified). The 202 answer carries the new position.
  const queued = !!instance?.queue && instance.status !== "running";
  useEffect(() => {
    if (!queued) return;
    const t = setInterval(() => {
      if (AppState.currentState === "active") void hermes.wake().then((s) => setState({ instance: s }), () => undefined);
    }, 30_000);
    return () => clearInterval(t);
  }, [queued]);

  useEffect(() => () => { listenRef.current?.abort(); speakRef.current?.stop(); }, []);

  const sendVoice = (transcript: string) => {
    const r = toVoiceTurn(transcript, { approvalPending: approvalPending(getState()) });
    if (!r.ok) { setHint(r.hint); return; }
    voiceTurn.current = true;
    void chat.send(r.message);
  };

  // Press id: a release (or a newer press) while the preflight awaits invalidates this press, so a quick press-release-press can't start two sessions.
  const pressId = useRef(0);
  const startListening = async () => {
    if (chat.streaming) return;
    speakRef.current?.stop();
    setHint(null); setPartial("");
    tap();
    // Preflight the input route first: starting the recogniser with no microphone aborts the whole app on iOS.
    const id = ++pressId.current;
    const ready = await voiceReady();
    if (pressId.current !== id || listenRef.current) return; // released or re-pressed while the preflight ran
    if (!ready.ok) { setHint(dt(ready.reason === "unavailable" ? "unavailable" : ready.reason === "simulator" ? "micSimulator" : ready.reason === "no-input" ? "micUnavailable" : "orbTypeInstead")); return; }
    try {
      setListening(true);
      listenRef.current = listen({
        onPartial: setPartial,
        onLevel: (v) => { level.value = withTiming(v, { duration: 90 }); },
        onFinal: (t) => { setPartial(t); sendVoice(t); },
        onError: (code, message) => { const h = errorHint(code, message); setHint(h ? (h.key === "raw" ? h.message : dt(h.key)) : null); },
        onEnd: () => { setListening(false); level.value = withTiming(0); },
      });
    } catch {
      setListening(false);
      setHint(dt("orbTypeInstead"));
    }
  };
  const stopListening = () => { pressId.current++; if (listenRef.current) { listenRef.current.stop(); listenRef.current = null; } };

  const { scrolled, scrollProps } = useScrolled();
  const iv = instanceView(instance?.status, live, instance?.queue);
  const fname = friendlyFirstName(user?.name, user?.email);
  const greeting = useMemo(() => {
    const h = new Date().getHours();
    return `${h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"}${fname ? `, ${fname}` : ""}`;
  }, [fname]);
  const spans = useMemo(() => (speaking && last ? wordSpans(last.text.replace(/[#*_`>]/g, "")) : []), [speaking, last?.text]);

  // With the keyboard up the home-indicator padding is not needed under the composer.
  const [kbUp, setKbUp] = useState(false);
  useEffect(() => {
    const a = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKbUp(true));
    const b = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKbUp(false));
    return () => { a.remove(); b.remove(); };
  }, []);
  const openTyping = () => { tap(); speakRef.current?.stop(); setTyping(true); };
  return (
    <KeyboardAvoid style={{ flex: 1, backgroundColor: colors.paper }}>
      <TabHeader surface={colors.paper} largeTitle={false} scrolled={scrolled} titleNode={<TavixLogo size={15} />} right={<Pill label={iv.label} tone={iv.tone} testID="instance-pill" />} />
      <ScrollView {...scrollProps} style={{ flex: 1 }} contentContainerStyle={{ paddingTop: space(2), paddingHorizontal: space(4), paddingBottom: space(6), flexGrow: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <View style={[{ alignItems: "center" }, !answering && fresh ? { marginTop: space(4) } : null]}>
          <Pressable
            testID="orb"
            accessibilityRole="button"
            accessibilityLabel="Vixi"
            accessibilityHint={screenReader ? "Double-tap to type. Use the Talk action to speak." : "Tap to type, hold to talk."}
            accessibilityValue={{ text: orb === "listening" ? "Listening" : orb === "thinking" ? "Thinking" : orb === "speaking" ? "Speaking" : "Ready" }}
            accessibilityActions={[{ name: "talk", label: listening ? "Stop talking" : "Talk to Vixi" }]}
            onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === "talk") { if (listening) stopListening(); else startListening(); } }}
            onPress={openTyping}
            onLongPress={startListening}
            delayLongPress={250}
            onPressOut={stopListening}
          >
            <TutiFace state={orb} size={answering ? 72 : 132} level={level} beat={beat} testID="orb-face" />
          </Pressable>
          {answering ? null : <Text style={styles.greeting} numberOfLines={2} accessibilityRole="header" maxFontSizeMultiplier={TITLE_MAX_SCALE}>{greeting}</Text>}
          <Animated.Text key={orb + (partial ? "p" : "")} accessibilityLiveRegion="polite" entering={motion(FadeIn.duration(DURATION.base))} style={styles.sub} testID="orb-status" maxFontSizeMultiplier={TITLE_MAX_SCALE}>
            {listening ? (partial || "Listening…") : orb === "thinking" ? "Thinking…" : speaking ? "Speaking" : hint ?? "Tap Vixi to type · Hold to talk"}
          </Animated.Text>
        </View>

        <QueuedList entries={chat.queued} onRetry={chat.retryQueued} onDiscard={chat.discardQueued} />

        {last && last.role === "assistant" ? (
          <Animated.View entering={motion(FadeIn.duration(DURATION.slow))}>
            <View style={styles.answer} testID="home-answer">
              {/* Header: the status line (the live step while Vixi works, then Done / Stopped) with Open chat pinned right. */}
              <View style={styles.answerHead}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  {last.status === "streaming" ? <Shimmer text={statusLine(last) ?? "Thinking…"} />
                    : last.status === "stopped" ? <View testID="home-stopped"><DoneLine label="Stopped" tone="muted" /></View>
                    : last.status === "done" ? <Animated.View entering={motion(FadeIn.duration(DURATION.base))} testID="home-done"><DoneLine label="Done" /></Animated.View> : null}
                </View>
                {chat.sessionId ? (
                  <Pressable onPress={() => { tap(); router.push(`/session/${chat.sessionId}`); }} style={({ pressed }) => [styles.openRow, pressed && { opacity: 0.6 }]} testID="home-open-session" accessibilityRole="link" accessibilityLabel="Open chat">
                    <Text style={styles.openText}>Open chat</Text>
                    <Glyph name="arrow" size={14} color={colors.accentStrong} stroke={2.2} />
                  </Pressable>
                ) : null}
              </View>
              {last.thinking ? <ThinkingPanel text={last.thinking} live={last.thinkingLive === true && last.status === "streaming"} /> : null}
              <PlanCard items={homePlan} live={last.status === "streaming"} />
              {last.steps.length ? <ToolGroup calls={last.steps} live={last.status === "streaming"} answered={lastFold.answered} /> : null}
              {last.approvals?.map((a, k) => lastFold.folded.has(k) ? null : <ApprovalCard key={`${a.runId}:${a.requestId}`} a={a} sessionId={chat.sessionId} onAnswer={(c) => void chat.answer(last.id, a, c)} />)}
              {shownPayments.map((p) => <PaymentCard key={p.id} p={p} testID="home-payment-card" />)}
              {speaking && spans.length ? (
                <Text style={styles.karaoke} testID="karaoke">
                  {spans.map((s, i) => (
                    <Text key={i} style={i === word ? styles.wordOn : i < word ? styles.wordPast : undefined}>{s.word + " "}</Text>
                  ))}
                </Text>
              ) : last.text ? (
                <Markdown text={last.text} streaming={last.status === "streaming"} testID="home-answer-text" />
              ) : null}
              {last.status === "error" ? <Text style={[type.ui, { color: colors.dangerText }]}>{last.error}</Text> : null}
            </View>
          </Animated.View>
        ) : null}

        {IS_E2E ? <VoiceInject onTranscript={sendVoice} /> : null}

        <EngineChoice />

        {/* What needs you and Vixi's state, then starters (a new account) or the latest chats. */}
        <View style={{ marginTop: space(4), gap: space(3) }}>
          {inbox ? (
            <Tile glyph="bell" dot title={`${inbox} item${inbox === 1 ? "" : "s"} need${inbox === 1 ? "s" : ""} you`} subtitle="Approvals, credential requests and connections" onPress={() => router.push("/inbox")} testID="glance-inbox" />
          ) : null}
          {iv.tone === "ok" ? null : <Tile glyph="sparkle" title={iv.title} subtitle={iv.subtitle} testID="glance-instance" />}
        </View>
        {fresh && starters?.length ? <StarterGrid starters={starters} connecting={starter.connecting} onStarter={(s) => void starter.run(s)} /> : null}
        {sessions.length ? (
          <>
            <SectionTitle right={<Pressable onPress={() => { tap(); router.navigate("/sessions"); }} hitSlop={12} accessibilityRole="link" accessibilityLabel="All chats" testID="home-all-chats"><Text style={styles.openText} maxFontSizeMultiplier={CHROME_MAX_SCALE}>All chats</Text></Pressable>}>Recent chats</SectionTitle>
            <Card>
              {sessions.slice(0, 3).map((s) => (
                <Row key={s.id} glyph={s.source === "voice" ? "mic" : "bubble"} title={s.title || "Untitled chat"} subtitle={typeof s.preview === "string" ? plainPreview(s.preview).slice(0, 80) : undefined} onPress={() => router.push(`/session/${s.id}`)} />
              ))}
            </Card>
          </>
        ) : null}
      </ScrollView>

      {/* The composer sits at the bottom, as in a chat. At rest it is the ask bar (tap to type, hold the mic to talk). */}
      <View style={{ paddingHorizontal: space(3), paddingTop: space(1), paddingBottom: kbUp && Platform.OS === "ios" ? space(2) : Math.max(insets.bottom, space(2)) + space(1) }}>
        {!typing && !chat.streaming ? (
          <Animated.View entering={motion(FadeIn.duration(DURATION.base))}>
            <View style={[styles.ask, listening && (depth.e2 as object)]}>
              <Pressable style={styles.askText} onPress={openTyping} testID="home-ask" accessibilityRole="button" accessibilityLabel="Ask Vixi anything">
                <Text style={{ color: listening ? colors.text : colors.textFaint, fontSize: size.input, fontFamily: font.text }} numberOfLines={1} accessible={false} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{listening ? (partial || "Listening…") : "Ask Vixi anything"}</Text>
              </Pressable>
              {Platform.OS !== "web" ? <IconButton icon="scan-outline" label="Scan a page or QR code" size={32} onPress={() => { speakRef.current?.stop(); router.push("/scan"); }} testID="home-scan" /> : null}
              <Pressable onPressIn={screenReader ? undefined : startListening} onPressOut={screenReader ? undefined : stopListening}
                onPress={screenReader ? () => { if (listening) stopListening(); else startListening(); } : undefined}
                hitSlop={8} testID="home-mic" accessibilityRole="button" accessibilityLabel={screenReader ? (listening ? "Stop talking" : "Talk to Vixi") : "Hold to talk"}
                accessibilityHint={screenReader ? undefined : "Press and hold, speak, then let go to send."} accessibilityState={{ selected: listening }}
                style={({ pressed }) => [styles.mic, (pressed || listening) && { transform: [{ scale: 0.92 }] }]}>
                <Glyph name="mic" size={18} color={colors.accentText} stroke={2} />
              </Pressable>
            </View>
          </Animated.View>
        ) : (
          <Animated.View entering={motion(FadeIn.duration(DURATION.base))}>
            <OfflineBar online={chat.online} waiting={chat.queued.filter((e) => e.state !== "failed").length} />
            <SteerQueue items={chat.steers.filter((x) => x.state !== "delivered")} streaming={chat.streaming} editing={chat.editingSteer} onEdit={chat.editSteer} onSave={chat.saveSteer} onCancelEdit={chat.cancelEditSteer} onRemove={chat.removeSteer} onSendNow={chat.steerNow} />
            <Composer draftKey={chat.sessionId} key={draft?.n ?? 0} initialText={draft?.text} openAttach={draft?.attach} accessory={<StudyBar state={study.state} onChange={study.setMode} />} extras={scanExtras} autoFocus={typing && !chat.streaming && !draft?.attach} streaming={chat.streaming} onStop={chat.stop} testID="home-composer"
              onSend={(t, f) => { voiceTurn.current = false; setHint(null); void chat.send(t, f, study.metadata); }} />
          </Animated.View>
        )}
      </View>
    </KeyboardAvoid>
  );
}

/** E2E-only: feeds a transcript through the exact voice pipeline (emulators have no microphone). */
function VoiceInject({ onTranscript }: { onTranscript: (t: string) => void }) {
  const [t, setT] = useState("");
  return (
    <View style={{ flexDirection: "row", gap: 8, marginTop: space(3) }}>
      <TextInput testID="voice-inject" value={t} onChangeText={setT} placeholder="(e2e) voice transcript" placeholderTextColor={colors.textFaint} style={styles.inject} />
      <Pressable testID="voice-inject-send" onPress={() => { onTranscript(t); setT(""); }} style={[styles.inject, { flex: 0, paddingHorizontal: 12, justifyContent: "center" }]}>
        <Ionicons name="mic" size={16} color={colors.text} />
      </Pressable>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  greeting: { ...type.title2, marginTop: space(2), textAlign: "center" },
  sub: { fontSize: size.ui, lineHeight: 20, color: colors.textDim, fontFamily: font.text, marginTop: space(1), textAlign: "center", minHeight: 20 },
  // The ask bar is the composer at rest: the same paper card (24 px corners, hairline + soft shadow).
  ask: { flexDirection: "row", alignItems: "center", minHeight: 56, borderRadius: radius.composer, backgroundColor: isDark ? colors.surface2 : colors.float, paddingLeft: space(4), paddingRight: space(3), gap: space(1), ...(depth.e1 as object) },
  askText: { flex: 1, alignSelf: "stretch", justifyContent: "center" },
  mic: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center", marginLeft: space(1) },
  karaoke: { fontSize: size.h3, lineHeight: 30, color: colors.textFaint, fontFamily: font.text },
  wordOn: { color: colors.text, backgroundColor: colors.accentSoft, borderRadius: 4 },
  wordPast: { color: colors.textDim },
  answer: { marginTop: space(4), padding: space(4), borderRadius: radius.lg, backgroundColor: colors.surface, ...(depth.e1 as object) },
  answerHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(3), minHeight: 32, marginBottom: space(1) },
  openRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 32 },
  openText: { color: colors.accentStrong, fontWeight: weight.semibold, fontSize: size.label, fontFamily: font.text },
  inject: { flex: 1, height: 40, borderRadius: radius.md, backgroundColor: colors.surface, color: colors.text, paddingHorizontal: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.hairline },
}));
