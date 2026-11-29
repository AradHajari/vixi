// Join a class with the 8-character code from the teacher (POST /edu/join).
import { JOIN_CODE_RE } from "@hermes/protocol";
import { useRouter } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, Platform, Text, TextInput, View, StyleSheet } from "react-native";
import { k, LearnHeader, ToolTile } from "@/components/learn/kit";
import { TITLE_MAX_SCALE, Button } from "@/components/ui";
import { openLegal } from "@/components/Legal";
import { edu, errorText, isSchoolsOnly } from "@/lib/learn/api";
import { normalizeJoinCode } from "@/lib/learn/links";
import { SCHOOLS_URL } from "@/lib/policy";
import { colors, radius, space, type, themed } from "@/theme";

export default function Join() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 403 schools_only (a personal class while classes are off): say so and link the schools contact page.
  const [schoolsOnly, setSchoolsOnly] = useState(false);
  const valid = JOIN_CODE_RE.test(code);
  const join = async () => {
    setBusy(true); setError(null); setSchoolsOnly(false);
    try { const c = await edu.join(code); router.replace(`/learn/class/${c.id}`); }
    catch (e) { setError(errorText(e)); setSchoolsOnly(isSchoolsOnly(e)); } finally { setBusy(false); }
  };
  return (
    <KeyboardAvoidingView style={k.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <LearnHeader title="Join a class" />
      <View style={{ padding: space(6), alignItems: "center" }}>
        <ToolTile tool="tutor" icon="people-outline" size={44} />
        <Text style={[type.title2, { marginTop: space(4) }]} maxFontSizeMultiplier={TITLE_MAX_SCALE}>Enter your class code</Text>
        <Text style={[type.body, { color: colors.textDim, marginTop: space(2), textAlign: "center" }]}>Your teacher shares an 8-character code, like ALG3 P7KX.</Text>
        <TextInput value={code} onChangeText={(t) => { setCode(normalizeJoinCode(t)); setError(null); setSchoolsOnly(false); }} autoCapitalize="characters" autoCorrect={false} autoFocus
          placeholder="ABCD 2345" placeholderTextColor={colors.placeholder} maxLength={10} style={s.code} testID="join-code" onSubmitEditing={() => valid && void join()} />
        {error ? <Text style={[type.small, { color: colors.dangerText, marginTop: space(2), textAlign: "center" }]} testID="join-error">{error}</Text> : null}
        <Button title="Join class" onPress={() => void join()} busy={busy} disabled={!valid} style={{ marginTop: space(6), alignSelf: "stretch" }} testID="join-submit" />
        {schoolsOnly ? <Button title="Vixi AI for schools" kind="ghost" onPress={() => openLegal(SCHOOLS_URL)} style={{ marginTop: space(3), alignSelf: "stretch" }} testID="join-schools" /> : null}
      </View>
    </KeyboardAvoidingView>
  );
}

const s = themed(() => StyleSheet.create({
  code: { marginTop: space(6), alignSelf: "stretch", height: 56, borderRadius: radius.field, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surface, color: colors.text, fontSize: 24, fontWeight: "600", letterSpacing: 6, textAlign: "center", fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
}));
