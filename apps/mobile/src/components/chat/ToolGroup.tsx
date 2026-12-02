// A group of tool calls in an answer: ONE quiet line. While Vixi works it is the current step (neutral tile, muted
// words, a small spinner; earlier steps wait behind a "+N" on the same line). When the group is finished and something
// came after it (more text, a card, the end of the turn) it folds into "N steps" with a chevron; a tap eases the rows
// open. Everything is neutral: a muted check when a step is done, colour only when one failed. Tapping a step opens
// its detail below (terminal, search results, memory, message, JSON); a browser step opens the browser view.
import { isPlanCall } from "./PlanCard";
import {
  browserFrames, browserLabel, describeTool, formatDuration, hostOf, isBrowserTool, searchResults, terminalOutput,
  type BrowserFrame, type ToolCall,
} from "@hermes/client";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import * as Clipboard from "expo-clipboard";
import { useFileImage, useResolvedShots } from "../../lib/fileSource";
import { useFileMeta } from "@/components/Files";
import { ImageViewer } from "./FileCard";
import { memo, type ReactNode, useEffect, useMemo, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { cancelAnimation, Easing, FadeIn, runOnJS, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import Svg, { Circle, Path } from "react-native-svg";
import { DURATION, easeIn, easeOut, motion, REDUCED_MOTION } from "@/lib/motion";
import { borderW, colors, font, height, radius, size, space, themed, weight } from "@/theme";
import { Glyph, GlyphTile, toolGlyph } from "../Glyph";
import { CheckMark, Dot, hitSlopFor, Press, tap } from "../ui";
import { fade, pop } from "./anim";
import { isScheduleCreate, NotifyChip } from "./NotifyChip";
import { Shot } from "./Shot";
import { PublicLinkRow } from "../FileLinks";
import { TimeCards } from "./time/TimeCards";
import { IntegrationCards } from "../integrations/IntegrationCards";
import { publicLinkOf } from "@/lib/files";
import { useScreenFocused } from "@/lib/screenFocus";

const visibleCalls = (calls: ToolCall[]) => calls.filter((c) => !isPlanCall(c) && !describeTool(c.name, c.args, c.preview).quiet);
const durOf = (c: ToolCall) => (c.startedAt && c.endedAt ? c.endedAt - c.startedAt : null);
/** The demo kit's spinner: a faint ring with a turning arc. */
export function Spinner({ size = 12, color = colors.textDim }: { size?: number; color?: string }) {
  const r = useSharedValue(0);
  const on = useScreenFocused();
  useEffect(() => {
    if (REDUCED_MOTION || !on) return;
    r.value = withRepeat(withTiming(1, { duration: 800, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(r);
  }, [r, on]);
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${r.value * 360}deg` }] }));
  return (
    <Animated.View style={[{ width: size, height: size }, spin]}>
      <Svg width={size} height={size} viewBox="0 0 16 16">
        <Circle cx="8" cy="8" r="6" fill="none" stroke={color} strokeOpacity={0.22} strokeWidth={2} />
        <Path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" />
      </Svg>
    </Animated.View>
  );
}

/** "Looked at photo.png": a stored file shows by name ("a file" until its metadata arrives), never as its id. */
function useStepLabel(c: ToolCall) {
  // share_file public: true whose link failed still shared the file: say "Shared a file", not "Made a public link".
  const linkFailed = c.name === "share_file" && !!(c.result?.json as { link_error?: unknown } | undefined)?.link_error;
  const d = describeTool(c.name, linkFailed ? { ...c.args, public: false } : c.args, c.preview);
  const { info } = useFileMeta(d.fileId ?? null);
  const verb = c.status === "running" ? d.running : d.done;
  // A command, code or script is not a label: "Ran a command"; the raw text lives in the expanded block.
  const target = d.category === "terminal" || d.category === "code" ? undefined : info?.name ?? d.target;
  return target ? `${verb} ${target}` : verb;
}

/** What a finished memory write saved ("Remembered …"), or null for any other step. */
export function rememberedText(c: ToolCall): string | null {
  if (c.status !== "done" || describeTool(c.name, c.args, c.preview).category !== "memory") return null;
  const action = typeof c.args?.action === "string" ? c.args.action : "";
  const content = typeof c.args?.content === "string" ? c.args.content.trim() : "";
  return (action === "add" || action === "replace") && content ? content : null;
}

/** Steps are neutral: muted words, the tile's glyph a shade stronger. Only a failure is coloured. */
const failedOf = (c: ToolCall) => c.status === "failed" && !c.stopped;

/** One step: tool tile, words, then a spinner while it runs, a muted check once done, a red cross if it failed. `open` = its detail is showing below. */
export function StepRow({ c, open, onPress, right, answered }: { c: ToolCall; open?: boolean; onPress?: () => void; /** shown at the end of the line (the "+N earlier" toggle) */ right?: ReactNode;
  /** S2: how the approval card for this command was answered ("Allowed once"), folded into the row as a quiet status. */ answered?: string }) {
  const running = c.status === "running";
  const failed = c.status === "failed";
  const bad = failedOf(c);
  const label = useStepLabel(c);
  const icon = toolGlyph(describeTool(c.name, c.args, c.preview).icon);
  return (
    <Animated.View entering={pop()}>
      <View style={styles.line}>
        <Pressable onPress={onPress ? () => { tap(); onPress(); } : undefined} disabled={!onPress} hitSlop={{ top: 4, bottom: 4 }}
          style={({ pressed }) => [styles.row, (open || pressed) && styles.rowOpen]}
          accessibilityRole="button" accessibilityState={{ expanded: !!open, busy: running }}
          accessibilityLabel={`${label}${answered ? `, ${answered}` : ""}${c.stopped ? ", stopped" : failed ? ", failed" : running ? "" : ", done"}`} testID={c.stopped ? "step-stopped" : `step-${c.status}`}>
          <GlyphTile name={icon} size={24} color={bad ? colors.dangerText : colors.textDim} />
          <Text style={[styles.rowText, bad && { color: colors.dangerText }]} numberOfLines={1}>{label}</Text>
          {c.name === "computer_use" && c.result?.screenshotFile ? <StepShot id={c.result.screenshotFile} /> : null}
          {answered && !running ? <Text style={styles.answered} numberOfLines={1} maxFontSizeMultiplier={1.4} testID="step-approval">{answered}</Text> : null}
          {running ? <Spinner size={12} /> : <Glyph name={failed ? "x" : "check"} size={14} color={bad ? colors.dangerText : colors.placeholder} stroke={2.2} />}
        </Pressable>
        {right}
      </View>
      {running && c.progress ? <StepProgress percent={c.progress.percent} message={c.progress.message} /> : null}
    </Animated.View>
  );
}

/** A running step's live progress (`tool.progress`): a thin bar with "42%" when the tool reports a percent, its status line under it. */
function StepProgress({ percent, message }: { percent: number | null; message: string | null }) {
  return (
    <View style={styles.progress} accessibilityLiveRegion="polite">
      {percent !== null ? (
        <View style={styles.progressLine} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: percent }}>
          <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${percent}%` }]} /></View>
          <Text style={styles.progressPct}>{`${percent}%`}</Text>
        </View>
      ) : null}
      {message ? <Text style={styles.progressMsg} numberOfLines={1}>{message}</Text> : null}
    </View>
  );
}
/** Older name, kept for callers. */
export const StepPill = StepRow;

