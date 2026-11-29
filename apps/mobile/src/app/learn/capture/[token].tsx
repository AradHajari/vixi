// Phone as camera, in the app (contract §2.3, §7): opened from a scanned QR, the Scan button, or the universal
// link https://tavix.dev/c/<token>. No sign-in needed: the token is the credential. Each photo uploads as it is
// taken (so it appears on the laptop right away); retake and delete keep the laptop in sync; Done ends the session.
import { Ionicons } from "@expo/vector-icons";
import type { CapturePublic } from "@hermes/protocol";
import { File } from "expo-file-system";
import { haptics } from "@/lib/haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CameraPane, type Photo } from "@/components/learn/CameraPane";
import { Ring } from "@/components/learn/kit";
import { TITLE_MAX_SCALE, Button } from "@/components/ui";
import { edu, errorText } from "@/lib/learn/api";
import { addShot, mimeOf, patchShot, pendingShots, removeShot, retakeShot, type Shot } from "@/lib/learn/pages";
import { colors, space, type, themed } from "@/theme";

async function bytesOf(uri: string): Promise<ArrayBuffer> {
  if (Platform.OS === "web") return (await fetch(uri)).arrayBuffer();
  return new File(uri).arrayBuffer();
}

export default function Capture() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [info, setInfo] = useState<CapturePublic | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [finishing, setFinishing] = useState(false);
  const [done, setDone] = useState(false);
  const live = useRef(shots);
  live.current = shots;

  useEffect(() => {
    edu.capturePublic(token).then((i) => {
      if (i.status !== "open") setError(i.status === "expired" ? "This capture link expired. Show a new QR code on your laptop." : "This capture session was closed on your laptop.");
      setInfo(i);
    }, (e) => setError(errorText(e)));
  }, [token]);

  const inflight = useRef(new Map<string, Promise<boolean>>());
  const upload = (s: Shot): Promise<boolean> => {
    const run = (async () => {
      setShots((l) => patchShot(l, s.key, { status: "uploading", error: undefined }));
      try {
        const { itemId } = await edu.captureUpload(token, await bytesOf(s.uri), mimeOf(s.uri));
        // A page deleted or retaken while it was uploading: remove the stray upload.
        if (!live.current.some((x) => x.key === s.key)) { void edu.captureDelete(token, itemId).catch(() => undefined); return true; }
        setShots((l) => patchShot(l, s.key, { status: "sent", itemId }));
        return true;
      } catch (e) {
        setShots((l) => patchShot(l, s.key, { status: "error", error: errorText(e) }));
        if (/expired|closed/i.test(errorText(e))) setError(errorText(e));
        return false;
      } finally { inflight.current.delete(s.key); }
    })();
    inflight.current.set(s.key, run);
    return run;
  };
  const onPhoto = (p: Photo) => {
    const next = addShot(live.current, p, info?.max ?? 30);
    if (next === live.current) return;
    setShots(next);
    void upload(next[next.length - 1]!);
  };
  const onRetake = (key: string, p: Photo) => {
    const r = retakeShot(live.current, key, p);
    setShots(r.list);
    if (r.replaced?.itemId) void edu.captureDelete(token, r.replaced.itemId).catch(() => undefined);
    const fresh = r.list.find((x) => !live.current.some((y) => y.key === x.key));
    if (fresh) void upload(fresh);
  };
  const onDelete = (key: string) => {
    const s = live.current.find((x) => x.key === key);
    setShots(removeShot(live.current, key));
    if (s?.itemId) void edu.captureDelete(token, s.itemId).catch(() => undefined);
  };
  const finish = async () => {
    setFinishing(true);
    try {
      for (const sh of pendingShots(live.current)) if (!inflight.current.has(sh.key)) void upload(sh);
      const ok = (await Promise.all([...inflight.current.values()])).every(Boolean);
      if (!ok) return;
      await edu.captureDone(token);
      haptics.success();
      setDone(true);
    } catch (e) { setError(errorText(e)); } finally { setFinishing(false); }
  };
  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));

  if (done || error || !info) {
    return (
      <View style={[s.center, { paddingTop: insets.top, paddingBottom: insets.bottom + space(6) }]} testID={done ? "capture-done" : error ? "capture-error" : "capture-loading"}>
        {!info && !error ? <ActivityIndicator color={colors.textDim} /> : (
          <>
            {done ? <Ring pct={1} size={120} color={colors.success}><Ionicons name="checkmark" size={46} color={colors.success} /></Ring>
              : <Ionicons name="time-outline" size={46} color={colors.textDim} />}
            <Text style={[type.title, { marginTop: space(5), textAlign: "center" }]} maxFontSizeMultiplier={TITLE_MAX_SCALE}>{done ? "Sent to your laptop" : "Can't use this link"}</Text>
            <Text style={[type.small, { marginTop: space(2), textAlign: "center" }]}>
              {done ? `${shots.length} photo${shots.length === 1 ? "" : "s"} went to ${info?.targetLabel ?? "Vixi AI"}. You can put your phone down.` : error}
            </Text>
            <Button title="Done" onPress={close} style={{ marginTop: space(8), alignSelf: "stretch" }} testID="capture-close" />
          </>
        )}
      </View>
    );
  }

  const sent = shots.filter((x) => x.status === "sent").length;
  return (
    <CameraPane shots={shots} onPhoto={onPhoto} onRetake={onRetake} onDelete={onDelete} max={info.max - info.count}
      top={(
        <View style={s.top}>
          <Pressable onPress={close} hitSlop={10} accessibilityLabel="Close" testID="capture-x"><Ionicons name="close" size={26} color="#fff" /></Pressable>
          <View style={{ flex: 1, alignItems: "center" }}>
            <Text style={s.topTitle}>Vixi AI camera</Text>
            <Text style={s.topSub} numberOfLines={1} testID="capture-target">{`Sending to ${info.targetLabel}`}</Text>
          </View>
          <View style={{ width: 26 }} />
        </View>
      )}
      action={(
        <View style={{ paddingHorizontal: space(5) }}>
          <Button title={shots.length ? `Done · send ${shots.length}` : "Take a photo to start"} disabled={!shots.length} busy={finishing} onPress={() => void finish()} testID="capture-send"
            icon={shots.length ? "paper-plane" : undefined} />
          {shots.length ? <Text style={s.status} testID="capture-status">{sent === shots.length ? "All photos are on your laptop" : `${sent} of ${shots.length} uploaded`}</Text> : null}
        </View>
      )} />
  );
}

const s = themed(() => StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: space(8), backgroundColor: colors.bg },
  top: { flexDirection: "row", alignItems: "center", paddingHorizontal: space(4), paddingVertical: space(2) },
  topTitle: { color: "#fff", fontSize: 16, fontWeight: "600" },
  topSub: { color: "rgba(255,255,255,0.75)", fontSize: 13 },
  status: { color: "rgba(255,255,255,0.8)", fontSize: 13, textAlign: "center", marginTop: space(2) },
}));
