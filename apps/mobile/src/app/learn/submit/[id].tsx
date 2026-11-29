// Submit written work with the camera (contract §2.2/2.3): photograph the pages (retake / delete / library),
// assign pages to questions, then upload through a capture session targeted at this submission and submit the
// page blobs with their question ids.
import { questionLabel, type Assignment } from "@hermes/protocol";
import { File } from "expo-file-system";
import { haptics } from "@/lib/haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { CameraPane, type Photo } from "@/components/learn/CameraPane";
import { k, LearnHeader, Loading, ProgressBar } from "@/components/learn/kit";
import { Button, tap } from "@/components/ui";
import { edu, errorText } from "@/lib/learn/api";
import { addShot, defaultAssignment, mimeOf, removeShot, retakeShot, toggleQuestion, unassigned, type Shot } from "@/lib/learn/pages";
import { colors, radius, space, type, themed } from "@/theme";

async function bytesOf(uri: string): Promise<ArrayBuffer> {
  if (Platform.OS === "web") return (await fetch(uri)).arrayBuffer();
  return new File(uri).arrayBuffer();
}

export default function Submit() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [a, setA] = useState<Assignment | null>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [step, setStep] = useState<"camera" | "assign">("camera");
  const [assign, setAssign] = useState<string[][]>([]);
  const [sending, setSending] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => { edu.assignment(id).then(setA, (e) => Alert.alert("Couldn't open the assignment", errorText(e))); }, [id]);
  if (!a) return <View style={k.screen}><LearnHeader title="Submit" /><Loading /></View>;

  const qids = a.questions.map((q) => q.id);
  const toAssign = () => { setAssign(defaultAssignment(shots.length, qids)); setStep("assign"); };
  const submit = async () => {
    setSending({ done: 0, total: shots.length });
    try {
      const cap = await edu.createCapture({ kind: "submission", id: a.id });
      const itemIds: string[] = [];
      for (const [i, sh] of shots.entries()) {
        const r = await edu.captureUpload(cap.token, await bytesOf(sh.uri), mimeOf(sh.uri));
        itemIds.push(r.itemId);
        setSending({ done: i + 1, total: shots.length });
      }
      const session = await edu.capture(cap.id);
      const pages = itemIds.map((itemId, i) => ({ blob: session.items.find((x) => x.id === itemId)!.blob, questionIds: assign[i] ?? [] }));
      await edu.submit(a.id, { pages });
      void edu.closeCapture(cap.id).catch(() => undefined);
      haptics.success();
      Alert.alert("Submitted", "Your teacher will release feedback after reviewing it.");
      router.back();
    } catch (e) {
      Alert.alert("Couldn't submit", errorText(e));
      setSending(null);
    }
  };

  if (step === "camera") {
    return (
      <CameraPane shots={shots}
        onPhoto={(p: Photo) => setShots((l) => addShot(l, p))}
        onRetake={(key, p) => setShots((l) => retakeShot(l, key, p).list)}
        onDelete={(key) => setShots((l) => removeShot(l, key))}
        top={(
          <View style={s.top}>
            <Pressable onPress={() => router.back()} hitSlop={10} accessibilityLabel="Close" testID="submit-close"><Ionicons name="close" size={26} color="#fff" /></Pressable>
            <View style={{ flex: 1, alignItems: "center" }}>
              <Text style={s.topTitle} numberOfLines={1}>{a.title}</Text>
              <Text style={s.topSub}>Photograph each page, in order</Text>
            </View>
            <View style={{ width: 26 }} />
          </View>
        )}
        action={<View style={{ paddingHorizontal: space(5) }}><Button title={shots.length ? `Next · ${shots.length} page${shots.length === 1 ? "" : "s"}` : "Take a photo to start"} disabled={!shots.length} onPress={toAssign} testID="submit-next" /></View>} />
    );
  }

  const missing = unassigned(assign, qids);
  return (
    <View style={k.screen}>
      <LearnHeader title="Match pages to questions" subtitle={a.title} onBack={() => setStep("camera")} />
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[k.body, { paddingTop: space(4) }]} testID="submit-assign">
        <Text style={type.small}>Tap the questions each page answers. It helps your teacher grade question by question.</Text>
        {shots.map((sh, i) => (
          <View key={sh.key} style={s.page} testID={`submit-page-${i}`}>
            <Image source={{ uri: sh.uri }} style={s.thumb} />
            <View style={{ flex: 1, gap: space(2) }}>
              <Text style={[type.body, { fontWeight: "600" }]}>{`Page ${i + 1}`}</Text>
              <View style={s.chips}>
                {a.questions.map((q) => {
                  const on = assign[i]?.includes(q.id);
                  return (
                    <Pressable key={q.id} onPress={() => { tap(); setAssign((x) => toggleQuestion(x, i, q.id)); }} testID={`submit-page-${i}-q-${q.label}`}
                      accessibilityRole="checkbox" accessibilityState={{ checked: !!on }} style={[s.chip, on && s.chipOn]}>
                      <Text style={[s.chipText, on && { color: colors.accentText }]}>{`Q${questionLabel(q.label)}`}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>
        ))}
        {missing.length ? <Text style={[type.small, { color: colors.warnText, marginTop: space(3) }]}>{`No page is matched to ${missing.map((q) => `Q${questionLabel(a.questions.find((x) => x.id === q)?.label ?? "")}`).join(", ")} yet.`}</Text> : null}
      </ScrollView>
      <View style={[s.footer, { paddingBottom: insets.bottom + space(3) }]}>
        {sending ? <ProgressBar value={sending.done / Math.max(1, sending.total)} color={colors.accent} style={{ marginBottom: space(3) }} /> : null}
        <Button title={sending ? `Uploading ${sending.done} of ${sending.total}…` : `Submit ${shots.length} page${shots.length === 1 ? "" : "s"}`} busy={!!sending && sending.done === sending.total}
          disabled={!!sending} onPress={() => void submit()} testID="submit-send" icon="send" />
      </View>
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  top: { flexDirection: "row", alignItems: "center", paddingHorizontal: space(4), paddingVertical: space(2) },
  topTitle: { color: "#fff", fontSize: 16, fontWeight: "600" },
  topSub: { color: "rgba(255,255,255,0.75)", fontSize: 13 },
  page: { flexDirection: "row", gap: space(4), marginTop: space(4), padding: space(3), borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  thumb: { width: 72, height: 96, borderRadius: radius.sm, backgroundColor: colors.hover },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space(2) },
  chip: { minWidth: 48, height: 36, paddingHorizontal: space(3), borderRadius: radius.full, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center", backgroundColor: colors.bg },
  chipOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { color: colors.text, fontWeight: "600" },
  footer: { paddingHorizontal: space(5), paddingTop: space(3), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, backgroundColor: colors.bg },
}));