/** A computer step's screenshot as a tiny landscape thumbnail in its row (the window after the step). */
function StepShot({ id }: { id: string }) {
  const src = useFileImage(id, true);
  if (!src) return null;
  return <Image source={src} style={styles.stepShot} resizeMode="cover" accessibilityIgnoresInvertColors testID="computer-shot-thumb" />;
}

/** A computer step's detail: the window after the step, in the same card as the browser view. Tap: full screen. */
function ComputerShot({ id, where }: { id: string; where: string }) {
  const src = useFileImage(id, false);
  const [view, setView] = useState(false);
  return (
    <>
      <Press onPress={() => setView(true)} disabled={!src} style={styles.mini} accessibilityLabel="Your computer after this step" accessibilityHint="Opens the screenshot" testID="computer-shot">
        <View style={styles.miniBar}>
          <Ionicons name="laptop-outline" size={12} color={colors.textDim} />
          <Text style={styles.miniLabel} numberOfLines={1}>{where}</Text>
        </View>
        <View style={styles.miniView}>
          {src ? <Image source={src} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityIgnoresInvertColors /> : <PageSkeleton />}
        </View>
        <View style={styles.miniFoot}>
          <Text style={styles.miniOpen}>Your computer after this step</Text>
          <Ionicons name="expand-outline" size={14} color={colors.textDim} />
        </View>
      </Press>
      <ImageViewer src={view ? src : null} onClose={() => setView(false)} />
    </>
  );
}

