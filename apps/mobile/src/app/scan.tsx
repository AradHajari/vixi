// Scan: one camera for pages and codes. The shutter photographs a page (several allowed); a QR code in view opens a
// card that proposes what to do with it. Done hands the pages to the chat that opened the scanner as attachments with
// suggestion chips. The camera is on only while this screen is open, and nothing leaves the phone until the user sends.
import { Ionicons } from "@expo/vector-icons";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Press } from "@/components/ui";
import { API_URL, EDGE_URL } from "@/lib/config";
import { captureRoute } from "@/lib/learn/links";
import type { PickedFile } from "@/lib/useAttachments";
import { MAX_SCAN_PAGES, SCAN_QUALITY, addPage, classifyCode, codeSuggestions, fitScan, isNewCode, pageSuggestions, scanFileName, type ScannedCode, type Suggestion } from "@/lib/scan";
import { setScanDraft } from "@/lib/scanDraft";
import { colors, font, radius, size, space, themed, type, weight } from "@/theme";

const origins = () => [API_URL, EDGE_URL].filter(Boolean);
interface Page { uri: string; w: number; h: number }

/** Resizes a page photo to at most MAX_SCAN_EDGE and re-encodes it as JPEG; falls back to the original on failure. */
async function prepare(p: Page, name: string): Promise<PickedFile> {
  try {
    const size = fitScan(p.w, p.h);
    const ctx = ImageManipulator.manipulate(p.uri);
    if (size) ctx.resize(size);
    const ref = await ctx.renderAsync();
    const out = await ref.saveAsync({ format: SaveFormat.JPEG, compress: SCAN_QUALITY });
    return { uri: out.uri, name, mime: "image/jpeg" };
  } catch {
    return { uri: p.uri, name, mime: "image/jpeg" };
  }
}

