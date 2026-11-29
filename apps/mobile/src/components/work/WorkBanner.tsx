// In-app stand-in for an approval push (APNs/FCM is blocked on G-16): when polling finds a new approval, a banner
// slides in at the top; tapping it follows the same deep link a push would (tavix://work/approvals/:id).
import { usePathname, useRouter } from "expo-router";
import { useEffect } from "react";
import { Text, View } from "react-native";
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { IconButton, IconTile, Press } from "@/components/ui";
import { DURATION, easeIn, easeOut, motion } from "@/lib/motion";
import { toolLabel, workPathFor } from "@/lib/work";
import { dismissBanner, useWork } from "@/lib/workStore";
import { colors, depth, radius, space, type, weight } from "@/theme";
import { haptic } from "./ui";

export function WorkBanner() {
  const a = useWork((w) => w.banner);
  const router = useRouter();
  const path = usePathname();
  const insets = useSafeAreaInsets();
  const onApprovals = path.startsWith("/work/approvals");
  useEffect(() => {
    if (!a) return;
    if (onApprovals) { dismissBanner(); return; }
    haptic.warn();
    const timer = setTimeout(dismissBanner, 8000);
    return () => clearTimeout(timer);
  }, [a?.id, onApprovals]);
  if (!a || onApprovals) return null;
  // Quiet and neutral; amber only when the run read content from outside the company.
  return (
    <Animated.View entering={motion(FadeInUp.duration(DURATION.slow).easing(easeOut))} exiting={motion(FadeOutUp.duration(DURATION.base).easing(easeIn))} pointerEvents="box-none"
      style={{ position: "absolute", top: insets.top + space(2), left: space(3), right: space(3), zIndex: 100 }}>
      <Press testID="work-banner" accessibilityLabel={`Approval needed: ${toolLabel(a.tool)}. Open`} haptic={false}
        onPress={() => { dismissBanner(); router.push((workPathFor(`tavix://work/approvals/${a.id}`) ?? "/work/approvals") as never); }}
        style={[{ flexDirection: "row", alignItems: "center", gap: space(3), paddingVertical: space(3), paddingLeft: space(3), paddingRight: space(1), borderRadius: radius.lg, backgroundColor: colors.float }, depth.e2 as object]}>
        <IconTile icon={a.tainted ? "alert-circle-outline" : "hand-left-outline"} size={32} color={a.tainted ? colors.warnText : colors.text} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[type.body, { lineHeight: 20, fontWeight: weight.medium }]} numberOfLines={1}>Needs your approval</Text>
          <Text style={type.small} numberOfLines={1}>{a.requesterName ?? "A teammate"} · {toolLabel(a.tool)}{a.tainted ? " · read outside content" : ""}</Text>
        </View>
        <IconButton icon="close" label="Dismiss" onPress={dismissBanner} size={32} />
      </Press>
    </Animated.View>
  );
}
