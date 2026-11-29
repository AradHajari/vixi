// Shared approval card frame & primitives for chat, shopify, and work approvals (FE-009).
// Keeps risk banners, settled outcome rows, and preview rows visually and accessibly consistent across all 3 domains.
import { Ionicons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { borderW, colors, font, radius, size, space, themed, weight } from "@/theme";
import { CheckMark } from "./ui";

export interface ApprovalRiskBannerProps {
  tone: "warn" | "danger";
  title: string;
  body: string;
  numberOfLines?: number;
  testID?: string;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

/** Accessible alert banner for high-risk or tainted approval runs. */
export function ApprovalRiskBanner({
  tone,
  title,
  body,
  numberOfLines,
  testID,
  accessibilityLabel,
  style,
}: ApprovalRiskBannerProps) {
  const danger = tone === "danger";
  return (
    <View
      style={[
        styles.banner,
        { backgroundColor: danger ? colors.dangerSoft : colors.warnSoft },
        style,
      ]}
      testID={testID}
      accessible
      accessibilityRole="alert"
      accessibilityLabel={accessibilityLabel ?? `${title}. ${body}`}
    >
      <Ionicons
        name="alert-circle"
        size={16}
        color={danger ? colors.dangerText : colors.warnText}
        style={{ marginTop: 2 }}
      />
      <View style={{ flex: 1 }}>
        <Text
          style={[
            styles.bannerTitle,
            { color: danger ? colors.dangerText : colors.warnText },
          ]}
        >
          {title}
        </Text>
        <Text style={styles.bannerBody} numberOfLines={numberOfLines}>
          {body}
        </Text>
      </View>
    </View>
  );
}

export interface ApprovalOutcomeRowProps {
  kind: "approved" | "denied" | "expired";
  label: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  right?: ReactNode;
}

/** Accessible live-region row showing a settled approval outcome. */
export function ApprovalOutcomeRow({ kind, label, testID, style, right }: ApprovalOutcomeRowProps) {
  return (
    <View style={[styles.outcome, style]} testID={testID} accessibilityLiveRegion="polite">
      {kind === "approved" ? (
        <CheckMark size={18} />
      ) : (
        <Ionicons name={kind === "denied" ? "close" : "time-outline"} size={18} color={colors.textDim} />
      )}
      <Text
        style={[
          styles.outcomeText,
          { color: kind === "approved" ? colors.text : colors.textDim },
        ]}
      >
        {label}
      </Text>
      {right}
    </View>
  );
}

export interface ApprovalCardFrameProps {
  children: ReactNode;
  testID?: string;
  accessibilityLabel?: string;
  dimmed?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** Consistent surface frame for standalone approval cards (Shopify / Work / Chat). */
export function ApprovalCardFrame({
  children,
  testID,
  accessibilityLabel,
  dimmed,
  style,
}: ApprovalCardFrameProps) {
  return (
    <View
      testID={testID}
      accessible={false}
      accessibilityLabel={accessibilityLabel}
      style={[styles.card, dimmed && { opacity: 0.7 }, style]}
    >
      {children}
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space(4),
    marginBottom: space(3),
    borderWidth: borderW,
    borderColor: colors.border,
  },
  banner: {
    flexDirection: "row",
    gap: space(2),
    borderRadius: radius.md,
    padding: space(3),
  },
  bannerTitle: {
    fontSize: size.ui,
    lineHeight: 20,
    fontWeight: weight.semibold,
    fontFamily: font.text,
  },
  bannerBody: {
    fontSize: size.label,
    lineHeight: 18,
    color: colors.text,
    marginTop: 2,
    fontFamily: font.text,
  },
  outcome: {
    flexDirection: "row",
    alignItems: "center",
    gap: space(2),
    minHeight: 36,
  },
  outcomeText: {
    fontSize: size.label,
    lineHeight: 18,
    fontWeight: weight.medium,
    fontFamily: font.text,
    flexShrink: 1,
  },
}));
