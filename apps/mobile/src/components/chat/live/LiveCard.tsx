// A live card (ui_show) in the thread, one of the card family (docs/design/SYSTEM.md): the `Card` surface (16 px
// corners, hairline, 16 padding), a header of a 32 px tile + title + state `Pill`, the body from the catalogue nodes,
// a footer with one primary button on the right. It lifts (level 1) while it waits for you. Compact by default; the header expands clamped content. One primary
// action at a time, secondaries are quiet text buttons, destructive/outward ones are hold-to-confirm.
//
// Actions: a press sends `uiActionText({...})` as the user's next message on this chat (values = defaultValues(spec)
// merged with local edits). A press on a version that moved on while you were editing is refused with "This card
// changed" + Refresh. After a press the buttons wait (disabled, spinner) until the agent's next update. done:true
// cards take no actions. Anything invalid, unknown or throwing renders the one-line text fallback instead.
import { actionChipText, actionState, cardActions, formErrors, uiActionText, validateCard, type UiAction, type UiActionMessage, type UiCard, type UiCardState } from "@hermes/protocol";
import { Component, memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, LinearTransition, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { DURATION, easeOut, REDUCED_MOTION, motion } from "@/lib/motion";
import { colors, font, radius, size, space, themed, type, weight } from "@/theme";
import { Glyph, toolGlyph } from "../../Glyph";
import { announce, Button, Card, CheckMark, haptic, IconTile, Pill, speak, tap } from "../../ui";
import { cardIn, pop } from "../anim";
import { Spinner } from "../ToolGroup";
import { useLive } from "./context";
import { coerceValues, hasMore, isWaiting, mergeValues, tapActions, WAIT_GRACE_MS } from "./logic";
import { ActionBar } from "./ActionBar";
import { LiveNodes } from "./nodes";
import { errorText, Scope, tonePill, type CardScope } from "./scope";
import { lt } from "./strings";

/** The ui_show call's card, or the text fallback when the spec isn't one this app can draw. */
export const LiveCard = memo(function LiveCard({ card }: { card: UiCardState }) {
  const ok = useMemo(() => validateCard(card.spec).length === 0, [card.spec]);
  if (!ok) return <Fallback spec={card.spec} />;
  return <Boundary fallback={<Fallback spec={card.spec} />}><CardView card={card} /></Boundary>;
});

class Boundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { /* render the text fallback; never take the thread down */ }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/** One line that stands in for the card (old app versions get the same thing). */
export function Fallback({ spec }: { spec: unknown }) {
  const s = (spec && typeof spec === "object" ? spec : {}) as Partial<UiCard>;
  const title = typeof s.title === "string" ? s.title : lt("card");
  const summary = typeof s.summary === "string" ? s.summary : "";
  return (
    <View style={styles.wrap} testID="live-fallback" accessible accessibilityLabel={speak(title, summary)}>
      <Card>
        <View style={styles.head}>
          <IconTile glyph="sparkle" size={32} color={colors.textDim} />
          <Text style={styles.title} numberOfLines={2}>{title}</Text>
        </View>
        {summary ? <Text style={styles.summary}>{summary}</Text> : null}
        <Text style={styles.note}>{lt("fallback")}</Text>
      </Card>
    </View>
  );
}

function CardView({ card }: { card: UiCardState }) {
  const { thread, streaming, send } = useLive();
  const spec = card.spec;
  const [edits, setEdits] = useState<Record<string, unknown>>({});
  const [seen, setSeen] = useState(card.version);
  const [stale, setStale] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [sent, setSent] = useState<{ version: number; at: number; id: string } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [, setTick] = useState(0);
  const dirty = Object.keys(edits).length > 0;

  // A new version: adopt it, unless you were mid-edit on the old one (then say so and let you refresh).
  useEffect(() => {
    if (card.version === seen) return;
    if (sent && sent.version === seen) { setEdits({}); setSeen(card.version); setShowErrors(false); return; }
    if (dirty) setStale(true); else setSeen(card.version);
  }, [card.version]); // eslint-disable-line react-hooks/exhaustive-deps
  // Re-check the waiting state when the local grace period runs out.
  useEffect(() => {
    if (!sent) return;
    const t = setTimeout(() => setTick((n) => n + 1), Math.max(0, sent.at + WAIT_GRACE_MS - Date.now()) + 50);
    return () => clearTimeout(t);
  }, [sent]);

  const values = useMemo(() => mergeValues(spec, edits), [spec, edits]);
  const errorsAll = useMemo(() => formErrors(spec, values), [spec, values]);
  const errors: Record<string, string> = showErrors ? errorsAll : {};
  const waiting = isWaiting({ cardId: card.cardId, version: card.version, answered: thread.answered, sentVersion: sent?.version ?? null, sentAt: sent?.at ?? 0, streaming, now: Date.now() });
  const notStored = card.cardId.startsWith("pending:");
  const done = !!spec.done;
  const locked = done || waiting || stale || notStored || !send;
  const actions = useMemo(() => new Map(cardActions(spec).map((a) => [a.id, a])), [spec]);
  const tapIds = useMemo(() => tapActions(spec), [spec]);
  const footer = useMemo(() => (spec.actions ?? []).filter((a) => !tapIds.has(a.id)), [spec.actions, tapIds]);

  const setValue = useCallback((id: string, v: unknown) => { setEdits((e) => ({ ...e, [id]: v })); }, []);
  const refresh = () => { setEdits({}); setSeen(card.version); setStale(false); setShowErrors(false); };

  /** Sends the action; otherwise returns why not (stale, still answering, invalid form). */
  const act = (a: UiAction, extra?: Record<string, unknown>): true | string => {
    if (!send || a.disabled) return lt("fallback");
    const st = actionState(card, seen);
    if (st === "stale") { setStale(true); haptic.warn(); announce(lt("changed")); return lt("changed"); }
    if (st !== "ok" || waiting || notStored) return lt("waiting");
    // The chat takes no new message while Vixi is still answering (the composer shows Stop then); don't lose the press.
    if (streaming) { haptic.warn(); announce(lt("waiting")); return lt("waiting"); }
    const vals = { ...values, ...(extra ?? {}) };
    if (a.style !== "secondary") {
      const errs = formErrors(spec, vals);
      const first = Object.keys(errs)[0];
      if (first) { setShowErrors(true); haptic.warn(); const msg = errorText(errs[first]!, spec, first); announce(msg); return msg; }
    }
    send(uiActionText({ card_id: card.cardId, version: card.version, action_id: a.id, label: a.label, values: coerceValues(spec, vals) }));
    setSent({ version: card.version, at: Date.now(), id: a.id });
    if (extra) setEdits((e) => ({ ...e, ...extra }));
    // Hold-to-confirm plays its own success; a plain press confirms here (as the Knows screens do after a save).
    if (!a.hold) haptic.success();
    return true;
  };

  const scope: CardScope = {
    spec, cardId: card.cardId, values, setValue, locked, compact: !expanded, errors, act, actions,
    pressed: waiting ? sent?.id ?? null : null, waiting,
  };
  const more = hasMore(spec);
  const live = !done && !!send && !notStored;
  return (
    <Scope.Provider value={scope}>
      <Animated.View entering={cardIn()} layout={motion(LinearTransition.duration(DURATION.base))} style={styles.wrap} testID={`live-card-${card.cardId}`}>
       <Card raised={live}>
        <Header spec={spec} waiting={waiting} expanded={expanded} more={more} onToggle={() => { tap(); setExpanded((x) => !x); }} />
        {stale ? (
          <Animated.View entering={pop()} style={styles.stale} accessibilityLiveRegion="polite" testID="live-stale">
            <Glyph name="refund" size={16} color={colors.warnText} />
            <Text style={styles.staleText}>{lt("changed")}</Text>
            <Button title={lt("refresh")} kind="secondary" size="sm" onPress={refresh} testID="live-refresh" />
          </Animated.View>
        ) : null}
        <View style={styles.body}><LiveNodes nodes={spec.body} /></View>
        {!done && footer.length ? <ActionBar actions={footer} /> : null}
        {waiting && !scope.pressed ? (
          <View style={styles.waiting} accessibilityLiveRegion="polite"><Spinner size={12} /><Text style={styles.waitingText}>{lt("waiting")}</Text></View>
        ) : null}
       </Card>
      </Animated.View>
    </Scope.Provider>
  );
}

/** The family's header: a 32 px tile, the title (and a quiet line under it), the state badge, a chevron when it folds. */
function Header({ spec, waiting, expanded, more, onToggle }: { spec: UiCard; waiting: boolean; expanded: boolean; more: boolean; onToggle: () => void }) {
  const tone = spec.done && !spec.tone ? "success" : spec.tone;
  const busy = tone === "working" || waiting;
  const turn = useSharedValue(expanded ? 1 : 0);
  useEffect(() => { turn.value = REDUCED_MOTION ? (expanded ? 1 : 0) : withTiming(expanded ? 1 : 0, { duration: DURATION.base, easing: easeOut }); }, [expanded, turn]);
  const chev = useAnimatedStyle(() => ({ transform: [{ rotate: `${90 + turn.value * 180}deg` }] }));
  const label = speak(spec.title, spec.state, spec.subtitle);
  const inner = (
    <View style={styles.head}>
      <IconTile glyph={toolGlyph(spec.glyph ?? "sparkle")} size={32} color={tone === "danger" ? colors.dangerText : colors.text} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.title} numberOfLines={2} accessibilityRole="header">{spec.title}</Text>
        {spec.subtitle ? <Text style={styles.subtitle}>{spec.subtitle}</Text> : null}
      </View>
      {/* The badge carries the state (a spinner while working, a dot when done); without one a small mark does. */}
      {spec.state ? <Pill label={spec.state} tone={busy ? "busy" : tonePill(tone)} />
        : busy ? <Spinner size={12} /> : tone === "success" ? <CheckMark size={16} color={colors.successText} />
        : tone === "danger" ? <Glyph name="x" size={14} color={colors.dangerText} stroke={2.2} /> : null}
      {more ? <Animated.View style={chev}><Glyph name="chevron" size={12} color={colors.textFaint} stroke={2.2} /></Animated.View> : null}
    </View>
  );
  if (!more) return <View accessible accessibilityLabel={label} accessibilityState={{ busy }}>{inner}</View>;
  return (
    <Pressable onPress={onToggle} style={({ pressed }) => [pressed && { opacity: 0.7 }]} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ expanded, busy }} accessibilityHint={expanded ? lt("showLess") : lt("showMore")} testID="live-header">
      {inner}
    </Pressable>
  );
}

