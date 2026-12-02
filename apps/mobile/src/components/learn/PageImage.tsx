// A submitted page with page-anchored deduction pins (contract §1.2 adjustments, §3.1 feedback). Used by the
// student's released feedback and the teacher grading queue. Tap a pin to see its reason.
import { useState } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from "react-native";
import { signed, type Pin } from "@/lib/learn/grading";
import { colors, radius, space, type, themed } from "@/theme";

export function PageImage({ uri, w, h, pins = [], label, testID }: { uri: string | undefined; w: number; h: number; pins?: Pin[]; label?: string; testID?: string }) {
  const [width, setWidth] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // Until the image has drawn: a spinner and "Loading page…" instead of a flat grey box.
  const [loading, setLoading] = useState(true);
  const ratio = w > 0 && h > 0 ? h / w : 1.3;
  const height = width * ratio;
  const active = pins.find((p) => p.key === open);
  return (
    <View testID={testID}>
      <View style={[s.page, { height: height || 300 }]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        accessibilityState={{ busy: !!uri && !failed && loading }}>
        {uri && !failed ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityLabel={label ?? "Submitted page"}
          onLoadStart={() => setLoading(true)} onLoadEnd={() => setLoading(false)} onError={() => setFailed(true)} />
          : <View style={[StyleSheet.absoluteFill, s.missing]}><Text style={type.small}>{failed ? "Couldn't load this page." : "No image"}</Text></View>}
        {uri && !failed && loading ? (
          <View style={[StyleSheet.absoluteFill, s.loading]} pointerEvents="none" testID="page-loading">
            <ActivityIndicator color={colors.textFaint} />
            <Text style={[type.small, { color: colors.textFaint, marginTop: space(2) }]}>Loading page…</Text>
          </View>
        ) : null}
        {width ? pins.map((p, i) => {
          const [x, y, bw, bh] = p.box;
          const on = open === p.key;
          return (
            <Pressable key={p.key} onPress={() => setOpen(on ? null : p.key)} hitSlop={6} testID={`pin-${i}`} accessibilityLabel={`${p.label}, ${signed(p.points)} points`}
              style={[s.box, { left: x * width, top: y * height, width: Math.max(18, bw * width), height: Math.max(18, bh * height) }, on && { backgroundColor: colors.dangerSoft }]}>
              <View style={[s.marker, p.points >= 0 && { backgroundColor: colors.success }]}><Text style={s.markerText}>{signed(p.points)}</Text></View>
            </Pressable>
          );
        }) : null}
      </View>
      {active ? (
        <View style={s.note} testID="pin-note">
          <Text style={[type.small, { color: colors.text, fontWeight: "600" }]}>{`Question ${active.questionLabel} · ${signed(active.points)}`}</Text>
          <Text style={type.small}>{active.label}</Text>
        </View>
      ) : null}
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  page: { borderRadius: radius.md, overflow: "hidden", backgroundColor: "#F6F6F4", borderWidth: StyleSheet.hairlineWidth, borderColor: colors.hairline },
  missing: { alignItems: "center", justifyContent: "center", backgroundColor: colors.hover },
  loading: { alignItems: "center", justifyContent: "center" },
  box: { position: "absolute", borderWidth: 1.5, borderColor: colors.danger, borderRadius: 6 },
  marker: { position: "absolute", top: -11, right: -8, minWidth: 26, height: 20, paddingHorizontal: 5, borderRadius: 10, backgroundColor: colors.danger, alignItems: "center", justifyContent: "center" },
  markerText: { color: "#fff", fontSize: 12, fontWeight: "600" },
  note: { marginTop: space(2), padding: space(3), borderRadius: radius.md, backgroundColor: colors.dangerSoft },
}));
