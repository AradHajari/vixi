// Full-bleed document camera (expo-camera) with a shutter, a strip of captured pages (tap one to retake or delete)
// and slots for the screen's own top bar and primary action. Used by phone capture and assignment submission.
import { Ionicons } from "@expo/vector-icons";
import { CameraView, useCameraPermissions } from "expo-camera";
import { haptics } from "@/lib/haptics";
import * as ImagePicker from "expo-image-picker";
import { useRef, useState, type ReactNode } from "react";
import { ActionSheetIOS, ActivityIndicator, Alert, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Shot } from "@/lib/learn/pages";
import { colors, radius, space, type, themed } from "@/theme";
import { Button } from "../ui";

export interface Photo { uri: string; w: number; h: number }

export function CameraPane({ shots, onPhoto, onRetake, onDelete, top, action, max = 30 }: {
  shots: Shot[];
  onPhoto: (p: Photo) => void;
  /** Retake replaces the page in place with the next photo. */
  onRetake?: (key: string, p: Photo) => void;
  onDelete?: (key: string) => void;
  top?: ReactNode;
  /** Primary action under the shutter row (Send, Next…). */
  action?: ReactNode;
  max?: number;
}) {
  const insets = useSafeAreaInsets();
  const [perm, request] = useCameraPermissions();
  const cam = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retaking, setRetaking] = useState<string | null>(null);

  const deliver = (p: Photo) => {
    if (retaking && onRetake) { onRetake(retaking, p); setRetaking(null); } else onPhoto(p);
  };
  const shoot = async () => {
    if (!cam.current || busy || (!retaking && shots.length >= max)) return;
    setBusy(true);
    try {
      haptics.commit();
      const pic = await cam.current.takePictureAsync({ quality: 0.7, exif: false });
      if (pic) deliver({ uri: pic.uri, w: pic.width, h: pic.height });
    } catch (e) {
      Alert.alert("Couldn't take the photo", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };
  const library = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: !retaking, quality: 0.8, selectionLimit: Math.max(1, max - shots.length) });
    if (r.canceled) return;
    for (const a of r.assets) deliver({ uri: a.uri, w: a.width, h: a.height });
  };
  const options = (s: Shot, i: number) => {
    const retake = () => { setRetaking(s.key); };
    const del = () => onDelete?.(s.key);
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions({ title: `Page ${i + 1}`, options: ["Retake", "Delete", "Cancel"], destructiveButtonIndex: 1, cancelButtonIndex: 2 }, (b) => { if (b === 0) retake(); if (b === 1) del(); });
    } else {
      Alert.alert(`Page ${i + 1}`, undefined, [{ text: "Cancel", style: "cancel" }, { text: "Delete", style: "destructive", onPress: del }, { text: "Retake", onPress: retake }]);
    }
  };

  if (!perm) return <View style={s.fill} />;
  if (!perm.granted) {
    return (
      <View style={[s.fill, { paddingTop: insets.top }]}>
        {top}
        <View style={s.permBox}>
          <View style={[s.round, { borderRadius: 12 }]}><Ionicons name="camera-outline" size={22} color="#fff" /></View>
          <Text style={[type.title3, { color: "#fff", marginTop: space(4), textAlign: "center" }]}>Allow the camera to photograph your pages</Text>
          <Text style={[type.body, { color: "rgba(255,255,255,0.7)", marginTop: space(1), textAlign: "center" }]}>Photos go only where this capture is headed.</Text>
          <Button title={perm.canAskAgain ? "Allow camera" : "Choose photos instead"} onPress={() => (perm.canAskAgain ? void request() : void library())} style={{ marginTop: space(5), alignSelf: "stretch" }} testID="camera-allow" />
          {perm.canAskAgain ? <Button title="Choose photos instead" kind="ghost" onPress={() => void library()} style={{ marginTop: space(2) }} /> : null}
        </View>
      </View>
    );
  }
  return (
    <View style={s.fill} testID="camera-pane">
      <CameraView ref={cam} style={StyleSheet.absoluteFill} facing="back" onCameraReady={() => setReady(true)} />
      <View style={[s.guide, { top: insets.top + 70, bottom: 230 + insets.bottom }]} pointerEvents="none" />
      <View style={{ paddingTop: insets.top }}>{top}</View>
      <View style={[s.bottom, { paddingBottom: insets.bottom + space(3) }]}>
        {retaking ? <Text style={s.retakeNote}>{`Retaking page ${shots.findIndex((x) => x.key === retaking) + 1}`}</Text> : null}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.strip} testID="camera-strip">
          {shots.map((sh, i) => (
            <Pressable key={sh.key} onPress={() => options(sh, i)} testID={`camera-shot-${i}`} accessibilityLabel={`Page ${i + 1}, ${sh.status}`} style={[s.thumb, retaking === sh.key && { borderColor: colors.warning }]}>
              <Image source={{ uri: sh.uri }} style={StyleSheet.absoluteFill} />
              <View style={s.thumbNum}><Text style={s.thumbNumText}>{i + 1}</Text></View>
              <View style={s.thumbState}>
                {sh.status === "uploading" ? <ActivityIndicator size="small" color="#fff" style={{ transform: [{ scale: 0.6 }] }} />
                  : sh.status === "sent" ? <Ionicons name="checkmark-circle" size={16} color={colors.success} />
                    : sh.status === "error" ? <Ionicons name="alert-circle" size={16} color={colors.danger} /> : null}
              </View>
            </Pressable>
          ))}
        </ScrollView>
        <View style={s.controls}>
          <Pressable onPress={() => void library()} style={s.side} accessibilityLabel="Choose from photos" testID="camera-library"><View style={s.round}><Ionicons name="images-outline" size={22} color="#fff" /></View></Pressable>
          <Pressable onPress={() => void shoot()} disabled={!ready || busy} style={s.shutter} accessibilityLabel="Take photo" testID="camera-shutter">
            <View style={[s.shutterIn, (!ready || busy) && { opacity: 0.5 }]} />
          </Pressable>
          <View style={s.side}><Text style={s.count} testID="camera-count">{`${shots.length}`}</Text><Text style={s.countLabel}>{shots.length === 1 ? "page" : "pages"}</Text></View>
        </View>
        {action}
      </View>
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.term },
  round: { width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.14)", alignItems: "center", justifyContent: "center" },
  permBox: { flex: 1, alignItems: "center", justifyContent: "center", padding: space(8) },
  guide: { position: "absolute", left: space(6), right: space(6), borderRadius: radius.lg, borderWidth: 1, borderColor: "rgba(255,255,255,0.45)", borderStyle: "dashed" },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: space(3), backgroundColor: "rgba(11,11,16,0.6)", gap: space(3) },
  retakeNote: { color: colors.warning, textAlign: "center", fontWeight: "500", fontSize: 13 },
  strip: { paddingHorizontal: space(4), gap: space(2), minHeight: 64 },
  thumb: { width: 48, height: 64, borderRadius: 8, overflow: "hidden", borderWidth: 1, borderColor: "rgba(255,255,255,0.6)", backgroundColor: colors.termLine },
  thumbNum: { position: "absolute", left: 3, top: 3, minWidth: 16, height: 16, borderRadius: 8, backgroundColor: "rgba(11,11,16,0.7)", alignItems: "center", justifyContent: "center" },
  thumbNumText: { color: "#fff", fontSize: 12, fontWeight: "600" },
  thumbState: { position: "absolute", right: 2, bottom: 2 },
  controls: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space(8) },
  side: { width: 56, height: 44, alignItems: "center", justifyContent: "center" },
  shutter: { width: 72, height: 72, borderRadius: 36, borderWidth: 4, borderColor: "#fff", alignItems: "center", justifyContent: "center" },
  shutterIn: { width: 56, height: 56, borderRadius: 28, backgroundColor: "#fff" },
  count: { color: "#fff", fontSize: 16, lineHeight: 20, fontWeight: "600", fontVariant: ["tabular-nums"] },
  countLabel: { color: "rgba(255,255,255,0.7)", fontSize: 12 },
}));