/** A finished group folded to one line: "N steps" and a chevron that turns when it opens. */
function StepsStrip({ calls, open, onToggle }: { calls: ToolCall[]; open: boolean; onToggle: () => void }) {
  const turn = useSharedValue(open ? 1 : 0);
  useEffect(() => { turn.value = REDUCED_MOTION ? (open ? 1 : 0) : withTiming(open ? 1 : 0, { duration: DURATION.base, easing: easeOut }); }, [open, turn]);
  const chev = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 90}deg` }] }));
  // Calls the user's Stop ended are not failures: they read "stopped" in a calm tone.
  const failed = calls.filter(failedOf).length;
  const stopped = calls.some((c) => c.stopped);
  const words = `${calls.length} steps`;
  return (
    <Animated.View entering={fade(DURATION.base)}>
      <Pressable onPress={() => { tap(); onToggle(); }} hitSlop={{ top: 6, bottom: 6, right: 16 }} style={({ pressed }) => [styles.strip, pressed && { opacity: 0.6 }]}
        accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${words}${failed ? `, ${failed} failed` : ""}${stopped ? ", stopped" : ""}`}
        accessibilityHint={open ? "Hides the steps" : "Shows the steps"} testID="tool-group-strip">
        <Text style={styles.stripText} maxFontSizeMultiplier={1.4}>
          {words}{failed ? <Text style={{ color: colors.dangerText }}>{` · ${failed} failed`}</Text> : null}
          {stopped ? " · stopped" : null}
        </Text>
        <Animated.View style={chev}><Glyph name="chevron" size={12} color={colors.textFaint} stroke={2.2} /></Animated.View>
      </Pressable>
    </Animated.View>
  );
}

/** Eases its children open and shut (height + opacity); they stay mounted until the close has finished. */
function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const p = useSharedValue(open ? 1 : 0);
  const h = useSharedValue(0);
  useEffect(() => {
    if (open) { setMounted(true); p.value = REDUCED_MOTION ? 1 : withTiming(1, { duration: DURATION.slow, easing: easeOut }); }
    else if (REDUCED_MOTION) { p.value = 0; setMounted(false); }
    else p.value = withTiming(0, { duration: DURATION.base, easing: easeIn }, (fin) => { if (fin) runOnJS(setMounted)(false); });
  }, [open, p]);
  const a = useAnimatedStyle(() => ({ height: h.value * p.value, opacity: p.value }));
  if (!mounted) return null;
  return (
    <Animated.View style={[styles.collapse, a]}>
      <View style={styles.collapseIn} onLayout={(e) => { h.value = e.nativeEvent.layout.height; }}>{children}</View>
    </Animated.View>
  );
}

/** What Vixi remembered in a step: a quiet neutral note ("Remembered" + what was saved). */
export function MemoryChip({ text }: { text: string }) {
  return (
    <Animated.View entering={pop()} style={styles.mem} accessible accessibilityLabel={`Remembered: ${text}`} testID="memory-chip">
      <View style={{ marginTop: 2 }}><Glyph name="brain" size={14} color={colors.textDim} /></View>
      <Text style={styles.memChipText}><Text style={styles.memChipLead}>Remembered</Text>{` ${text}`}</Text>
    </Animated.View>
  );
}

