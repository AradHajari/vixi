// LayoutAnimation with the Reduce Motion guard: animate the next layout change only when the user allows motion.
// Prefer Reanimated (`layout`, `entering`) in new code; this is for screens that still use LayoutAnimation.
import { LayoutAnimation, Platform, UIManager } from "react-native";
import { REDUCED_MOTION } from "./motion";

if (Platform.OS === "android" && UIManager.setLayoutAnimationEnabledExperimental) UIManager.setLayoutAnimationEnabledExperimental(true);

export function easeLayout(ms = 240) {
  if (REDUCED_MOTION) return;
  LayoutAnimation.configureNext({ duration: ms, update: { type: LayoutAnimation.Types.easeInEaseOut }, create: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity }, delete: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity } });
}
