// Pair a computer by scanning the QR code its Vixi AI app shows (hermes://pair?code=ABCD-2345 on a Mac, the website's
// /app/connections?pair=… link on Windows and Linux). The scan only reads the code; nothing connects until you see the
// computer's name and tap Connect (the same approve step as typing the code).
import { Ionicons } from "@expo/vector-icons";
import { HermesApiError, normalizePairCode, pairCodeFrom } from "@hermes/client";
import type { PairInfo } from "@hermes/protocol";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TITLE_MAX_SCALE, Button, Card, IconTile, Press, styles as ui } from "@/components/ui";
import { confirmWithBiometrics } from "@/lib/biometric";
import { UpgradeNote } from "@/components/UpgradeNote";
import { pairConfirmPrompt, pairFailure, pairLimitMessage } from "@/lib/computers";
import { hermes } from "@/lib/hermes";
import { getState, refreshComputers, refreshConnections, useStore } from "@/lib/store";
import { colors, font, radius, size, space, themed, type, weight } from "@/theme";
import { sanitizeServerCopy } from "@/lib/policy";

/** Where the code was requested from (pair/info `requester`; absent on older servers): "203.0.113.7 · Chrome on macOS". */
function requestedFrom(info: PairInfo): string {
  const r = (info as PairInfo & { requester?: { ip?: string | null; agent?: string | null } | null }).requester;
  return [r?.ip, r?.agent].filter(Boolean).join(" · ");
}

type Step = { kind: "scan" } | { kind: "confirm"; code: string; info: PairInfo } | { kind: "done"; name: string };

