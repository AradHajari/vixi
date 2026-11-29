// First-run sheet. A new account first answers "What would you like help with?" (interest chips, saved on the account in
// settings.onboarding, so the web and other devices never ask again; docs/qa/2026-10-29/fixes/onboarding-starters.md),
// then sees "What Vixi can do" (device tips, seen per device). Opens again from Settings. Dismiss any time.
import { spotlightSupported } from "@hermes/spotlight";
import { INTERESTS, type Interest } from "@hermes/protocol";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { Button, FilterChip, IconTile, Sheet, SheetOption, Stagger } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { tipsFor, type Tip } from "@/lib/onboarding";
import { closeWhatTutiCanDo, onboardingPrefs, useManualOpen } from "@/lib/onboardingStore";
import { spotlightPrefs } from "@/lib/spotlight";
import { setState, useStore } from "@/lib/store";
import { colors, font, size, space, themed, type, weight } from "@/theme";

const INTEREST_LABEL: Record<Interest, { label: string }> = {
  email: { label: "Email & calendar" }, work: { label: "Work & teams" }, travel: { label: "Travel" },
  research: { label: "Research & shopping" }, writing: { label: "Writing" }, files: { label: "Docs & spreadsheets" },
  coding: { label: "Coding" }, school: { label: "School & learning" }, home: { label: "Home & life" },
};

export function WhatTutiCanDo() {
  const router = useRouter();
  const signedIn = useStore((s) => s.signedIn);
  const onboarding = useStore((s) => s.settings?.onboarding);
  const hasChats = useStore((s) => s.sessions.length > 0);
  const prefs = onboardingPrefs.use();
  const spot = spotlightPrefs.use();
  const manual = useManualOpen();
  const [ready, setReady] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [picked, setPicked] = useState<Interest[]>([]);
  useEffect(() => { void onboardingPrefs.ready().then(() => setReady(true)); }, []);
  // The account-level welcome (an older server without settings.onboarding never asks).
  // An account that already has chats is not asked (the web marks it seen).
  const askInterests = signedIn && !answered && !hasChats && !!onboarding && onboarding.seenAt === null;
  const open = manual || (signedIn && ready && (!prefs.seen || askInterests));
  const tips = tipsFor({ platform: Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "web", spotlight: spotlightSupported() });

  const finishInterests = (interests: Interest[]) => {
    setAnswered(true);
    const ob = { seenAt: new Date().toISOString(), interests };
    setState((s) => (s.settings ? { settings: { ...s.settings, onboarding: ob } } : {}));
    hermes.updateSettings({ onboarding: ob }).then((saved) => setState({ settings: saved }), () => undefined);
    if (prefs.seen && !manual) closeWhatTutiCanDo();
  };
  const act = (t: Tip) => {
    if (t.action === "spotlight") { spotlightPrefs.set({ enabled: !spot.enabled, includePreviews: false }); return; }
    closeWhatTutiCanDo();
    if (t.action === "scan") router.push("/scan");
    else if (t.action === "computers") router.push("/computers");
  };
  const close = () => { if (askInterests) finishInterests(picked); closeWhatTutiCanDo(); };

  if (askInterests && open) {
    return (
      <Sheet open onClose={close} title="Hi, I'm Vixi" testID="first-run-interests" scroll={false}
        footer={(
          <View style={{ flexDirection: "row", gap: space(2), marginBottom: space(2) }}>
            <Button title="Skip" kind="ghost" onPress={() => { finishInterests([]); closeWhatTutiCanDo(); }} testID="interests-skip" />
            <Button title="Continue" onPress={() => { finishInterests(INTERESTS.filter((i) => picked.includes(i))); closeWhatTutiCanDo(); }} testID="interests-continue" style={{ flex: 1 }} />
          </View>
        )}>
        <Text style={[type.body, styles.lead]}>What would you like help with? Pick a few.</Text>
        <View style={styles.chips}>
          {INTERESTS.map((i, n) => {
            const on = picked.includes(i);
            return (
              <Stagger key={i} i={n}>
                <FilterChip testID={`interest-${i}`} label={INTEREST_LABEL[i].label} selected={on} onPress={() => setPicked((cur) => (on ? cur.filter((x) => x !== i) : [...cur, i]))} />
              </Stagger>
            );
          })}
        </View>
        {/* One welcome sheet: interests first, the device tips right below, a single Continue (no second sheet behind it). */}
        <Text style={styles.label} accessibilityRole="header">What Vixi can do</Text>
        {tips.slice(0, 3).map((t) => (
          <View key={t.id} style={styles.tip} testID={`welcome-tip-${t.id}`}>
            <IconTile icon={t.icon as never} size={32} color={colors.textDim} />
            <Text style={[type.body, { flex: 1 }]} numberOfLines={2}>{t.title}</Text>
          </View>
        ))}
        <Text style={[type.caption, { color: colors.textDim, marginTop: space(2), paddingHorizontal: space(1) }]}>You can open this again from Settings.</Text>
      </Sheet>
    );
  }

  return (
    <Sheet open={open} onClose={closeWhatTutiCanDo} title="What Vixi can do" testID="what-tuti-can-do"
      footer={<Button title="Got it" onPress={closeWhatTutiCanDo} testID="tips-done" style={{ marginBottom: space(2) }} />}>
      <Text style={[type.body, styles.lead, { paddingHorizontal: space(1) }]}>A few things worth knowing. You can open this again from Settings.</Text>
      {tips.map((t, n) => (
        <Stagger key={t.id} i={n}>
          <SheetOption icon={t.icon as never} label={t.title} testID={`tip-${t.id}`}
            description={t.action === "spotlight" ? `${t.body} ${spot.enabled ? "On. Tap to turn off" : "Tap to turn on"}` : t.body}
            onPress={() => (t.action ? act(t) : undefined)} selected={t.action === "spotlight" ? spot.enabled : undefined}
            right={t.action && t.action !== "spotlight" ? <Text style={styles.action}>{t.action === "scan" ? "Open scanner" : "Open Computers"}</Text> : undefined} />
        </Stagger>
      ))}
    </Sheet>
  );
}

const styles = themed(() => StyleSheet.create({
  lead: { color: colors.textDim, marginTop: -space(1), marginBottom: space(4), paddingHorizontal: space(1) },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space(2), paddingHorizontal: space(1) },
  label: { fontSize: size.label, lineHeight: 18, fontWeight: weight.semibold, fontFamily: font.text, color: colors.textDim, marginTop: space(6), marginBottom: space(1), paddingHorizontal: space(1) },
  tip: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 44, paddingHorizontal: space(1) },
  action: { color: colors.accentStrong, fontWeight: weight.medium, fontSize: size.label, fontFamily: font.text },
}));