export const ToolGroup = memo(function ToolGroup({ calls, onOpenBrowser, testID, live: turnLive = false, settled, answered }: {
  calls: ToolCall[]; onOpenBrowser?: (callId: string) => void; testID?: string;
  /** S2: call id → how its folded approval card was answered ("Allowed once"). */ answered?: ReadonlyMap<string, string>;
  /** the turn is still running */ live?: boolean;
  /** something came after this group (text, a card), so a finished group folds; defaults to "the turn ended" */ settled?: boolean;
}) {
  const [sel, setSel] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(false);
  const visible = useMemo(() => visibleCalls(calls), [calls]);
  const list = visible.length ? visible : calls;
  const frames = useResolvedShots(useMemo(() => browserFrames(calls), [calls]), turnLive);
  const memories = useMemo(() => list.map((c) => ({ id: c.id, text: rememberedText(c) })).filter((m): m is { id: string; text: string } => !!m.text), [list]);
  if (!calls.length) return null;
  const running = list.some((c) => c.status === "running");
  const fold = !running && list.length >= 2 && (settled ?? !turnLive);
  const expanded = !fold || open;
  // While the group works only the current step shows; the earlier ones wait behind "+N" on the same line.
  const hidden = all || fold ? 0 : list.length - 1;
  const shown = list.slice(hidden);
  const picked = sel && expanded ? list.find((c) => c.id === sel) : undefined;
  const liveBrowser = turnLive ? [...list].reverse().find((c) => c.status === "running" && isBrowserTool(c.name)) : undefined;
  const press = (c: ToolCall) => {
    // A browser step opens the browser view at that step (its screenshot, the page, the live feed).
    if (onOpenBrowser && isBrowserTool(c.name) && frames.some((f) => f.callId === c.id)) { onOpenBrowser(c.id); return; }
    setSel((s) => (s === c.id ? null : c.id));
  };
  const earlier = hidden ? (
    <Pressable onPress={() => { tap(); setAll(true); }} hitSlop={hitSlopFor(height.sm)} style={({ pressed }) => [styles.earlier, pressed && { backgroundColor: colors.pressed }]}
      accessibilityRole="button" accessibilityLabel={`Show ${hidden} earlier steps`} testID="tool-group-toggle">
      <Text style={styles.earlierText} maxFontSizeMultiplier={1.4}>{`+${hidden}`}</Text>
    </Pressable>
  ) : null;
  const rows = (
    <View style={styles.rows} accessibilityLabel="Steps">
      {shown.map((c, i) => <StepRow key={c.id} c={c} open={sel === c.id} onPress={() => press(c)} right={i === shown.length - 1 ? earlier : undefined} answered={answered?.get(c.id)} />)}
      {all && list.length > 1 && !fold ? (
        <Pressable onPress={() => { tap(); setAll(false); }} hitSlop={{ top: 8, bottom: 8 }} style={styles.less} accessibilityRole="button" testID="tool-group-toggle">
          <Text style={styles.lessText}>Show less</Text>
        </Pressable>
      ) : null}
    </View>
  );
  return (
    <View style={styles.group} testID={testID ?? "tool-group"}>
      {fold ? <StepsStrip calls={list} open={open} onToggle={() => setOpen((o) => !o)} /> : null}
      {fold ? <Collapse open={open}>{rows}</Collapse> : rows}
      {liveBrowser && onOpenBrowser ? (
        <Press onPress={() => onOpenBrowser(liveBrowser.id)} hitSlop={hitSlopFor(height.chip)} style={styles.watch}
          accessibilityLabel="Watch Vixi’s browser live" testID="watch-browser">
          <Dot tone="bad" size={6} />
          <Text style={styles.watchText} maxFontSizeMultiplier={1.4}>Watch live</Text>
          <Glyph name="chevron" size={12} color={colors.textFaint} stroke={2.2} />
        </Press>
      ) : null}
      {picked ? (
        <Animated.View key={picked.id} entering={fade(DURATION.base)} testID="step-detail">
          <ToolDetail c={picked} frame={frames.find((f) => f.callId === picked.id)} onOpenBrowser={onOpenBrowser} />
          {durOf(picked) ? <Text style={styles.took}>{`${describeTool(picked.name, picked.args, picked.preview).done} in ${formatDuration(durOf(picked)!)}`}</Text> : null}
        </Animated.View>
      ) : null}
      {list.map((c) => {
        // share_file public: true → the link, with Copy and Stop sharing, right where Vixi made it (docs/FILES.md §6).
        const link = c.name === "share_file" && c.status === "done" ? publicLinkOf(c.result?.json) : null;
        return link ? <PublicLinkRow key={`link-${c.id}`} link={link} /> : null;
      })}
      <TimeCards calls={list} />
      <IntegrationCards calls={list} />
      {list.some((c) => isScheduleCreate(c) && c.status === "done") ? <NotifyChip /> : null}
      {memories.map((m) => <MemoryChip key={m.id} text={m.text} />)}
    </View>
  );
});

/* ---------------- details ---------------- */

