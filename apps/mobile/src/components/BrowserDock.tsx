// The docked live browser (docs/BROWSER-VIEW.md): a tab strip over the front tab's picture with Vixi's cursor. It sits
// between the conversation and the composer (never a modal), so the chat keeps its space. The user can tap, drag to
// scroll and type in any tab Vixi is not acting in; a tab Vixi handed over shows what to do and a Done button.
import { Ionicons } from "@expo/vector-icons";
import { cursorAction, cursorFor, tabStatus, userCanDrive, type DockTab } from "@hermes/client";
import { BROWSER_BUSY_CODE, type BrowserFrame, type BrowserInput, type BrowserView } from "@hermes/protocol";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { classifyGesture, hostOf, SCROLL_EVERY_MS, scrollInput, tapInput, typedInputs } from "@/lib/browserPane";
import { hermes } from "@/lib/hermes";
import { borderW, colors, font, height as h, radius, size, space, themed, type, weight } from "@/theme";
import { BrowserCursor } from "./BrowserCursor";
import { CHROME_MAX_SCALE, Dot, hitSlopFor, IconButton, Pill, Press, tap, styles as ui } from "./ui";

export interface BrowserDockProps {
  view: BrowserView; frames: Record<string, BrowserFrame>; tabs: DockTab[]; front: DockTab | null; streaming: boolean;
  /** A cloud browser step is running but its tab has not arrived yet. */
  starting?: boolean;
  onPick: (id: string) => void; onDismiss: (t: DockTab) => void; onCollapse: () => void; onDone: (t: DockTab) => void;
  /** Kept mounted (so the stream and pictures keep flowing) but not shown, e.g. while the keyboard is up. */
  hidden?: boolean;
}

export function BrowserDock({ view, frames, tabs, front, streaming, starting, onPick, onDismiss, onCollapse, onDone, hidden }: BrowserDockProps) {
  const { height } = useWindowDimensions();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!streaming && !tabs.some((t) => t.loading)) return;
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, [streaming, tabs]);

  return (
    <View style={[styles.dock, { height: Math.max(260, Math.round(height * 0.44)) }, hidden && { display: "none" }]} testID="browser-dock">
      <View style={styles.strip}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ gap: space(1), alignItems: "center" }} accessibilityRole="tablist">
          {tabs.map((t) => <TabChip key={t.id} tab={t} selected={t.id === front?.id} streaming={streaming} onPick={() => onPick(t.id)} onDismiss={() => onDismiss(t)} />)}
        </ScrollView>
        <IconButton icon="chevron-down" size={32} onPress={onCollapse} label="Hide browser" testID="browser-collapse" />
      </View>
      {front ? (
        <Viewport key={front.id} tab={front} frame={frames[front.id]} view={view} streaming={streaming} now={now} onDone={() => onDone(front)} />
      ) : (
        starting ? (
          <View style={styles.starting} testID="browser-starting">
            <ActivityIndicator color={colors.textDim} />
            <Text style={type.small}>Starting Vixi’s browser…</Text>
          </View>
        ) : <Text style={[type.small, styles.empty]} testID="browser-empty">The browser isn’t open right now.</Text>
      )}
    </View>
  );
}

