// Any route that does not exist lands here instead of Expo's developer screen.
import { useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { Vixi } from "@/components/brand";
import { Button } from "@/components/ui";
import { colors, space, themed, type } from "@/theme";

export default function NotFound() {
  const router = useRouter();
  return (
    <View style={styles.wrap} testID="not-found">
      <Vixi pose="peek" size={96} />
      <Text style={[type.title3, styles.title]} accessibilityRole="header">That page isn't here</Text>
      <Text style={[type.body, styles.body]}>The link may be old. Let's get you back to Vixi.</Text>
      <Button title="Go to Home" onPress={() => router.replace("/")} testID="not-found-home" style={{ marginTop: space(6), minWidth: 200 }} />
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  wrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: space(8), backgroundColor: colors.bg },
  title: { marginTop: space(4), textAlign: "center" },
  body: { marginTop: space(1), color: colors.textDim, textAlign: "center", maxWidth: 300 },
}));
