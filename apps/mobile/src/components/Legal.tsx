// Terms + Privacy links and the consent line (guidelines 5.1.1(i), 5.1.2(i)). Links open the website in an in-app browser.
import * as WebBrowser from "expo-web-browser";
import { StyleSheet, Text } from "react-native";
import { CONSENT_TEXT, legalLinks } from "@/lib/policy";
import { colors, space, type, themed } from "@/theme";

export const openLegal = (url: string) => { void WebBrowser.openBrowserAsync(url); };

/** Consent line shown under sign-in / create account. The words "Terms" and "Privacy Policy" are tappable. */
export function ConsentLine({ style }: { style?: object }) {
  const [before, rest] = CONSENT_TEXT.split("the Terms and the Privacy Policy");
  return (
    <Text style={[type.small, styles.line, style]} testID="consent-line">
      {before}the{" "}
      <Text style={styles.link} accessibilityRole="link" onPress={() => openLegal(legalLinks[0].url)} testID="consent-terms">Terms</Text>
      {" "}and the{" "}
      <Text style={styles.link} accessibilityRole="link" onPress={() => openLegal(legalLinks[1].url)} testID="consent-privacy">Privacy Policy</Text>
      {rest}
    </Text>
  );
}

const styles = themed(() => StyleSheet.create({
  line: { textAlign: "center", marginTop: space(4) },
  link: { color: colors.accentStrong, textDecorationLine: "underline" },
}));
