// The composer, the same structure as the web one (packages/ui chat/composer.tsx; docs/design/SYSTEM.md "Composer"):
// one paper card (24 px corners, hairline + soft shadow), the text on top, and one bar underneath: + (attach sheet:
// files, photos, camera, scan), the option chips (approvals, model with "Think longer" in its sheet), then dictate and
// the 32 px ink send circle, which never moves and turns into Stop while Vixi works. Attachments upload right away
// with progress, as chips above the text. Sends the uploaded file ids with the message.
import { Ionicons } from "@expo/vector-icons";
import { formatBytes } from "@hermes/client";
import { useRouter } from "expo-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Image, Keyboard, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { Easing, FadeIn, FadeOut, LinearTransition, ReduceMotion, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { AccessOffError, pickFiles, pickPhotos, takePhoto } from "@/lib/attachments";
import { canSend, finishing, mismatchText, uploadPct, type Attachment } from "@/lib/files";
import { useAttachments, type PickedFile } from "@/lib/useAttachments";
import { DURATION, easeOut, motion, REDUCED_MOTION, SPRING } from "@/lib/motion";
import { hasPrefill, subscribePrefill, takePrefill } from "@/lib/composerPrefill";
import type { Suggestion } from "@/lib/scan";
import { takeScanDraft, useHasScanDraft } from "@/lib/scanDraft";
import { draftKey } from "@/lib/trust/outbox";
import { readDraft, readDraftFiles, writeDraft } from "@/lib/trust/outboxStore";
import { thinkingPref } from "@/lib/thinkingPref";
import { dt } from "@/lib/dictationStrings";
import { hintText, useDictation } from "@/lib/useDictation";
import type { SentFile } from "@/lib/useChat";
import { colors, depth, font, isDark, radius, size, space, themed, weight } from "@/theme";
import { Chip, FilterChip, haptic, IconButton, Sheet, SheetOption, tap, type IconName } from "../ui";
import { fileIcon } from "./FileCard";
import { sendMode, useStopHold } from "./stopHold";