export default function Scan() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [perm, request] = useCameraPermissions();
  const cam = useRef<CameraView>(null);
  const [pages, setPages] = useState<Page[]>([]);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<ScannedCode | null>(null);
  const dismissed = useRef<string | null>(null);
  const seen = useRef<string | null>(null);

  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));
  const buzz = (ok = false) => { if (Platform.OS !== "web") void (ok ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success) : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)); };

  const onCode = (data: string) => {
    if (code || !isNewCode(data, seen.current, dismissed.current)) return;
    seen.current = data;
    const c = classifyCode(data, origins());
    if (c.kind === "class" && c.token) { buzz(true); router.replace(captureRoute(c.token) as never); return; }
    buzz(true);
    setCode(c);
  };
  const keepScanning = () => { dismissed.current = code?.raw ?? null; seen.current = null; setCode(null); };
  const pickSuggestion = (c: ScannedCode, s: Suggestion) => {
    setScanDraft({ files: [], text: s.prompt, suggestions: codeSuggestions(c) });
    close();
  };
  const openLink = (c: ScannedCode) => {
    if (!c.openUrl) return;
    const go = () => void Linking.openURL(c.openUrl!).catch(() => Alert.alert("Couldn't open it", "No app on this phone can open that."));
    if (c.insecure) Alert.alert("Not a secure link", "This link doesn't use https. Open it anyway?", [{ text: "Cancel", style: "cancel" }, { text: "Open", onPress: go }]);
    else go();
  };

  const shoot = async () => {
    if (!cam.current || busy || pages.length >= MAX_SCAN_PAGES) return;
    setBusy(true);
    try {
      buzz();
      const pic = await cam.current.takePictureAsync({ quality: 0.9, exif: false });
      if (pic) setPages((cur) => addPage(cur, { uri: pic.uri, w: pic.width, h: pic.height }));
    } catch (e) {
      Alert.alert("Couldn't take the photo", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };
  const library = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, quality: 1, selectionLimit: Math.max(1, MAX_SCAN_PAGES - pages.length) });
    if (r.canceled) return;
    setPages((cur) => r.assets.reduce((acc, a) => addPage(acc, { uri: a.uri, w: a.width, h: a.height }), cur));
  };
  const done = async () => {
    if (!pages.length || busy) return;
    setBusy(true);
    const at = new Date();
    const files = await Promise.all(pages.map((p, i) => prepare(p, scanFileName(at, i + 1, pages.length))));
    setScanDraft({ files, text: "", suggestions: pageSuggestions(files.length) });
    setBusy(false);
    close();
  };

  const topBar = (
    <View style={[s.top, { paddingTop: insets.top + space(2) }]}>
      <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Close" testID="scan-close" style={s.round}><Ionicons name="close" size={22} color={WHITE} /></Pressable>
      <Text style={s.topTitle}>Scan</Text>
      <View style={{ width: 44 }} />
    </View>
  );

  if (!perm) return <View style={[s.fill, { alignItems: "center", justifyContent: "center" }]} testID="scan-screen"><View style={s.permIcon}><Ionicons name="scan-outline" size={22} color={WHITE} /></View></View>;

  if (!perm.granted) {
    return (
      <View style={s.fill} testID="scan-screen">
        {topBar}
        <View style={s.permBox} testID="scan-denied">
          <View style={s.permIcon}><Ionicons name="scan-outline" size={22} color={WHITE} /></View>
          <Text style={[type.title3, s.center, { marginTop: space(4) }]}>{perm.canAskAgain ? "Allow the camera to scan" : "Camera access is off"}</Text>
          <Text style={[type.body, s.center, { color: "rgba(255,255,255,0.72)", marginTop: space(1), marginBottom: space(4) }]}>
            {perm.canAskAgain
              ? "Vixi AI uses the camera only while this screen is open, to photograph pages and read QR codes. Nothing leaves your phone until you send it."
              : "Turn on the camera for Vixi AI in Settings to scan pages and QR codes. You can still choose a photo from your library."}
          </Text>
          {perm.canAskAgain
            ? <StageButton title="Allow camera" onPress={() => void request()} quiet={!!pages.length} testID="scan-allow" />
            : <StageButton title="Open Settings" onPress={() => void Linking.openSettings()} quiet={!!pages.length} testID="scan-settings" />}
          <StageButton title="Choose photos instead" quiet onPress={() => void library()} testID="scan-library" />
          {pages.length ? <StageButton title={`Attach ${pages.length} ${pages.length === 1 ? "photo" : "photos"}`} onPress={() => void done()} busy={busy} testID="scan-done" /> : null}
        </View>
      </View>
    );
  }

  return (
    <View style={s.fill} testID="scan-screen">
      <CameraView ref={cam} style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={code ? undefined : (r) => onCode(r.data)} />
      {topBar}
      <View style={s.middle} pointerEvents="none">
        {!pages.length && !code ? <Text style={s.hint} testID="scan-empty">Line up a page and tap the shutter, or point at a QR code.</Text> : null}
      </View>

      {code ? (
        <View style={[s.card, { marginBottom: insets.bottom + space(3) }]} testID="scan-code-card">
          <Text style={s.cardKind}>{code.title}</Text>
          <Text style={s.cardTitle} numberOfLines={2}>{code.detail}</Text>
          {code.insecure ? <Text style={s.cardWarn}>This link isn't secure (http).</Text> : null}
          {code.kind === "url" || code.kind === "text" ? <Text style={s.cardRaw} numberOfLines={2}>{code.raw}</Text> : null}
          <Text style={s.cardNote}>Nothing is sent until you send your message.</Text>
          <View style={s.chips}>
            {codeSuggestions(code).map((sg) => (
              <Pressable key={sg.id} onPress={() => pickSuggestion(code, sg)} style={s.chip} accessibilityRole="button" testID={`scan-code-${sg.id}`}><Text style={s.chipText}>{sg.label}</Text></Pressable>
            ))}
            {code.openUrl ? <Pressable onPress={() => openLink(code)} style={s.chip} accessibilityRole="button" testID="scan-code-open"><Text style={s.chipText}>{code.kind === "url" ? "Open link" : code.kind === "email" ? "Write email" : "Call"}</Text></Pressable> : null}
          </View>
          <Pressable onPress={keepScanning} hitSlop={8} accessibilityRole="button" style={{ alignSelf: "center", minHeight: 44, justifyContent: "center", marginTop: space(2), marginBottom: -space(2) }} testID="scan-code-dismiss"><Text style={s.link}>Keep scanning</Text></Pressable>
        </View>
      ) : (
        <View style={[s.bottom, { paddingBottom: insets.bottom + space(3) }]}>
          {pages.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space(2), paddingHorizontal: space(4) }} style={{ marginBottom: space(3) }} testID="scan-strip">
              {pages.map((p, i) => (
                <Pressable key={p.uri} onPress={() => setPages((cur) => cur.filter((_, j) => j !== i))} accessibilityRole="button" accessibilityLabel={`Remove page ${i + 1}`} testID="scan-page">
                  <Image source={{ uri: p.uri }} style={s.thumb} />
                  <View style={s.x}><Ionicons name="close" size={12} color={WHITE} /></View>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
          <View style={s.row}>
            <Pressable onPress={() => void library()} style={s.side} accessibilityRole="button" accessibilityLabel="Choose from photos" testID="scan-library"><View style={s.round}><Ionicons name="images-outline" size={22} color={WHITE} /></View></Pressable>
            <Pressable onPress={() => void shoot()} disabled={busy || pages.length >= MAX_SCAN_PAGES} style={[s.shutter, (busy || pages.length >= MAX_SCAN_PAGES) && { opacity: 0.5 }]} accessibilityRole="button" accessibilityLabel="Take photo of page" testID="scan-shutter"><View style={s.shutterIn} /></Pressable>
            {pages.length ? (
              <Pressable onPress={() => void done()} disabled={busy} style={s.doneBtn} accessibilityRole="button" accessibilityLabel={`Use ${pages.length} ${pages.length === 1 ? "page" : "pages"}`} testID="scan-done">
                {busy ? <ActivityIndicator color={WHITE} /> : <Text style={s.doneText}>Use {pages.length}</Text>}
              </Pressable>
            ) : <View style={s.side} />}
          </View>
          <Text style={s.privacy}>Photos stay on your phone until you send. Avoid scanning IDs, cards or medical papers unless you want Vixi to read them.</Text>
        </View>
      )}
    </View>
  );
}

// The camera stage is always dark (`colors.term`), in both themes: white icons, round 44 controls, one shutter.
const WHITE = "#FFFFFF";
const s = themed(() => StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.term },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space(3) },
  topTitle: { ...type.heading, color: WHITE },
  round: { width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.14)", alignItems: "center", justifyContent: "center" },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: space(8) },
  hint: { ...type.small, color: "rgba(255,255,255,0.9)", textAlign: "center", backgroundColor: "rgba(11,11,16,0.55)", paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.md, overflow: "hidden" },
  permBox: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: space(8) },
  permIcon: { width: 44, height: 44, borderRadius: radius.field, backgroundColor: "rgba(255,255,255,0.14)", alignItems: "center", justifyContent: "center" },
  center: { color: WHITE, textAlign: "center" },
  stageBtn: { minHeight: 44, borderRadius: radius.field, alignItems: "center", justifyContent: "center", paddingHorizontal: space(5), alignSelf: "stretch", marginTop: space(2) },
  stageBtnText: { fontSize: size.read, fontWeight: weight.semibold, fontFamily: font.text },
  bottom: { alignItems: "center" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", alignSelf: "stretch", paddingHorizontal: space(6) },
  side: { width: 72, height: 44, alignItems: "center", justifyContent: "center" },
  shutter: { width: 72, height: 72, borderRadius: 36, borderWidth: 4, borderColor: WHITE, alignItems: "center", justifyContent: "center" },
  shutterIn: { width: 56, height: 56, borderRadius: 28, backgroundColor: WHITE },
  doneBtn: { minWidth: 72, height: 44, borderRadius: 22, paddingHorizontal: space(3), backgroundColor: "rgba(255,255,255,0.14)", alignItems: "center", justifyContent: "center" },
  doneText: { color: WHITE, fontWeight: weight.semibold, fontSize: size.ui, fontFamily: font.text, fontVariant: ["tabular-nums"] },
  thumb: { width: 52, height: 68, borderRadius: radius.sm, backgroundColor: colors.termLine },
  x: { position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: 10, backgroundColor: "rgba(11,11,16,0.8)", alignItems: "center", justifyContent: "center" },
  privacy: { ...type.caption, color: "rgba(255,255,255,0.6)", textAlign: "center", marginTop: space(3), paddingHorizontal: space(6) },
  card: { marginHorizontal: space(4), padding: space(4), borderRadius: radius.lg, backgroundColor: "rgba(28,28,35,0.96)", borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.1)" },
  cardKind: { ...type.caption, color: "rgba(255,255,255,0.6)", fontWeight: weight.medium },
  cardTitle: { ...type.heading, color: WHITE, marginTop: space(1) },
  cardRaw: { ...type.small, color: "rgba(255,255,255,0.65)", marginTop: space(1) },
  cardWarn: { ...type.small, color: colors.warning, marginTop: space(1) },
  cardNote: { ...type.caption, color: "rgba(255,255,255,0.55)", marginTop: space(2) },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space(2), marginTop: space(3) },
  chip: { height: 32, paddingHorizontal: space(3), justifyContent: "center", borderRadius: radius.full, backgroundColor: "rgba(255,255,255,0.14)" },
  chipText: { color: WHITE, fontWeight: weight.medium, fontSize: size.label, fontFamily: font.text },
  link: { color: WHITE, fontWeight: weight.medium, fontSize: size.ui, fontFamily: font.text },
}));

/** A button on the dark stage: white is the one primary there, the quiet kind is plain white text. */
function StageButton({ title, onPress, quiet, busy, testID }: { title: string; onPress: () => void; quiet?: boolean; busy?: boolean; testID?: string }) {
  return (
    <Press onPress={onPress} disabled={busy} busy={busy} dim={!busy} testID={testID} accessibilityLabel={title} style={[s.stageBtn, { backgroundColor: quiet ? "transparent" : WHITE }]}>
      {busy ? <ActivityIndicator color={colors.term} /> : <Text style={[s.stageBtnText, { color: quiet ? "rgba(255,255,255,0.8)" : colors.term }]}>{title}</Text>}
    </Press>
  );
}
