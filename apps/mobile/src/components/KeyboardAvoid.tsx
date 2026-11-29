// Lifts its content above the keyboard. iOS: follows the keyboard's own animation (Reanimated, honours Reduce Motion);
// elsewhere: the stock KeyboardAvoidingView. Sheet (ui.tsx) shares the same useKeyboardInset, so custom layouts have one
// keyboard implementation. Follow-up: move SecretSheet's stock KeyboardAvoidingView onto Sheet.
import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform, type StyleProp, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useKeyboardInset } from "@/lib/useKeyboardInset";

export function KeyboardAvoid({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const inset = useKeyboardInset();
  const a = useAnimatedStyle(() => ({ paddingBottom: inset.value }));
  if (Platform.OS !== "ios") return <KeyboardAvoidingView behavior={Platform.OS === "web" ? undefined : "padding"} style={style}>{children}</KeyboardAvoidingView>;
  return <Animated.View style={[style, a]}>{children}</Animated.View>;
}