export default function PairMac() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ code?: string }>();
  const [perm, request] = useCameraPermissions();
  const [step, setStep] = useState<Step>({ kind: "scan" });
  const [hint, setHint] = useState<string | null>(null);
  const [upgrade, setUpgrade] = useState<string | null>(null);   // the plan allows one computer: the server's words + an Upgrade button
  const [busy, setBusy] = useState(false);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const plan = useStore((st) => st.billing?.plan);
  const computers = useStore((st) => st.computers);
  const handled = useRef(false);
  // Back from /billing with a new plan: drop the old limit note so Connect is the only thing left to press.
  // The confirm screen's limit comes from the server (pair/info), so it is asked again too.
  const codeRef = useRef<string | null>(null);
  useEffect(() => {
    setUpgrade(null);
    const code = codeRef.current;
    if (code) hermes.pairInfo(code).then((info) => setStep((cur) => (cur.kind === "confirm" && cur.code === code ? { kind: "confirm", code, info } : cur))).catch(() => undefined);
  }, [plan]);
  // The configured web host (staging, self-hosted) so the desktop app's website QR scans there too.
  const [webHost, setWebHost] = useState<string | null>(null);
  useEffect(() => {
    hermes.config().then((c) => { try { setWebHost(new URL(c.webUrl).hostname); } catch { /* no web host */ } }).catch(() => undefined);
  }, []);

  const accept = async (data: string) => {
    if (handled.current) return;
    const code = pairCodeFrom(data, webHost ? [webHost] : []);
    if (!code) { setHint("That's not a Vixi AI pairing code. Open the Vixi AI app on your computer and show its code."); return; }
    handled.current = true;
    setHint(null); setBusy(true);
    try {
      const info = await hermes.pairInfo(code);
      if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      codeRef.current = code;
      setStep({ kind: "confirm", code, info });
    } catch (e) {
      handled.current = false;
      setHint(e instanceof HermesApiError && e.status === 404 ? "That code expired or is wrong. Show a fresh one on your computer." : e instanceof Error ? sanitizeServerCopy(e.message, Platform.OS) : "Couldn't check that code.");
    } finally { setBusy(false); }
  };
  // Opened from a link (the phone camera scanned the computer's QR): confirm the same way.
  useEffect(() => { if (params.code) void accept(String(params.code)); }, [params.code]); // eslint-disable-line react-hooks/exhaustive-deps

  const connect = async (code: string, name: string, target?: { platform?: string; os?: string }) => {
    setBusy(true); setHint(null); setUpgrade(null);
    try {
      // Free plan with a computer already: say so now instead of asking for Face ID first. The server that enforces
      // the limit is asked again (a stale screen, a plan changed elsewhere); a failed check never blocks pairing.
      const fresh = await hermes.pairInfo(code).catch(() => null);
      if (fresh?.limit) { setUpgrade(fresh.limit.message); return; }
      if (getState().computers === null) await refreshComputers();
      const st = getState();
      const limit = pairLimitMessage(st.billing?.plan, st.computers, target);
      if (limit) { setUpgrade(limit); return; }
      // Pairing hands this computer the agent's terminal and file traffic: a tap on a link is not enough (security review M12).
      const ok = Platform.OS === "web" ? { ok: true as const } : await confirmWithBiometrics(pairConfirmPrompt(name));   // no biometrics API on web
      if (!ok.ok) { setHint(ok.message); return; }
      const r = await hermes.approveNode(code);
      void refreshComputers(); void refreshConnections();
      setStep({ kind: "done", name: r.name });
    } catch (e) {
      const f = pairFailure(e, Platform.OS);
      if (f.upgrade) setUpgrade(f.text); else setHint(f.text);
    }
    finally { setBusy(false); }
  };
  const close = () => (router.canGoBack() ? router.back() : router.replace("/computers"));

  if (step.kind !== "scan") {
    const confirm = step.kind === "confirm";
    // The server's answer shown before any tap; the tap-time check and a 403 land in the same slot.
    const limit = confirm ? (upgrade ?? step.info.limit?.message ?? pairLimitMessage(plan, computers, step.info)) : null;
    return (
      <View style={[s.sheet, { paddingTop: insets.top + space(12), paddingBottom: insets.bottom + space(4) }]} testID="pair-mac-confirm">
        <IconTile icon={confirm ? "laptop-outline" : "checkmark"} size={44} color={confirm ? colors.text : colors.successText} style={{ alignSelf: "center" }} />
        {confirm ? (
          <>
            <Text style={[type.title2, { textAlign: "center", marginTop: space(4) }]} testID="pair-mac-name" maxFontSizeMultiplier={TITLE_MAX_SCALE}>{step.info.name}</Text>
            <Text style={[type.body, { color: colors.textDim, textAlign: "center", marginTop: space(2) }]}>
              wants to connect to your Vixi AI. Only connect a computer you are sitting at and trust. It will be able to run Vixi's work on that computer, and asks you before it acts.
            </Text>
            <Card style={{ marginTop: space(6), alignItems: "center" }}>
              <Text style={type.small}>Code on that computer</Text>
              <Text style={s.code} selectable maxFontSizeMultiplier={TITLE_MAX_SCALE}>{step.code}</Text>
            </Card>
            <Text style={[type.small, { textAlign: "center", marginTop: space(3), color: colors.text, fontWeight: "600" }]} testID="pair-mac-warning">
              Only allow this if you just started connecting a device yourself.
            </Text>
            {requestedFrom(step.info) ? <Text style={[type.small, { textAlign: "center", marginTop: space(1) }]} testID="pair-mac-requester">Requested from {requestedFrom(step.info)}</Text> : null}
            {hint ? <Text style={[type.small, { color: colors.dangerText, marginTop: space(3), textAlign: "center" }]} accessibilityLiveRegion="polite">{hint}</Text> : null}
            {limit ? <View style={{ marginTop: space(4) }}><UpgradeNote message={limit} /></View> : null}
            <Button title="Connect" icon="link" kind={limit ? "secondary" : "primary"} busy={busy} style={{ marginTop: limit ? space(2) : space(6) }} onPress={() => void connect(step.code, step.info.name, step.info)} testID="pair-mac-connect" />
            <Button title="Not now" kind="ghost" style={{ marginTop: space(2) }} onPress={close} testID="pair-mac-cancel" />
          </>
        ) : (
          <>
            <Text style={[type.title2, { textAlign: "center", marginTop: space(4) }]} testID="pair-mac-done" maxFontSizeMultiplier={TITLE_MAX_SCALE}>{step.name} is connected</Text>
            <Text style={[type.body, { color: colors.textDim, textAlign: "center", marginTop: space(2) }]}>Finish setting up in the Vixi AI app on that computer if it asks for permissions.</Text>
            <Button title="Done" style={{ marginTop: space(6) }} onPress={() => router.replace("/computers")} testID="pair-mac-finish" />
          </>
        )}
      </View>
    );
  }

  return (
    <View style={s.fill} testID="pair-mac-scan">
      {perm?.granted ? <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={(r) => void accept(r.data)} /> : null}
      <View style={[s.top, { paddingTop: insets.top + space(2) }]}>
        <Pressable onPress={close} hitSlop={10} accessibilityRole="button" accessibilityLabel="Back" testID="pair-mac-close" style={{ width: 44, height: 44, justifyContent: "center" }}><Ionicons name="chevron-back" size={24} color="#fff" /></Pressable>
      </View>
      <View style={s.middle} pointerEvents="box-none">
        <View style={s.frame} />
        <Text style={s.title}>Scan the code on your computer</Text>
        <Text style={s.sub}>{"Open the Vixi AI app on your Mac or PC. When it shows a code, point your phone at the QR code."}</Text>
        {hint ? <Text style={s.hint} testID="pair-mac-hint">{hint}</Text> : null}
        {perm && !perm.granted ? (
          // On the always-dark scanner the primary is white, whatever the theme.
          <Press onPress={() => void request()} accessibilityLabel="Allow camera" style={[ui.btn, { marginTop: space(5), alignSelf: "stretch", backgroundColor: "#FFFFFF" }]} testID="pair-mac-allow">
            <Text style={[ui.btnText, { color: "#0B0B10" }]}>Allow camera</Text>
          </Press>
        ) : null}
      </View>
      <KeyboardAvoidingView behavior="padding" style={[s.bottom, { paddingBottom: insets.bottom + space(4) }]}>
        {typing ? (
          <View style={s.linkRow}>
            <TextInput value={typed} onChangeText={setTyped} placeholder="ABCD-2345" placeholderTextColor="rgba(255,255,255,0.5)" autoCapitalize="characters" autoCorrect={false}
              style={s.linkInput} testID="pair-mac-code" onSubmitEditing={() => void accept(typed)} returnKeyType="go" autoFocus />
            <Pressable onPress={() => void accept(typed)} style={s.go} accessibilityLabel="Check code" testID="pair-mac-code-go" disabled={!normalizePairCode(typed) || busy}>
              <Ionicons name="arrow-forward" size={20} color="#0B0B10" />
            </Pressable>
          </View>
        ) : (
          <Pressable onPress={() => setTyping(true)} hitSlop={8} testID="pair-mac-type" accessibilityRole="button" style={s.typePill}><Text style={s.typeLink}>Type the code instead</Text></Pressable>
        )}
      </KeyboardAvoidingView>
    </View>
  );
}