function TabChip({ tab, selected, streaming, onPick, onDismiss }: { tab: DockTab; selected: boolean; streaming: boolean; onPick: () => void; onDismiss: () => void }) {
  const status = tabStatus(tab, streaming);
  return (
    <View style={[styles.chip, selected && styles.chipOn]} testID="browser-tab" accessibilityLabel={`${tab.title || hostOf(tab.url)}, ${status}`}>
      <Pressable onPress={() => { tap(); onPick(); }} accessibilityRole="tab" accessibilityState={{ selected }} style={styles.chipMain}>
        {status === "working" ? <ActivityIndicator size="small" color={colors.textDim} style={{ transform: [{ scale: 0.6 }], width: 16, height: 16 }} />
          : status === "waiting" ? <View style={styles.dotSlot}><Dot tone="warn" size={8} /></View>
          : <Ionicons name="globe-outline" size={16} color={colors.textDim} style={status === "closed" ? { opacity: 0.5 } : undefined} />}
        <Text style={[ui.chipText, { color: selected ? colors.text : colors.textDim }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{tab.title || hostOf(tab.url)}</Text>
      </Pressable>
      <Pressable onPress={onDismiss} hitSlop={{ top: 10, bottom: 10, right: 6 }} accessibilityRole="button" accessibilityLabel={`Close ${tab.title || hostOf(tab.url)}`} style={styles.chipX}>
        <Ionicons name="close" size={14} color={colors.textDim} />
      </Pressable>
    </View>
  );
}

/** The largest frame of this aspect ratio that fits the space the dock has left. */
function fit(ratio: number, stage: { width: number; height: number }) {
  const width = Math.max(0, Math.min(stage.width, stage.height * ratio));
  return { width, height: width / ratio };
}

function Viewport({ tab, frame, view, streaming, now, onDone }: { tab: DockTab; frame: BrowserFrame | undefined; view: BrowserView; streaming: boolean; now: number; onDone: () => void }) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const [typed, setTyped] = useState("");
  const status = tabStatus(tab, streaming);
  const pointer = cursorFor(view, tab, streaming, now);
  const drive = userCanDrive(tab);
  const handoff = tab.handoff;

  // PanResponder callbacks outlive renders: they read the latest values through a ref.
  const live = useRef({ tab, frame, box, drive });
  live.current = { tab, frame, box, drive };
  const gesture = useRef({ x: 0, y: 0, lastY: 0, lastX: 0, sentAt: 0 });

  // The instance may refuse an input that raced the agent's next action; the view event frees the tab again, so stay quiet.
  const send = (input: BrowserInput | null) => {
    if (!input) return;
    hermes.browserInput(input).catch((e) => { if ((e as { code?: string }).code !== BROWSER_BUSY_CODE) Alert.alert("Browser", e instanceof Error ? e.message : String(e)); });
  };

  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => live.current.drive && !!live.current.frame,
    onMoveShouldSetPanResponder: () => live.current.drive && !!live.current.frame,
    onPanResponderGrant: (e) => {
      const { locationX: x, locationY: y } = e.nativeEvent;
      gesture.current = { x, y, lastY: 0, lastX: 0, sentAt: 0 };
    },
    onPanResponderMove: (_e, g) => {
      const c = live.current, s = gesture.current;
      if (!c.frame || classifyGesture(g.dx, g.dy) === "tap" || Date.now() - s.sentAt < SCROLL_EVERY_MS) return;
      const drag = { dx: g.dx - s.lastX, dy: g.dy - s.lastY };
      s.lastX = g.dx; s.lastY = g.dy; s.sentAt = Date.now();
      send(scrollInput(c.tab.id, { x: s.x, y: s.y }, c.box, c.frame, drag));
    },
    onPanResponderRelease: (_e, g) => {
      const c = live.current, s = gesture.current;
      if (!c.frame || !c.drive) return;
      if (classifyGesture(g.dx, g.dy) === "tap") { tap(); send(tapInput(c.tab.id, { x: s.x, y: s.y }, c.box, c.frame)); }
      else send(scrollInput(c.tab.id, { x: s.x, y: s.y }, c.box, c.frame, { dx: g.dx - s.lastX, dy: g.dy - s.lastY }));
    },
  })).current;

  const onType = (next: string) => {
    for (const i of typedInputs(tab.id, typed, next)) send(i);
    setTyped(next);
  };
  const submit = () => { send({ tab: tab.id, type: "key", key: "Enter" }); setTyped(""); };

  return (
    <View style={{ flex: 1 }} testID="browser-viewport" accessibilityLabel={tab.title || hostOf(tab.url)}>
      <View style={styles.urlRow}>
        <Ionicons name="lock-closed" size={12} color={colors.textFaint} />
        <Text style={styles.url} numberOfLines={1} testID="browser-url">{tab.url}</Text>
        {status === "closed" ? <Pill label="Closed" testID="browser-closed" /> : null}
        {status === "finished" ? <Pill label="Yours to use" testID="browser-finished" /> : null}
        {tab.busy ? <Pill tone="busy" label="Vixi is working here" testID="browser-busy" /> : null}
      </View>
      {!drive && status === "working" ? <Text style={styles.hint} testID="browser-hint">Vixi is working here. You can take over when it pauses.</Text> : null}
      {handoff ? (
        <View style={styles.handoff} testID="browser-handoff">
          <View style={{ flex: 1, minWidth: 0, gap: space(1) }}>
            <Pill tone="warn" label="Vixi needs you" />
            <Text style={[type.small, { color: colors.text }]}>{handoff.message}</Text>
          </View>
          {/* The primary Button look; drawn here because its spoken label differs from its title. */}
          <Press onPress={onDone} testID="browser-done" accessibilityLabel="Done with the page" hitSlop={hitSlopFor(h.chip)} style={[ui.btn, ui.btnSm, { backgroundColor: colors.fill }]}>
            <Text style={[ui.btnText, { fontSize: size.label, color: colors.fillFg }]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>Done</Text>
          </Press>
        </View>
      ) : null}
      <View style={styles.stage} onLayout={(e) => setStage({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
        <View
          {...(drive ? pan.panHandlers : {})}
          onLayout={(e) => setBox({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
          style={[styles.frame, fit(frame ? frame.w / frame.h : 16 / 10, stage), handoff && styles.frameHandoff, status === "closed" && { opacity: 0.55 }]}
          testID="browser-frame" accessibilityLabel={drive ? "Browser page. Tap and drag to use it." : "Browser page"}>
          {frame ? (
            <Image source={{ uri: `data:image/jpeg;base64,${frame.data}` }} style={StyleSheet.absoluteFill} resizeMode="stretch" pointerEvents="none" fadeDuration={0} />
          ) : (
            <View style={styles.waiting} pointerEvents="none">
              {status === "finished" || status === "closed" ? <Text style={type.small}>No picture</Text> : <ActivityIndicator color={colors.textDim} />}
            </View>
          )}
          {pointer && box.width > 0 ? (
            <BrowserCursor pointer={pointer} events={view.pointerEvents.filter((p) => p.tab === tab.id && p.source === "agent")} action={cursorAction(pointer, tab)} size={box} />
          ) : null}
        </View>
      </View>
      {drive ? (
        <View style={styles.typeRow}>
          <TextInput value={typed} onChangeText={onType} onSubmitEditing={submit} blurOnSubmit={false} returnKeyType="go" autoCapitalize="none" autoCorrect={false}
            placeholder="Type into the page…" placeholderTextColor={colors.placeholder} selectionColor={colors.accent} style={styles.typeInput} testID="browser-type" />
          <IconButton icon="backspace-outline" size={36} bg={colors.hover} onPress={() => send({ tab: tab.id, type: "key", key: "Backspace" })} label="Backspace" />
          <IconButton icon="return-down-back" size={36} bg={colors.hover} onPress={submit} label="Enter" testID="browser-enter" />
        </View>
      ) : null}
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  dock: { maxHeight: "55%", borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, backgroundColor: colors.paper, paddingHorizontal: space(3), paddingTop: space(2), paddingBottom: space(2) },
  strip: { flexDirection: "row", alignItems: "center", gap: space(1), height: h.md },
  // A tab: the Chip look (32 high, 8 px corners), soft fill when it is the front tab.
  chip: { flexDirection: "row", alignItems: "center", height: h.chip, maxWidth: 180, borderRadius: radius.sm, paddingLeft: 10, paddingRight: space(1) },
  chipOn: { backgroundColor: colors.hover },
  chipMain: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, height: h.chip },
  chipX: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  dotSlot: { width: 16, height: 16, alignItems: "center", justifyContent: "center" },
  urlRow: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(1), paddingLeft: 10, paddingRight: space(1), minHeight: h.md, borderRadius: radius.md, backgroundColor: colors.hover },
  url: { flex: 1, color: colors.textDim, fontSize: size.label, fontFamily: font.text },
  handoff: { flexDirection: "row", alignItems: "center", gap: space(3), marginTop: space(2), padding: space(3), borderRadius: radius.field, backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.hairline },
  stage: { flex: 1, marginTop: space(2), alignItems: "center", justifyContent: "center", minHeight: 0 },
  frame: { borderRadius: radius.field, borderWidth: borderW, borderColor: colors.hairline, backgroundColor: colors.surface2, overflow: "hidden" },
  // The page is waiting for the user: the one place the frame is outlined in amber.
  frameHandoff: { borderColor: colors.warning, borderWidth: 2 },
  waiting: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  starting: { flex: 1, alignItems: "center", justifyContent: "center", gap: space(2) },
  hint: { color: colors.textDim, fontSize: size.caption, lineHeight: 16, fontFamily: font.text, marginTop: space(1), paddingHorizontal: space(2) },
  empty: { textAlign: "center", marginTop: space(8) },
  typeRow: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(2) },
  // The search-field look: soft fill, no border, 16 px text.
  typeInput: { flex: 1, height: h.md, paddingHorizontal: space(3), borderRadius: radius.md, backgroundColor: colors.hover, color: colors.text, fontSize: size.input, fontFamily: font.text, fontWeight: weight.regular, ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null) },
}));
