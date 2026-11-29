// Scan: the Learn tab's QR scanner (expo-camera barcodes). A Vixi AI capture code (https://tavix.dev/c/<token>)
// opens the in-app capture screen; anything else gets a gentle "not a Vixi AI code".
import { Ionicons } from "@expo/vector-icons";
import { CameraView, useCameraPermissions } from "expo-camera";
import { haptics } from "@/lib/haptics";
import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/ui";
import { API_URL, EDGE_URL } from "@/lib/config";
import { captureRoute, captureTokenFrom } from "@/lib/learn/links";
import { colors, radius, space, type, themed } from "@/theme";

const origins = () => [API_URL, EDGE_URL].filter(Boolean);

export default function Scan() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [perm, request] = useCameraPermissions();
  const [hint, setHint] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const [link, setLink] = useState("");
  const handled = useRef(false);

  const accept = (data: string) => {
    if (handled.current) return;
    const tok = captureTokenFrom(data, origins());
    if (!tok) { setHint("That's not a Vixi AI code. Scan the QR shown under “Use phone camera” on your laptop."); return; }
    handled.current = true;
    haptics.success();
    router.replace(captureRoute(tok) as never);
  };

  return (
    <View style={s.fill} testID="scan-screen">
      {perm?.granted ? (
        <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={(r) => accept(r.data)} />
      ) : null}
      <View style={[s.top, { paddingTop: insets.top + space(2) }]}>
        <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} accessibilityLabel="Close" testID="scan-close" style={s.round}>
          <Ionicons name="close" size={22} color="#fff" />
        </Pressable>
      </View>
      <View style={s.middle} pointerEvents="box-none">
        <View style={s.frame} />
        <Text style={s.title}>Scan the code on your laptop</Text>
        <Text style={s.sub}>{"On tavix.dev, choose “Use phone camera” and point your phone at the QR code."}</Text>
        {hint ? <Text style={s.hint} testID="scan-hint">{hint}</Text> : null}
        {perm && !perm.granted ? <Button title="Allow camera" onPress={() => void request()} style={{ marginTop: space(5), alignSelf: "stretch" }} testID="scan-allow" /> : null}
      </View>
      <KeyboardAvoidingView behavior="padding" style={[s.bottom, { paddingBottom: insets.bottom + space(4) }]}>
        {typing ? (
          <View style={s.linkRow}>
            <TextInput value={link} onChangeText={setLink} placeholder="Paste the capture link" placeholderTextColor="rgba(255,255,255,0.5)" autoCapitalize="none" autoCorrect={false}
              style={s.linkInput} testID="scan-link" onSubmitEditing={() => accept(link)} returnKeyType="go" autoFocus />
            <Pressable onPress={() => accept(link)} style={s.go} accessibilityLabel="Open link" testID="scan-link-go"><Ionicons name="arrow-forward" size={20} color={colors.term} /></Pressable>
          </View>
        ) : (
          <Pressable onPress={() => setTyping(true)} hitSlop={8} testID="scan-type" accessibilityRole="button" accessibilityLabel="Type a link instead"><Text style={s.typeLink}>Type a link instead</Text></Pressable>
        )}
      </KeyboardAvoidingView>
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.term },
  top: { paddingHorizontal: space(3) },
  round: { width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.14)", alignItems: "center", justifyContent: "center" },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: space(8) },
  frame: { width: 240, height: 240, borderRadius: radius.xl, borderWidth: 2, borderColor: "rgba(255,255,255,0.9)" },
  title: { ...type.title3, color: "#fff", marginTop: space(6), textAlign: "center" },
  sub: { ...type.body, color: "rgba(255,255,255,0.75)", marginTop: space(1), textAlign: "center" },
  hint: { ...type.small, color: colors.warning, marginTop: space(3), textAlign: "center" },
  bottom: { alignItems: "center", paddingHorizontal: space(5) },
  typeLink: { color: "#fff", fontWeight: "500", fontSize: 14 },
  linkRow: { flexDirection: "row", alignItems: "center", gap: space(2), alignSelf: "stretch" },
  linkInput: { flex: 1, minHeight: 44, borderRadius: radius.field, paddingHorizontal: 14, fontSize: 16, color: "#fff", backgroundColor: "rgba(255,255,255,0.14)" },
  go: { width: 44, height: 44, borderRadius: 22, backgroundColor: "#fff", alignItems: "center", justifyContent: "center" },
}));