// The scanner sits on the camera (always dark): white text and translucent controls, whatever the theme.
const s = themed(() => StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#000" },
  sheet: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: space(6) },
  code: { fontFamily: font.mono, fontSize: size.h1, lineHeight: 36, letterSpacing: 2, color: colors.text, marginTop: space(1) },
  top: { paddingHorizontal: space(2) },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: space(8) },
  frame: { width: 240, height: 240, borderRadius: radius.xl, borderWidth: 2, borderColor: "rgba(255,255,255,0.9)" },
  title: { ...type.title3, color: "#fff", marginTop: space(6), textAlign: "center" },
  sub: { ...type.body, color: "rgba(255,255,255,0.72)", marginTop: space(2), textAlign: "center" },
  hint: { ...type.small, color: "#FFD27A", marginTop: space(3), textAlign: "center" },
  bottom: { alignItems: "center", paddingHorizontal: space(4) },
  typeLink: { color: "#fff", fontWeight: weight.semibold, fontSize: size.read, fontFamily: font.text },
  typePill: { minHeight: 44, paddingHorizontal: space(5), borderRadius: radius.field, backgroundColor: "rgba(255,255,255,0.16)", alignItems: "center", justifyContent: "center", alignSelf: "center" },
  linkRow: { flexDirection: "row", alignItems: "center", gap: space(2), alignSelf: "stretch" },
  linkInput: { flex: 1, height: 44, borderRadius: radius.field, paddingHorizontal: space(4), color: "#fff", fontSize: size.input, fontFamily: font.mono, backgroundColor: "rgba(255,255,255,0.16)" },
  go: { width: 44, height: 44, borderRadius: radius.field, backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center" },
}));