/** Copy as a quiet 28 px icon button; the icon turns into a check that draws for a moment. */
function CopyBtn({ text, color = colors.textDim, done = colors.text }: { text: string; color?: string; done?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <Press onPress={() => { void Clipboard.setStringAsync(text).then(() => { setOk(true); setTimeout(() => setOk(false), 1400); }); }} hitSlop={hitSlopFor(height.sm)} style={styles.copy} accessibilityLabel={ok ? "Copied" : "Copy"} scale={0.92}>
      {ok
        ? <Animated.View key="ok" entering={motion(FadeIn.duration(DURATION.fast))}><CheckMark size={16} color={done} /></Animated.View>
        : <Animated.View key="copy" entering={motion(FadeIn.duration(DURATION.fast))}><Ionicons name="copy-outline" size={16} color={color} /></Animated.View>}
    </Press>
  );
}

export function ToolDetail({ c, frame, onOpenBrowser }: { c: ToolCall; frame?: BrowserFrame; onOpenBrowser?: (id: string) => void }) {
  const d = describeTool(c.name, c.args, c.preview);
  if (isBrowserTool(c.name) && frame) return <BrowserMini frame={frame} onOpen={onOpenBrowser ? () => onOpenBrowser(c.id) : undefined} />;
  if (c.name === "computer_use" && c.result?.screenshotFile) {
    const node = (c.result.json as { node?: unknown } | undefined)?.node;
    return <ComputerShot id={c.result.screenshotFile} where={typeof node === "string" && node.trim() ? node : "Your computer"} />;
  }
  if (d.category === "terminal") {
    const out = terminalOutput(c.result);
    const cmd = String(c.args?.command ?? c.args?.cmd ?? c.preview ?? "");
    return <Terminal cmd={cmd} out={out} running={c.status === "running"} ms={out?.durationMs ?? durOf(c)} />;
  }
  if (d.category === "search") {
    const hits = searchResults(c.result);
    if (hits.length) return <SearchHits hits={hits} />;
  }
  if (d.category === "web") {
    const j = c.result?.json as { results?: Array<{ title?: string; url?: string; content?: string }> } | undefined;
    const r = j?.results?.[0];
    if (r?.url) {
      return (
        <View style={styles.detail}>
          <Text style={styles.hitTitle} numberOfLines={2}>{r.title ?? hostOf(r.url)}</Text>
          <Text style={styles.hitHost}>{hostOf(r.url)}</Text>
          {r.content ? <Text style={styles.hitSnippet} numberOfLines={3}>{r.content}</Text> : null}
        </View>
      );
    }
  }
  if (d.category === "memory") {
    const j = c.result?.json as { entries?: unknown[] } | undefined;
    const lines = Array.isArray(j?.entries) ? j!.entries.map(String) : typeof c.args?.content === "string" ? [c.args.content] : [];
    if (lines.length) {
      return (
        <View style={styles.detail}>
          {lines.map((l, i) => <View key={i} style={styles.memRow}><View style={styles.memDot} /><Text style={styles.memText}>{l}</Text></View>)}
        </View>
      );
    }
  }
  if (d.category === "message") {
    const to = String(c.args?.to ?? c.args?.chat ?? c.args?.contact ?? c.args?.recipient ?? "");
    const text = String(c.args?.text ?? c.args?.message ?? c.args?.body ?? "");
    if (text) {
      return (
        <View style={styles.detail}>
          {to ? <Text style={styles.hitHost}>To {to}</Text> : null}
          <View style={styles.msgBubble}><Text style={styles.memText}>{text}</Text></View>
        </View>
      );
    }
  }
  return <JsonView c={c} />;
}

function JsonView({ c }: { c: ToolCall }) {
  const [all, setAll] = useState(false);
  const text = useMemo(() => {
    const parts: string[] = [];
    if (c.args && Object.keys(c.args).length) parts.push(`// input\n${JSON.stringify(c.args, null, 2)}`);
    const r = c.result;
    if (r?.json !== undefined) parts.push(`// result\n${JSON.stringify(r.json, (k, v) => (typeof v === "string" && v.length > 300 ? v.slice(0, 300) + "…" : v), 2)}`);
    else if (r?.text) parts.push(`// result\n${r.text}`);
    if (c.error) parts.push(`// error\n${c.error}`);
    return parts.join("\n\n") || (c.status === "running" ? "Working…" : "No details.");
  }, [c]);
  const lines = text.split("\n");
  const long = lines.length > 14;
  return (
    <View style={styles.json}>
      <View style={styles.detailHead}><Text style={styles.detailLabel}>Details</Text><CopyBtn text={text} /></View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <Text style={styles.jsonText} selectable>{long && !all ? lines.slice(0, 14).join("\n") + "\n…" : text}</Text>
      </ScrollView>
      {long ? <Pressable onPress={() => setAll((a) => !a)} hitSlop={12} accessibilityRole="button"><Text style={styles.more}>{all ? "Show less" : `Show all ${lines.length} lines`}</Text></Pressable> : null}
    </View>
  );
}

