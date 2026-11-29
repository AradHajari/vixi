// Flashcard review (FSRS-5, contract §2.1): tap to flip, swipe right for Good / left for Again once the answer
// shows, or the four rating buttons with the interval each one gives. Haptics on every rating.
import type { DeckDetail, Rating, ReviewDue, ReviewResult } from "@hermes/protocol";
import { haptics } from "@/lib/haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { interpolate, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { invalidateEduCard } from "@/components/learn/EduCards";
import { ErrorState, IconButton, k, LearnHeader, Loading, ProgressBar, Ring } from "@/components/learn/kit";
import { Markdown } from "@/components/Markdown";
import { TITLE_MAX_SCALE, Button, CheckMark } from "@/components/ui";
import { edu, errorText, exportPdf } from "@/lib/learn/api";
import { afterRating, clozeFaces, deckItems, intervalLabels, progress, RATINGS, startSession, summary, toItems, type ReviewItem, type Session } from "@/lib/learn/review";
import { DURATION, easeIn, easeOut, REDUCED_MOTION, SPRING } from "@/lib/motion";
import { borderW, colors, font, radius, size, space, type, themed, weight } from "@/theme";

const haptic = (r: Rating) => {
  if (Platform.OS === "web") return;
  if (r === 1) haptics.warn();
  else if (r === 4) haptics.commit();
  else haptics.send();
};