export function Composer({ onSend, onStop, streaming, placeholder = "Ask Vixi anything", autoFocus, testID = "composer", sessionId = null, attach = true, left, accessory, extras, initialText, openAttach, draftKey: draftFor, onFocusChange }: {
  /** While `streaming`, a send is queued for when Vixi is done (Send now on the row steers it in); files wait until Vixi is done. */
  onSend: (text: string, files?: SentFile[]) => void; onStop: () => void; streaming: boolean; placeholder?: string; autoFocus?: boolean; testID?: string;
  sessionId?: string | null; attach?: boolean;
  /** Keep what you type here until you send it (per chat; null = the new-chat screen). Leave undefined to not keep drafts. */
  draftKey?: string | null;
  /** Extra controls in the bottom row (the approval-mode pill). */
  left?: ReactNode;
  /** Shown above the input box (the study-mode chip). */
  accessory?: ReactNode;
  /** Extra rows in the attach sheet (Scan code from laptop). */
  extras?: Array<{ id: string; label: string; icon: IconName; onPress: () => void }>;
  /** Pre-filled text (an "Ask Vixi" deep link); the person still taps send. */
  initialText?: string;
  /** Open the attach sheet on mount (a "Summarize a file" starter: the text waits for the file). */
  openAttach?: boolean;
  /** The input gained / lost the keyboard (the session screen hides the browser dock while typing). */
  onFocusChange?: (focused: boolean) => void;
}) {
  const [text, setText] = useState(initialText ?? "");
  const [focus, setFocus] = useState(false);
  const [sheet, setSheet] = useState(!!openAttach && attach);
  const files = useAttachments(sessionId);
  // "Summarize a file" starter: its text only makes sense with a file, so closing the sheet or the picker without one
  // takes the text back out (unless the person already changed it).
  const starterText = useRef(openAttach && attach ? initialText ?? null : null);
  const dropStarter = () => {
    const want = starterText.current;
    starterText.current = null;
    if (want && !files.items.length) setText((cur) => (cur === want ? "" : cur));
  };
  const router = useRouter();
  // Scan to action: pages (and a starting prompt + suggestion chips) handed over by the scanner screen.
  const [suggest, setSuggest] = useState<Suggestion[]>([]);
  const scanned = useHasScanDraft();
  useEffect(() => {
    if (!scanned) return;
    const d = takeScanDraft();
    if (!d) return;
    if (d.files.length) files.add(d.files);
    if (d.text) setText(d.text);
    setSuggest(d.suggestions);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanned]);
  // Unsent text survives leaving the chat, the app closing and a crash: restored on open, saved shortly after typing stops.
  const keep = draftFor !== undefined;
  const key = draftKey(draftFor);
  const touched = useRef(false);
  // Uploaded attachments are part of the draft too (Back pops this screen; the chips come back with the text).
  const doneFiles = useMemo(() => files.items.filter((a) => a.status === "done" && a.info).map((a) => { const { local: _l, ...f } = a.info!; return f; }), [files.items]);
  const doneSig = doneFiles.map((f) => f.id).join(",");
  const lastSig = useRef(doneSig);
  const restoredSig = useRef<string | null>(null);
  useEffect(() => {
    if (doneSig === lastSig.current) return;
    lastSig.current = doneSig;
    if (doneSig !== restoredSig.current) touched.current = true; // the user added or removed a file (not the restore itself)
  }, [doneSig]);
  const current = useRef(files.items);
  current.current = files.items;
  const latest = useRef({ key, text: "", files: doneFiles });
  latest.current = { key, text, files: doneFiles };
  useEffect(() => {
    if (!keep) return;
    touched.current = false;
    let alive = true;
    void Promise.all([readDraft(key), readDraftFiles(key)]).then(([d, saved]) => {
      if (!alive || touched.current) return;
      if (d && !initialText) setText(d);
      if (saved.length && !current.current.length) { restoredSig.current = saved.map((f) => f.id).join(","); files.addUploaded(saved.map((f) => ({ hasThumb: false, direction: "in", path: "", createdAt: "", ...f }))); }
    });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keep, key]);
  useEffect(() => {
    if (!keep || !touched.current) return;
    const t = setTimeout(() => writeDraft(key, text, doneFiles), 400);
    return () => clearTimeout(t);
  }, [keep, key, text, doneFiles]);
  useEffect(() => () => { if (keep && touched.current) writeDraft(latest.current.key, latest.current.text, latest.current.files); }, [keep]);
  // "Edit" on an unsent message: its text and attachments come back here (appended to anything already typed). A
  // suggestion (a set card's "Turn into" chip) replaces the previous suggestion while it is still unedited.
  const suggested = useRef<string | null>(null);
  useEffect(() => {
    const apply = () => {
      if (!hasPrefill(draftFor ?? sessionId)) return;
      const p = takePrefill(draftFor ?? sessionId);
      if (!p) return;
      touched.current = true;
      const prev = suggested.current; // read now: the updater below runs later
      suggested.current = p.suggestion ? p.text : null;
      if (p.text) setText((cur) => (!cur.trim() || (p.suggestion && cur === prev) ? p.text : `${cur}\n${p.text}`));
      if (p.files.length) files.addUploaded(p.files);
    };
    apply();
    return subscribePrefill(apply);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftFor, sessionId]);
  const textRef = useRef("");
  textRef.current = text;
  const thinkOn = thinkingPref.use();
  const dict = useDictation(() => textRef.current, setText);
  const can = canSend(text, files.items, false);
  // While Vixi works, typing turns Stop into Send: the text goes to the running turn.
  const steering = streaming && text.trim() !== "";
  // S6: right after a send the circle stays Send (inert) for a moment, so a double tap never stops the turn just sent to.
  const [held, holdStop] = useStopHold();
  const send = () => {
    if (!can) return;
    if (streaming && files.items.length) { Alert.alert("Files can be sent once Vixi is done. Send just the text now, or wait."); return; }
    haptic.send();
    onSend(text, files.take());
    holdStop();
    touched.current = true;
    setText("");
    setSuggest([]);
    if (keep) writeDraft(key, "", []);
    // Make room for the reply: study cards (quiz, graph, deck) are taller than the space above the keyboard.
    Keyboard.dismiss();
  };
  const pick = (fn: () => Promise<PickedFile[]>) => {
    setSheet(false);
    // Let the sheet close before the system picker opens (iOS presents one modal at a time).
    setTimeout(() => {
      fn().then((p) => { if (p.length) { starterText.current = null; files.add(p); } else dropStarter(); })
        .catch((e) => {
          dropStarter();
          Alert.alert("Couldn't attach", e instanceof Error ? e.message : String(e), e instanceof AccessOffError
            ? [{ text: "Not now", style: "cancel" }, { text: "Open Settings", onPress: () => void Linking.openSettings().catch(() => undefined) }] : undefined);
        });
    }, Platform.OS === "ios" ? 380 : 0);
  };
  const act = (fn: () => void) => { setSheet(false); starterText.current = null; setTimeout(fn, Platform.OS === "ios" ? 380 : 0); };
  return (
    <View testID={`${testID}-wrap`}>
      {accessory}
      {suggest.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.suggest} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" style={{ flexGrow: 0 }} testID="scan-suggestions">
          {suggest.map((x) => <FilterChip key={x.id} testID={`suggest-${x.id}`} label={x.label} selected={text === x.prompt} onPress={() => setText(x.prompt)} />)}
        </ScrollView>
      ) : null}
      {/* One paper card: text on top, one bar underneath. Focus never recolours it; the shadow only deepens. */}
      <View style={[styles.box, focus ? (depth.e2 as object) : null]} testID={`${testID}-box`}>
        {files.items.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
            {files.items.map((a) => <AttachmentChip key={a.key} a={a} onRemove={() => files.remove(a.key)} onRetry={() => files.retry(a.key)} />)}
          </ScrollView>
        ) : null}
        <TextInput
          testID={`${testID}-input`}
          value={text}
          onChangeText={(t) => { touched.current = true; setText(t); }}
          placeholder={streaming ? "Add something while Vixi works…" : placeholder}
          placeholderTextColor={colors.textFaint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          multiline
          // react-native-web renders a 2-row textarea by default; the card starts at one line.
          {...(Platform.OS === "web" ? { rows: 1 } : {})}
          autoFocus={autoFocus}
          onFocus={() => { setFocus(true); onFocusChange?.(true); }}
          onBlur={() => { setFocus(false); onFocusChange?.(false); }}
          style={styles.input}
          onSubmitEditing={send}
          submitBehavior={Platform.OS === "web" ? "blurAndSubmit" : "newline"}
          accessibilityLabel="Message"
        />
        <View style={styles.bar}>
          {attach ? <IconButton icon="add" label="Attach" onPress={() => setSheet(true)} size={32} iconSize={22} active={sheet} testID={`${testID}-attach`} /> : null}
          {/* Option chips: approvals and model from the chat screen; where there is no model chip, the thinking switch stands alone. */}
          <View style={styles.options}>
            {left ?? <Chip testID={`${testID}-thinking`} icon={thinkOn ? "bulb" : "bulb-outline"} label="Think longer" on={thinkOn} accessibilityLabel={thinkOn ? "Thinking on" : "Thinking off"} onPress={() => thinkingPref.set(!thinkOn)} />}
          </View>
          {dict.supported ? (
            <Pressable
              testID={`${testID}-mic`}
              accessibilityRole="button"
              accessibilityLabel={dt(dict.listening ? "stopDictation" : "dictate")}
              accessibilityHint={dt(dict.screenReader ? "dictateHintScreenReader" : "dictateHint")}
              accessibilityState={{ busy: dict.mode === "starting" || dict.mode === "importing", selected: dict.listening }}
              onPressIn={dict.startHold}
              onPressOut={dict.endHold}
              onPress={dict.screenReader ? () => void dict.toggle() : undefined}
              hitSlop={6}
              style={({ pressed }) => [styles.mic, dict.listening && { backgroundColor: colors.dangerSoft }, pressed && !dict.listening && { backgroundColor: colors.hover }]}>
              <Ionicons name={dict.listening ? "mic" : "mic-outline"} size={20} color={dict.listening ? colors.dangerText : colors.textDim} />
            </Pressable>
          ) : null}
          <SendButton testID={testID} mode={sendMode(streaming, steering, held)} enabled={can} streaming={streaming} onSend={send} onStop={() => { tap(); onStop(); }} />
        </View>
      </View>
      {dict.listening || dict.mode === "importing" ? (
        <Text style={styles.hint} accessibilityLiveRegion="polite" testID={`${testID}-dictating`}>{dt(dict.mode === "importing" ? "transcribing" : "listening")}</Text>
      ) : dict.hint ? (
        <View style={styles.hintRow} accessibilityLiveRegion="polite">
          <Text style={[styles.hint, { flex: 1, marginTop: 0, paddingHorizontal: 0 }]} testID={`${testID}-dictation-hint`}>{hintText(dict.hint)}</Text>
          {dict.hint.settings ? <Pressable onPress={dict.openSettings} accessibilityRole="button" accessibilityLabel={dt("openSettings")} style={styles.hintBtn} testID={`${testID}-open-settings`}><Text style={styles.hintBtnText}>{dt("settings")}</Text></Pressable> : null}
          <Pressable onPress={dict.dismissHint} accessibilityRole="button" accessibilityLabel={dt("dismiss")} hitSlop={10} style={styles.hintBtn}><Ionicons name="close" size={14} color={colors.textDim} /></Pressable>
        </View>
      ) : null}
      <Sheet open={sheet} onClose={() => { setSheet(false); dropStarter(); }} title="Add to your message" testID="attach-sheet">
        <SheetOption icon="document-outline" label="Files" description="PDFs, documents and other files" onPress={() => pick(pickFiles)} testID="attach-files" />
        <SheetOption icon="images-outline" label="Photos and images" description="From your photo library" onPress={() => pick(pickPhotos)} testID="attach-photos" />
        {Platform.OS !== "web" ? <SheetOption icon="camera-outline" label="Take a photo" description="Use the camera" onPress={() => pick(takePhoto)} testID="attach-camera" /> : null}
        {Platform.OS !== "web" ? <SheetOption icon="scan-outline" label="Scan" description="Pages and QR codes" onPress={() => act(() => router.push("/scan"))} testID="attach-scan" /> : null}
        {dict.memoSupported ? <SheetOption icon="mic-outline" label={dt("attachMemo")} description={dt("attachMemoDesc")} onPress={() => act(() => void dict.importMemo())} testID="attach-memo" /> : null}
        {extras?.map((x) => <SheetOption key={x.id} icon={x.icon} label={x.label} onPress={() => act(x.onPress)} testID={`attach-${x.id}`} />)}
      </Sheet>
    </View>
  );
}

