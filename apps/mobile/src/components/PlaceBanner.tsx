// In-app stand-in for a geofence notification: shown when Vixi AI is opened near a saved place.
import { Ionicons } from "@expo/vector-icons";
import { IconTile } from "@/components/ui";
import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { dismissPlaceBanner, usePlaces } from "@/lib/places/service";
import { motion } from "@/lib/motion";
import { colors, depth, radius, space, type, weight } from "@/theme";

export function PlaceBanner() {
  const b = usePlaces((s) => s.banner);
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (!b) return;
    const t = setTimeout(dismissPlaceBanner, 12000);
    return () => clearTimeout(t);
  }, [b?.id]);
  if (!b) return null;
  return (
    <Animated.View entering={motion(FadeInUp)} exiting={motion(FadeOutUp)} pointerEvents="box-none"
      style={{ position: "absolute", top: insets.top + space(2), left: space(3), right: space(3), zIndex: 90 }}>
      <Pressable testID="place-banner" accessibilityRole="button" accessibilityLabel={`${b.title}. ${b.body}. Dismiss`} onPress={dismissPlaceBanner}
        style={{ flexDirection: "row", alignItems: "center", gap: space(3), padding: space(3), borderRadius: radius.lg, backgroundColor: colors.float, ...(depth.e2 as object) }}>
        <IconTile icon="location-outline" />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[type.body, { fontWeight: weight.medium }]} numberOfLines={1}>{b.title}</Text>
          <Text style={type.small} numberOfLines={2}>{b.body}</Text>
        </View>
        <Ionicons name="close" size={16} color={colors.placeholder} />
      </Pressable>
    </Animated.View>
  );
}