/** A sent card action in the thread: a small chip ("Merge pull request · auth.ts: both"), never the raw line. */
export function ActionChip({ a }: { a: UiActionMessage }) {
  const { thread } = useLive();
  const spec = thread.cards.get(a.card_id)?.spec;
  const text = actionChipText(a, spec);
  return (
    <Animated.View entering={motion(FadeIn.duration(DURATION.base))} style={styles.chipWrap} testID="live-action-chip">
      <View style={styles.chip} accessible accessibilityLabel={`${lt("sent")}: ${text}`}>
        <Glyph name="check" size={14} color={colors.textDim} stroke={2.2} />
        <Text style={styles.chipText} numberOfLines={2}>{text}</Text>
      </View>
    </Animated.View>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { marginBottom: space(3), maxWidth: 560, alignSelf: "stretch" },
  head: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 32 },
  title: { ...type.heading, flex: 1 },
  subtitle: { ...type.small, marginTop: 1 },
  summary: { ...type.ui, marginTop: space(3) },
  note: { ...type.small, marginTop: space(1) },
  body: { marginTop: space(3), gap: space(3) },
  stale: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(3), paddingLeft: space(3), paddingRight: space(2), paddingVertical: space(2), borderRadius: radius.md, backgroundColor: colors.warnSoft },
  staleText: { flex: 1, fontSize: size.label, lineHeight: 18, color: colors.text, fontFamily: font.text },
  waiting: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(3) },
  waitingText: { fontSize: size.label, lineHeight: 18, color: colors.textDim, fontFamily: font.text },
  // A sent card action: a quiet chip on the user's side of the thread.
  chipWrap: { alignItems: "flex-end", marginTop: space(4), marginBottom: space(2) },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "86%", paddingHorizontal: space(3), paddingVertical: 6, minHeight: 32, borderRadius: radius.lg, backgroundColor: colors.hover },
  chipText: { flexShrink: 1, fontSize: size.label, lineHeight: 18, color: colors.text, fontWeight: weight.medium, fontFamily: font.text },
}));