/**
 * The 32 px ink circle on the right of the bar. It never moves: the arrow turns into the stop square while Vixi works
 * (and back to the arrow when you type, to send text to the running turn), with a springy press and a haptic tick.
 */
function SendButton({ testID, mode, enabled, streaming, onSend, onStop }: { testID: string; mode: "send" | "stop"; enabled: boolean; streaming: boolean; onSend: () => void; onStop: () => void }) {
  const stop = mode === "stop";
  const m = useSharedValue(stop ? 1 : 0);
  const press = useSharedValue(1);
  const on = useSharedValue(stop || enabled ? 1 : 0);
  useEffect(() => { m.value = REDUCED_MOTION ? (stop ? 1 : 0) : withSpring(stop ? 1 : 0, SPRING.pop); }, [stop, m]);
  useEffect(() => { on.value = REDUCED_MOTION ? (stop || enabled ? 1 : 0) : withTiming(stop || enabled ? 1 : 0, { duration: DURATION.base, easing: easeOut }); }, [stop, enabled, on]);
  const circle = useAnimatedStyle(() => ({ transform: [{ scale: press.value }] }));
  const fill = useAnimatedStyle(() => ({ opacity: on.value }));
  const arrow = useAnimatedStyle(() => ({ opacity: 1 - Math.min(1, Math.max(0, m.value)), transform: [{ scale: 1 - 0.4 * Math.min(1, Math.max(0, m.value)) }] }));
  const square = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, m.value)), transform: [{ scale: 0.6 + 0.4 * m.value }] }));
  const active = stop || enabled;
  return (
    <Pressable testID={`${testID}-${stop ? "stop" : "send"}`} accessibilityRole="button" accessibilityLabel={stop ? "Stop" : streaming ? "Send to Vixi now" : "Send"} accessibilityState={{ disabled: !active }} disabled={!active} hitSlop={6}
      onPressIn={() => { if (!REDUCED_MOTION) press.value = withTiming(0.9, { duration: DURATION.fast, easing: easeOut }); }}
      onPressOut={() => { if (!REDUCED_MOTION) press.value = withSpring(1, SPRING.pop); }}
      onPress={stop ? onStop : onSend}>
      <Animated.View style={[styles.send, circle]}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.sendFill, fill]} />
        <Animated.View style={[StyleSheet.absoluteFill, styles.center, arrow]}><Ionicons name="arrow-up" size={18} color={active ? colors.accentText : colors.textFaint} /></Animated.View>
        <Animated.View style={[StyleSheet.absoluteFill, styles.center, square]}><View style={styles.stopSquare} /></Animated.View>
      </Animated.View>
    </Pressable>
  );
}