export function Terminal({ cmd, out, running, ms }: { cmd: string; out: ReturnType<typeof terminalOutput>; running?: boolean; ms?: number | null }) {
  const body = [out?.stdout?.replace(/\n$/, ""), out?.stderr?.replace(/\n$/, "")].filter(Boolean).join("\n");
  const [tall, setTall] = useState(false);
  const [end, setEnd] = useState(false);
  return (
    <View style={styles.term} testID="tool-terminal">
      <View style={styles.termHead}>
        <Glyph name="terminal" size={14} color={colors.termDim} />
        <Text style={styles.termMeta} numberOfLines={1}>{out?.cwd ?? "Terminal"}</Text>
        <CopyBtn text={`$ ${cmd}\n${body}`} color={colors.termDim} done={colors.termText} />
      </View>
      <View>
        <ScrollView style={{ maxHeight: 200 }} nestedScrollEnabled showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: space(3) }} onScroll={(e) => { const m = e.nativeEvent; setEnd(m.contentOffset.y + m.layoutMeasurement.height >= m.contentSize.height - 4); }} scrollEventThrottle={32}
          onContentSizeChange={(_, h) => setTall(h > 200)}>
          <Text style={styles.termText} selectable>
            <Text style={{ color: colors.termDim }}>$ </Text><Text style={{ color: "#FFFFFF", fontWeight: weight.medium }}>{cmd}</Text>
            {body ? `\n${out?.stdout?.replace(/\n$/, "") ?? ""}` : running ? "\n…" : ""}
            {out?.stderr ? <Text style={{ color: "#FF8A8F" }}>{`\n${out.stderr.replace(/\n$/, "")}`}</Text> : null}
          </Text>
        </ScrollView>
        {tall && !end ? <LinearGradient pointerEvents="none" colors={[colors.term + "00", colors.term]} style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 28 }} /> : null}
      </View>
      {out && (out.exitCode !== null || ms) ? (
        <View style={styles.termFoot}>
          {out.exitCode !== null ? <Text style={[styles.termMeta, { flex: 0 }, out.exitCode !== 0 && { color: "#FF8A8F" }]}>{out.exitCode === 0 ? "exit 0" : `exit ${out.exitCode}`}</Text> : null}
          {ms ? <Text style={styles.termMeta}>{formatDuration(ms)}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

function SearchHits({ hits }: { hits: ReturnType<typeof searchResults> }) {
  return (
    <View style={styles.detail} testID="tool-search">
      {hits.map((h, i) => {
        const host = hostOf(h.url) ?? h.url;
        return (
          <View key={h.url + i} style={[styles.hit, i > 0 && styles.hitSep]}>
            <View style={styles.favicon}><Text style={styles.faviconText}>{host[0]?.toUpperCase()}</Text></View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.hitTitle} numberOfLines={2}>{h.title}</Text>
              <Text style={styles.hitHost} numberOfLines={1}>{host}</Text>
              {h.snippet ? <Text style={styles.hitSnippet} numberOfLines={2}>{h.snippet}</Text> : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** A small browser frame: which browser, URL bar, the screenshot at this step, and "Open browser view". */
export function BrowserMini({ frame, onOpen }: { frame: BrowserFrame; onOpen?: () => void }) {
  const host = hostOf(frame.url);
  return (
    <Press onPress={onOpen} haptic={!!onOpen} style={styles.mini} accessibilityLabel="Open browser view" testID="tool-browser">
      <View style={styles.miniBar}>
        <Ionicons name={frame.action.where === "user" ? "laptop-outline" : "cloud-outline"} size={12} color={colors.textDim} />
        <Text style={styles.miniLabel}>{browserLabel(frame.action)}</Text>
        <View style={styles.miniUrl}>
          <Ionicons name="lock-closed" size={10} color={colors.textFaint} />
          <Text style={styles.miniUrlText} numberOfLines={1}>{host ?? "about:blank"}</Text>
        </View>
      </View>
      <View style={styles.miniView}>
        {frame.image ? <Shot uri={frame.image} style={StyleSheet.absoluteFill} /> : <PageSkeleton />}
      </View>
      {onOpen ? (
        <View style={styles.miniFoot}>
          <Text style={styles.miniOpen}>Open browser view</Text>
          <Glyph name="chevron" size={12} color={colors.textFaint} stroke={2.2} />
        </View>
      ) : null}
    </Press>
  );
}

export function PageSkeleton() {
  return (
    <View style={{ flex: 1, padding: space(4), gap: space(2), backgroundColor: colors.paper }}>
      <View style={[styles.skel, { width: "38%", height: 10 }]} />
      <View style={[styles.skel, { width: "80%" }]} />
      <View style={[styles.skel, { width: "64%" }]} />
      <View style={{ flexDirection: "row", gap: space(2), marginTop: space(1) }}>
        <View style={[styles.skel, { flex: 1, height: 48 }]} /><View style={[styles.skel, { flex: 1, height: 48 }]} />
      </View>
    </View>
  );
}

const hair = StyleSheet.hairlineWidth;
const well = () => ({ marginBottom: space(1), padding: space(3), borderRadius: radius.field, backgroundColor: colors.surface2, borderWidth: borderW, borderColor: colors.hairline });
const styles = themed(() => StyleSheet.create({
  group: { marginBottom: space(3), alignSelf: "stretch", gap: space(1) },
  // Rows: 36 high, a 24 px neutral tile, muted 14 px words. No hairlines.
  rows: { alignItems: "stretch" },
  // The rows' press highlight reaches 6 px past the text column: the clip does too.
  collapse: { overflow: "hidden", marginHorizontal: -6 },
  collapseIn: { position: "absolute", left: 6, right: 6, top: 0 },
  line: { flexDirection: "row", alignItems: "center", gap: space(2) },
  row: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10, minHeight: height.md, paddingVertical: 6, paddingHorizontal: 6, marginHorizontal: -6, borderRadius: radius.sm },
  rowOpen: { backgroundColor: colors.hover },
  rowText: { flex: 1, fontSize: size.ui, lineHeight: 20, color: colors.textDim, fontFamily: font.text },
  answered: { flexShrink: 1, maxWidth: "50%", fontSize: size.caption, lineHeight: 16, color: colors.textFaint, fontFamily: font.text },
  earlier: { minWidth: height.sm, height: height.sm, paddingHorizontal: space(2), borderRadius: radius.xs, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center" },
  earlierText: { fontSize: size.caption, fontWeight: weight.medium, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  progress: { paddingLeft: 34, paddingRight: 2, marginBottom: space(1), gap: space(1) },
  progressLine: { flexDirection: "row", alignItems: "center", gap: space(2) },
  progressTrack: { flex: 1, height: 4, borderRadius: radius.full, backgroundColor: colors.hover, overflow: "hidden" },
  progressFill: { height: 4, borderRadius: radius.full, backgroundColor: colors.accent },
  progressPct: { fontSize: size.caption, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"], minWidth: 32, textAlign: "right" },
  progressMsg: { fontSize: size.caption, lineHeight: 16, color: colors.textDim, fontFamily: font.text },
  less: { alignSelf: "flex-start", minHeight: height.sm, justifyContent: "center", paddingLeft: 34 },
  lessText: { fontSize: size.label, color: colors.textDim, fontWeight: weight.medium, fontFamily: font.text },
  // The folded line
  strip: { flexDirection: "row", alignItems: "center", gap: space(1), alignSelf: "flex-start", minHeight: height.sm },
  stripText: { fontSize: size.label, lineHeight: 18, fontWeight: weight.medium, color: colors.textDim, fontFamily: font.text },
  watch: { flexDirection: "row", alignItems: "center", gap: space(2), alignSelf: "flex-start", height: height.chip, paddingHorizontal: space(3), borderRadius: radius.sm, backgroundColor: colors.hover },
  watchText: { fontSize: size.label, fontWeight: weight.medium, color: colors.text, fontFamily: font.text },
  mem: { flexDirection: "row", alignItems: "flex-start", gap: space(2), alignSelf: "stretch", paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.md, backgroundColor: colors.hover },
  memChipText: { flex: 1, fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text },
  memChipLead: { fontWeight: weight.medium, color: colors.text },
  took: { fontSize: size.caption, lineHeight: 16, color: colors.textFaint, fontFamily: font.text, marginBottom: space(1), marginLeft: 2 },
  // Details under a picked step
  detail: well(),
  detailHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: space(1), marginTop: -space(1), marginRight: -space(1) },
  detailLabel: { fontSize: size.caption, color: colors.textDim, fontWeight: weight.medium, fontFamily: font.text },
  copy: { width: height.sm, height: height.sm, borderRadius: radius.xs, alignItems: "center", justifyContent: "center" },
  json: well(),
  jsonText: { fontFamily: font.mono, fontSize: size.caption, lineHeight: 18, color: colors.text },
  more: { marginTop: space(2), fontSize: size.label, color: colors.text, fontWeight: weight.medium, fontFamily: font.text },
  term: { marginBottom: space(1), borderRadius: radius.field, backgroundColor: colors.term, overflow: "hidden", borderWidth: borderW, borderColor: colors.termLine },
  termHead: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: height.md, paddingLeft: space(3), paddingRight: space(1), borderBottomWidth: hair, borderBottomColor: colors.termLine },
  termMeta: { flex: 1, fontSize: size.caption, color: colors.termDim, fontFamily: font.mono },
  termText: { fontFamily: font.mono, fontSize: size.caption, lineHeight: 18, color: colors.termText },
  termFoot: { flexDirection: "row", gap: space(3), paddingHorizontal: space(3), paddingBottom: space(2) },
  hit: { flexDirection: "row", gap: space(3), paddingVertical: space(2) },
  hitSep: { borderTopWidth: hair, borderTopColor: colors.border },
  favicon: { width: 24, height: 24, borderRadius: radius.xs, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center" },
  faviconText: { fontSize: size.caption, fontWeight: weight.semibold, color: colors.textDim, fontFamily: font.text },
  hitTitle: { fontSize: size.ui, fontWeight: weight.medium, color: colors.text, fontFamily: font.text, lineHeight: 20 },
  hitHost: { fontSize: size.caption, lineHeight: 16, color: colors.textDim, fontFamily: font.text },
  hitSnippet: { fontSize: size.label, color: colors.textDim, fontFamily: font.text, lineHeight: 18, marginTop: 2 },
  memRow: { flexDirection: "row", alignItems: "flex-start", gap: space(2), paddingVertical: 2 },
  memDot: { width: 4, height: 4, borderRadius: 2, backgroundColor: colors.placeholder, marginTop: 8 },
  memText: { flex: 1, fontSize: size.ui, color: colors.text, lineHeight: 20, fontFamily: font.text },
  msgBubble: { marginTop: space(2), padding: space(3), borderRadius: radius.field, borderBottomLeftRadius: radius.xs, backgroundColor: colors.hover },
  // The small browser / computer frame
  mini: { marginBottom: space(1), borderRadius: radius.field, overflow: "hidden", borderWidth: borderW, borderColor: colors.hairline, backgroundColor: colors.surface },
  miniBar: { flexDirection: "row", alignItems: "center", gap: 6, height: height.md, paddingHorizontal: space(3), backgroundColor: colors.surface2 },
  miniLabel: { fontSize: size.caption, color: colors.textDim, fontWeight: weight.medium, fontFamily: font.text },
  miniUrl: { flex: 1, flexDirection: "row", alignItems: "center", gap: space(1), height: 24, borderRadius: radius.xs, paddingHorizontal: space(2), backgroundColor: colors.hover, marginLeft: space(1) },
  miniUrlText: { flex: 1, fontSize: size.caption, color: colors.text, fontFamily: font.text },
  stepShot: { width: 32, height: 20, borderRadius: radius.xs, borderWidth: hair, borderColor: colors.hairline, backgroundColor: colors.hover },
  miniView: { width: "100%", aspectRatio: 16 / 10, backgroundColor: colors.bg, overflow: "hidden" },
  miniFoot: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space(3), height: height.md, borderTopWidth: hair, borderTopColor: colors.border },
  miniOpen: { fontSize: size.label, color: colors.text, fontWeight: weight.medium, fontFamily: font.text },
  skel: { height: 8, borderRadius: 4, backgroundColor: colors.hover },
}));