export default function Review() {
  const { deckId } = useLocalSearchParams<{ deckId?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [title, setTitle] = useState("Review");
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const shownAt = useRef(Date.now());

  const load = async (practiceAll = false) => {
    setError(null);
    try {
      if (deckId) edu.deck(deckId).then((d) => setTitle(d.title), () => undefined);
      let items: ReviewItem[];
      if (practiceAll && deckId) {
        const d: DeckDetail = await edu.deck(deckId);
        items = deckItems(d, new Date());
      } else {
        const due: ReviewDue = await edu.reviewDue({ deckId, limit: 50 });
        items = toItems(due.cards, new Date());
      }
      setSession(startSession(items));
      setFlipped(false);
      shownAt.current = Date.now();
    } catch (e) { setError(errorText(e)); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [deckId]);

  const head = session?.queue[0] ?? null;
  const labels = useMemo(() => (head ? intervalLabels(head, new Date()) : null), [head]);

  const rate = async (rating: Rating) => {
    if (!session || !head || busy) return;
    haptic(rating);
    setBusy(true);
    const durationMs = Date.now() - shownAt.current;
    try {
      const result: ReviewResult = await edu.review({ cardId: head.card.id, rating, durationMs });
      const next = afterRating(session, rating, result, new Date());
      if (!next.queue.length) haptics.success();
      invalidateEduCard("deck", head.deckId);
      setSession(next);
      setFlipped(false);
      shownAt.current = Date.now();
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };

  const pdf = async () => {
    if (!deckId) return;
    setExporting(true);
    try { await exportPdf("deck", deckId, { title }); } catch (e) { setError(errorText(e)); } finally { setExporting(false); }
  };

  return (
    <View style={k.screen}>
      <LearnHeader title={title} close testID="review-title"
        center={session && head ? <ProgressBar value={progress(session)} height={3} style={{ alignSelf: "stretch" }} /> : undefined}
        right={(
          <>
            {session && head ? <Text style={s.count} testID="review-count">{`${session.total - new Set(session.queue.map((x) => x.card.id)).size + 1} of ${session.total}`}</Text> : null}
            {deckId ? <IconButton icon="share-outline" label="Export deck as PDF" onPress={() => void pdf()} busy={exporting} testID="review-export" /> : null}
          </>
        )} />
      {!session ? (error ? <ErrorState message={error} onRetry={() => void load()} /> : <Loading />) : !head ? (
        <Done session={session} onClose={() => (router.canGoBack() ? router.back() : router.replace("/"))} onPractice={deckId ? () => void load(true) : undefined} />
      ) : (
        <View style={{ flex: 1, paddingHorizontal: space(4), paddingTop: space(2), paddingBottom: insets.bottom + space(4) }}>
          <Text style={[type.small, { textAlign: "center", marginBottom: space(3) }]} numberOfLines={1}>{title}</Text>
          <FlipCard key={`${head.card.id}:${session.done.length}`} item={head} flipped={flipped} onFlip={() => setFlipped((f) => !f)} onSwipe={(r) => void rate(r)} />
          {error ? <Text style={[type.small, { color: colors.dangerText, textAlign: "center", marginTop: space(2) }]}>{error}</Text> : null}
          <Text style={[type.small, { textAlign: "center", marginTop: space(3) }]}>{flipped ? "Swipe right if you knew it, left to see it again soon" : "Tap the card to flip"}</Text>
          {/* The answer row keeps one height, so the card never resizes when it flips. */}
          {!flipped ? (
            <View style={s.foot}><Button title="Show answer" onPress={() => setFlipped(true)} testID="review-show" /></View>
          ) : (
            <View style={s.rates}>
              {RATINGS.map(({ rating, label }) => (
                <Pressable key={rating} onPress={() => void rate(rating)} disabled={busy} testID={`review-rate-${rating}`} accessibilityLabel={`${label}, next in ${labels?.[rating]}`}
                  style={({ pressed }) => [s.rate, pressed && { backgroundColor: colors.pressed }, busy && { opacity: 0.45 }]}>
                  <Text style={[s.rateLabel, rating === 1 && { color: colors.dangerText }]}>{label}</Text>
                  <Text style={s.rateIvl} testID={`review-ivl-${rating}`}>{labels?.[rating]}</Text>
                </Pressable>
              ))}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

function FlipCard({ item, flipped, onFlip, onSwipe }: { item: ReviewItem; flipped: boolean; onFlip: () => void; onSwipe: (r: Rating) => void }) {
  const { width } = useWindowDimensions();
  const flip = useSharedValue(flipped ? 1 : 0);
  const x = useSharedValue(0);
  useEffect(() => { flip.value = REDUCED_MOTION ? (flipped ? 1 : 0) : withTiming(flipped ? 1 : 0, { duration: DURATION.slow, easing: easeOut }); }, [flipped, flip]);
  const faces = item.card.kind === "cloze" ? clozeFaces(item.card.front_md) : null;
  const front = faces ? faces.front : item.card.front_md;
  const back = faces ? `${faces.back}${item.card.back_md ? `\n\n${item.card.back_md}` : ""}` : item.card.back_md;
  const choices = item.card.kind === "mcq" && item.card.choices?.length ? `\n\n${item.card.choices.map((c, i) => `${String.fromCharCode(65 + i)}. ${c.md}`).join("\n")}` : "";

  const pan = Gesture.Pan().enabled(flipped).activeOffsetX([-14, 14]).failOffsetY([-20, 20])
    .onUpdate((e) => { x.value = e.translationX; })
    .onEnd((e) => {
      const go = Math.abs(e.translationX) > Math.min(130, width * 0.3) || Math.abs(e.velocityX) > 900;
      if (go) {
        const dir = e.translationX > 0 ? 1 : -1;
        x.value = withTiming(dir * width * 1.2, { duration: DURATION.base, easing: easeIn }, () => runOnJS(onSwipe)(dir > 0 ? 3 : 1));
      } else x.value = withSpring(0, SPRING.sheet);
    });
  const tapG = Gesture.Tap().maxDistance(10).onEnd(() => runOnJS(onFlip)());

  const wrap = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { rotate: `${interpolate(x.value, [-width, width], [-10, 10])}deg` }] }));
  const frontStyle = useAnimatedStyle(() => ({ opacity: flip.value < 0.5 ? 1 : 0, transform: [{ perspective: 1200 }, { rotateY: `${interpolate(flip.value, [0, 1], [0, 180])}deg` }] }));
  const backStyle = useAnimatedStyle(() => ({ opacity: flip.value >= 0.5 ? 1 : 0, transform: [{ perspective: 1200 }, { rotateY: `${interpolate(flip.value, [0, 1], [180, 360])}deg` }] }));
  const hint = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.abs(x.value) / 100), backgroundColor: x.value > 0 ? colors.successSoft : colors.dangerSoft }));

  return (
    <GestureDetector gesture={Gesture.Exclusive(pan, tapG)}>
      <Animated.View style={[s.cardWrap, wrap]} testID="review-card" accessibilityRole="button" accessibilityLabel={flipped ? "Answer side. Tap to flip back." : "Question side. Tap to flip."}>
        <Animated.View style={[s.card, frontStyle]} pointerEvents={flipped ? "none" : "auto"}>
          <Text style={s.faceLabel}>{item.card.kind === "cloze" ? "Fill the gap" : "Term"}</Text>
          <View style={s.faceBody}><Markdown text={`${front}${choices}`} size={front.length > 80 ? "lg" : "xl"} tight center /></View>
        </Animated.View>
        <Animated.View style={[s.card, s.back, backStyle]} pointerEvents={flipped ? "auto" : "none"} testID={flipped ? "review-back" : undefined}>
          <Text style={s.faceLabel}>Answer</Text>
          <View style={s.faceBody}><Markdown text={back} size="lg" tight center /></View>
          {item.card.source?.page ? <Text style={[type.small, { textAlign: "center" }]}>{`From page ${item.card.source.page}`}</Text> : null}
        </Animated.View>
        <Animated.View style={[s.swipeHint, hint]} pointerEvents="none" />
      </Animated.View>
    </GestureDetector>
  );
}

function Done({ session, onClose, onPractice }: { session: Session; onClose: () => void; onPractice?: () => void }) {
  const sum = summary(session);
  if (!sum.reviewed) {
    return (
      <View style={k.center} testID="review-empty">
        <Ring pct={1} size={120} color={colors.success}><CheckMark size={44} /></Ring>
        <Text style={[type.title2, { marginTop: space(6) }]} maxFontSizeMultiplier={TITLE_MAX_SCALE}>All caught up</Text>
        <Text style={[type.body, { color: colors.textDim, marginTop: space(2), textAlign: "center", maxWidth: 300 }]}>No cards are due right now. Vixi will bring them back when it's time.</Text>
        <Button title="Done" onPress={onClose} style={{ marginTop: space(8), alignSelf: "stretch" }} testID="review-done" />
        {onPractice ? <Button title="Practice anyway" kind="ghost" onPress={onPractice} style={{ marginTop: space(2), alignSelf: "stretch" }} testID="review-practice" /> : null}
      </View>
    );
  }
  return (
    <View style={k.center} testID="review-complete">
      <Ring pct={sum.reviewed ? sum.good / Math.max(1, session.done.length) : 1} size={140} color={colors.success}>
        <Text style={[type.title, { fontVariant: ["tabular-nums"] }]}>{sum.reviewed}</Text>
        <Text style={type.small}>reviewed</Text>
      </Ring>
      <Text style={[type.title2, { marginTop: space(6) }]} maxFontSizeMultiplier={TITLE_MAX_SCALE}>Session complete</Text>
      <Text style={[type.body, { color: colors.textDim, marginTop: space(2), textAlign: "center", maxWidth: 300 }]}>
        {sum.again ? `${sum.again} card${sum.again === 1 ? "" : "s"} came back for another look. ` : "You knew every card. "}The next reviews are scheduled.
      </Text>
      <Button title="Done" onPress={onClose} style={{ marginTop: space(8), alignSelf: "stretch" }} testID="review-done" />
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  count: { fontSize: size.label, color: colors.textDim, fontFamily: font.text, fontVariant: ["tabular-nums"], marginRight: space(1) },
  cardWrap: { flex: 1, minHeight: 280 },
  card: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backfaceVisibility: "hidden", borderRadius: radius.xl, backgroundColor: colors.surface, borderWidth: borderW, borderColor: colors.border, padding: space(6) },
  back: {},
  faceLabel: { ...type.caption, color: colors.textDim, fontWeight: weight.medium },
  faceBody: { flex: 1, justifyContent: "center", alignItems: "stretch" },
  swipeHint: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, borderRadius: radius.xl },
  foot: { minHeight: 52, justifyContent: "center", marginTop: space(4) },
  rates: { flexDirection: "row", gap: space(2), marginTop: space(4) },
  rate: { flex: 1, minHeight: 52, borderRadius: radius.field, backgroundColor: colors.hover, alignItems: "center", justifyContent: "center", gap: 1 },
  rateLabel: { fontSize: size.read, fontWeight: weight.semibold, color: colors.text, fontFamily: font.text },
  rateIvl: { color: colors.textDim, fontSize: size.caption, fontFamily: font.text, fontVariant: ["tabular-nums"] },
}));