function AttachmentChip({ a, onRemove, onRetry }: { a: Attachment; onRemove: () => void; onRetry: () => void }) {
  const pct = uploadPct(a);
  const done = finishing(a);
  const warn = a.warning ? mismatchText(a.warning) : null;
  // Like the web chip, a real image keeps its thumbnail and gets a corner badge; a file that cannot be drawn
  // (say a text file named .png) falls back to the row chip, which also shows the warning line.
  const [broken, setBroken] = useState(false);
  const img = a.kind === "image" && !!a.uri && a.status !== "error" && !broken;
  const state = a.status === "uploading" ? (done ? "finishing" : `uploading ${pct}%`) : a.status === "error" ? a.error ?? "upload failed" : formatBytes(a.size);
  const meta = a.status === "error" ? a.error ?? "Upload failed" : a.status === "uploading" ? (done ? "Finishing…" : `${pct}%`) : warn ? warn.short : formatBytes(a.size);
  return (
    <Animated.View entering={motion(FadeIn.duration(200))} exiting={motion(FadeOut.duration(150))} layout={motion(LinearTransition.duration(200))}
      style={[styles.chip, img && styles.chipImg, a.status === "error" && { backgroundColor: colors.dangerSoft }]} testID={`attachment-${a.status}`}
      accessibilityLabel={`${a.name}, ${state}${warn ? `. ${warn.text}` : ""}`}>
      {img ? (
        <>
          <Image source={{ uri: a.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setBroken(true)} />
          {warn ? <View style={[styles.warnBadge, styles.warnBadgeImg]} testID="attachment-warning"><Text style={styles.warnBadgeText}>!</Text></View> : null}
        </>
      ) : (
        <>
          <View style={styles.chipIcon}>
            <Ionicons name={fileIcon(a.name, a.mime)} size={16} color={colors.text} />
            {warn ? <View style={styles.warnBadge} testID="attachment-warning"><Text style={styles.warnBadgeText}>!</Text></View> : null}
          </View>
          <View style={{ flexShrink: 1, maxWidth: 140 }}>
            <Text style={styles.chipName} numberOfLines={1} testID="attachment-name">{a.name}</Text>
            <Text style={[styles.chipMeta, a.status === "error" ? { color: colors.dangerText } : warn && a.status === "done" ? styles.chipWarn : null]} numberOfLines={2} testID="attachment-meta">
              {meta}
            </Text>
          </View>
        </>
      )}
      {a.status === "uploading" ? (
        <View style={[styles.progress, img && styles.progressImg]}><SmoothFill pct={done ? 100 : Math.max(6, pct)} finishing={done} /></View>
      ) : null}
      {a.status === "error" ? (
        <Pressable onPress={onRetry} hitSlop={8} style={[styles.x, { right: 26, backgroundColor: colors.danger }]} accessibilityLabel={`Retry ${a.name}`} testID="attachment-retry">
          <Ionicons name="refresh" size={11} color="#FFFFFF" />
        </Pressable>
      ) : null}
      <Pressable onPress={() => { tap(); onRemove(); }} hitSlop={10} style={styles.x} accessibilityLabel={a.status === "uploading" ? `Cancel ${a.name}` : `Remove ${a.name}`} testID="attachment-remove">
        <Ionicons name="close" size={12} color={colors.fillFg} />
      </Pressable>
    </Animated.View>
  );
}

/** The upload bar glides to each acknowledged percentage instead of jumping (UX-DEVB-12 / UX-RC-11); it never runs ahead of the bytes sent. */
function SmoothFill({ pct, finishing: fin }: { pct: number; finishing: boolean }) {
  const w = useSharedValue(pct);
  useEffect(() => { w.value = withTiming(pct, { duration: 700, easing: Easing.out(Easing.quad), reduceMotion: ReduceMotion.System }); }, [pct, w]);
  const style = useAnimatedStyle(() => ({ width: `${w.value}%` }));
  return <Animated.View style={[styles.progressFill, style, fin && styles.progressFinishing]} />;
}

const styles = themed(() => StyleSheet.create({
  hint: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text, marginTop: space(2), paddingHorizontal: space(3) },
  hintRow: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(2), paddingHorizontal: space(3) },
  hintBtn: { minHeight: 32, minWidth: 32, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  hintBtnText: { fontSize: size.label, fontWeight: weight.semibold, color: colors.accentStrong, fontFamily: font.text },
  // The card: paper (a raised neutral in dark), 24 px corners, hairline + soft shadow.
  box: { backgroundColor: isDark ? colors.surface2 : colors.float, borderRadius: radius.composer, padding: space(2), ...(depth.e1 as object) },
  suggest: { gap: space(2), paddingHorizontal: 2, paddingBottom: space(2) },
  chips: { gap: space(2), paddingHorizontal: space(1), paddingTop: space(1), paddingBottom: space(1) },
  input: { ...(Platform.OS === "ios" ? { alignSelf: "stretch" as const } : { flex: 1 }), color: colors.text, fontSize: size.input, lineHeight: 22, maxHeight: 22 * 6 + 16, minHeight: 44, paddingHorizontal: space(2), paddingTop: Platform.OS === "ios" ? 10 : 9, paddingBottom: 8, fontFamily: font.text, ...(Platform.OS === "web" ? { outlineStyle: "none" } as object : {}) },
  bar: { flexDirection: "row", alignItems: "center", gap: space(1), minHeight: 36 },
  options: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 2 },
  mic: { width: 32, height: 32, borderRadius: radius.full, alignItems: "center", justifyContent: "center", marginRight: space(1) },
  send: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.hover, overflow: "hidden" },
  sendFill: { backgroundColor: colors.accent, borderRadius: 16 },
  center: { alignItems: "center", justifyContent: "center" },
  stopSquare: { width: 11, height: 11, borderRadius: 3, backgroundColor: colors.accentText },
  // Attachment chips above the text
  chip: { flexDirection: "row", alignItems: "center", gap: space(2), height: 52, paddingLeft: space(2), paddingRight: 30, borderRadius: radius.field, backgroundColor: colors.hover, overflow: "hidden" },
  chipImg: { width: 52, paddingLeft: 0, paddingRight: 0 },
  chipIcon: { width: 36, height: 36, borderRadius: radius.sm, backgroundColor: isDark ? colors.surface3 : colors.float, alignItems: "center", justifyContent: "center" },
  chipName: { fontSize: size.label, fontWeight: weight.semibold, color: colors.text, fontFamily: font.text },
  chipMeta: { fontSize: size.caption, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  chipWarn: { color: colors.warnText, fontWeight: weight.semibold },
  warnBadge: { position: "absolute", top: -4, right: -4, width: 16, height: 16, borderRadius: 8, backgroundColor: colors.warning, alignItems: "center", justifyContent: "center", borderWidth: 1.5, borderColor: colors.bg },
  warnBadgeImg: { top: 3, right: undefined, left: 3 },
  warnBadgeText: { color: "#0B0B10", fontSize: 12, fontWeight: weight.bold, lineHeight: 13, fontFamily: font.text },
  progressFinishing: { opacity: 0.55 },
  progress: { position: "absolute", left: 8, right: 8, bottom: 5, height: 3, borderRadius: 2, backgroundColor: colors.pressed, overflow: "hidden" },
  progressImg: { left: 6, right: 6, backgroundColor: "rgba(255,255,255,0.5)" },
  progressFill: { height: 3, borderRadius: 2, backgroundColor: colors.accent },
  x: { position: "absolute", top: 4, right: 4, width: 18, height: 18, borderRadius: 9, backgroundColor: colors.fill, alignItems: "center", justifyContent: "center", opacity: 0.85 },
}));
