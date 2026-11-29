// Today's AI allowance on the phone (S7): the card on Settings → Usage and the row in Plan & billing. Same content, order
// and tones as the web card (packages/ui usage-section.tsx `Allowance`): label, big amount left, local reset time, a
// 6 pt meter (iris, amber from 85%, red when used up), the percent and money used, and what counts.
import { isSelfHosted } from "@/lib/server";
import type { PlanUsage } from "@hermes/protocol";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Button, Card, Row, Skeleton } from "@/components/ui";
import { ALLOWANCE_COUNTS, ALLOWANCE_NOT_COUNTED, allowanceView, type AllowanceTone } from "@/lib/allowance";
import { isRtlLocale, tr } from "@/i18n";
import { hermes } from "@/lib/hermes";
import { useStore } from "@/lib/store";
import { DURATION, easeOut, REDUCED_MOTION } from "@/lib/motion";
import { colors, radius, space, type } from "@/theme";

/** The last answer and whose it was, so reopening a screen shows the numbers at once while they refresh, and a different
 *  account (sign-out, then sign-in) never sees the previous one's allowance. */
let cached: { user: string; usage: PlanUsage } | null = null;
const LOAD_TIMEOUT_MS = 15_000;
const cachedFor = (user: string | undefined) => (user && cached?.user === user ? cached.usage : undefined);

/** GET /v1/usage/plan for the signed-in account. `usage` is undefined while loading, null when it failed. */
export function usePlanUsage() {
  const user = useStore((s) => s.user?.id);
  const [state, setState] = useState<{ user: string | undefined; usage: PlanUsage | null | undefined }>(() => ({ user, usage: cachedFor(user) }));
  const reload = useCallback(async () => {
    try {
      // A stalled request must not leave the skeleton up forever: after 15 s show "didn't load" with Try again.
      const usage = await Promise.race([
        hermes.planUsage(),
        new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), LOAD_TIMEOUT_MS)),
      ]);
      if (user) cached = { user, usage };
      setState({ user, usage });
    } catch {
      // Keep this account's last numbers on a failed refresh; never another account's.
      setState((s) => ({ user, usage: s.user === user && s.usage ? s.usage : null }));
    }
  }, [user]);
  useEffect(() => { void reload(); }, [reload]);
  // Refetch a moment after the reset, so an open screen never keeps yesterday's numbers.
  const resetsAt = state.usage?.resetsAt;
  useEffect(() => {
    const at = resetsAt ? Date.parse(resetsAt) : NaN;
    if (!Number.isFinite(at)) return;
    const t = setTimeout(() => void reload(), Math.min(Math.max(0, at - Date.now()) + 2_000, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [resetsAt, reload]);
  // While the new account's first answer loads, show the skeleton, not the old account's numbers.
  const usage = state.user === user ? state.usage : cachedFor(user);
  return { usage, reload };
}

const toneColor = (t: AllowanceTone) => (t === "danger" ? colors.danger : t === "warn" ? colors.warning : colors.accent);

function Meter({ value, tone, label }: { value: number; tone: AllowanceTone; label: string }) {
  const w = useSharedValue(REDUCED_MOTION ? value : 0);
  useEffect(() => { w.value = REDUCED_MOTION ? value : withTiming(value, { duration: DURATION.hero, easing: easeOut }); }, [value, w]);
  const fill = useAnimatedStyle(() => ({ width: `${Math.max(0, Math.min(1, w.value)) * 100}%` }));
  return (
    <View style={{ height: 6, borderRadius: radius.full, backgroundColor: colors.hover, overflow: "hidden", marginTop: space(3) }}
      accessibilityRole="progressbar" accessibilityLabel={tr(label)} accessibilityValue={{ min: 0, max: 100, now: Math.round(value * 100) }} testID="allowance-meter">
      <Animated.View style={[{ height: "100%", borderRadius: radius.full, backgroundColor: toneColor(tone) }, fill]} />
    </View>
  );
}

/** The full card (Settings → Usage). */
export function AllowanceCard({ usage, onRetry }: { usage: PlanUsage | null | undefined; onRetry?: () => void }) {
  const router = useRouter();
  if (usage === undefined) {
    return (
      <Card style={{ gap: space(3) }} testID="allowance-loading">
        <Skeleton width="35%" height={12} /><Skeleton width="75%" height={28} /><Skeleton width="50%" height={12} /><Skeleton height={6} />
      </Card>
    );
  }
  if (usage === null) {
    return (
      <Card testID="allowance-failed">
        <Text style={type.small}>{tr("Today's allowance")}</Text>
        <Text style={[type.body, { marginTop: space(1) }]}>{tr("Your allowance didn't load.")}</Text>
        {onRetry ? <Button title={tr("Try again")} kind="secondary" size="sm" style={{ alignSelf: "flex-start", marginTop: space(3) }} onPress={onRetry} testID="allowance-retry" /> : null}
      </Card>
    );
  }
  const v = allowanceView(usage);
  if (!v) {
    return (
      <Card testID="allowance-org">
        <Text style={type.small}>{tr("Today's allowance")}</Text>
        <Text style={[type.body, { marginTop: space(1) }]}>{tr("Your organization pays for your AI use, so no daily allowance applies.")}</Text>
      </Card>
    );
  }
  return (
    <Card testID="allowance-card">
      <Text style={type.small}>{tr("Today's allowance")}</Text>
      <Text style={[type.title, { marginTop: 2, fontVariant: ["tabular-nums"] }]} maxFontSizeMultiplier={1.3} testID="allowance-headline"
        accessibilityRole="header">{v.headline}</Text>
      <Text style={[type.small, { marginTop: space(1) }]} testID="allowance-reset">{v.reset}</Text>
      <Meter value={v.fraction} tone={v.tone} label="Today's allowance" />
      {v.used ? <Text style={[type.small, { marginTop: space(2), fontVariant: ["tabular-nums"] }]} testID="allowance-used">{v.used}</Text> : null}
      <Text style={[type.small, { marginTop: space(3) }]} testID="allowance-counts">{`${tr(ALLOWANCE_COUNTS)} ${tr(ALLOWANCE_NOT_COUNTED)}`}</Text>
      {v.canUpgrade && !isSelfHosted() ? (
        <Button title={tr("Get a bigger allowance")} kind="secondary" size="sm" style={{ alignSelf: "flex-start", marginTop: space(3) }}
          onPress={() => router.push("/billing")} testID="allowance-upgrade" />
      ) : null}
    </Card>
  );
}

/** One row inside the Plan & billing card: the amount left and the reset, opening Settings → Usage. */
export function AllowanceRow({ usage }: { usage: PlanUsage | null | undefined }) {
  const router = useRouter();
  const v = allowanceView(usage);
  if (!v) return null;
  // Amount, then the reset on its own line. In Arabic, Persian and Hebrew each line starts with a right-to-left mark: the
  // row's text otherwise took a left-to-right base and put the two clauses in the wrong order.
  const rtl = isRtlLocale() ? "\u200F" : "";
  return (
    <>
      <View style={{ height: 0.5, backgroundColor: colors.border, marginTop: space(4), marginBottom: space(1) }} />
      <Row icon="speedometer-outline" title={tr("Today's allowance")} subtitle={`${rtl}${v.headline}\n${rtl}${v.reset}`} onPress={() => router.push("/settings/usage" as never)} testID="billing-allowance" />
    </>
  );
}
