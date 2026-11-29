// A Shopify change waiting for the user (event `shopify_approval`): who wants what, why, details, expiry, Approve / Deny.
// HIGH risk looks different (red frame, warning banner) and takes a deliberate second step plus the phone's biometric check.
import { useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import type { ShopifyApproval } from "@hermes/protocol";
import { confirmWithBiometrics } from "@/lib/biometric";
import { approvalView, decideErrorText, needsBiometric, pendingApprovals, visibleApprovals } from "@/lib/shopify";
import { setShopify, shopify, useShopify } from "@/lib/shopifyStore";
import { upsertById } from "@/lib/shopify";
import { radius, space, useThemed, type WorkTheme } from "../work/theme";
import { Btn, ErrorText, haptic, T } from "../work/ui";
import { ApprovalCardFrame, ApprovalOutcomeRow, ApprovalRiskBanner } from "@/components/ApprovalCardShell";
import { borderW } from "@/theme";
import { IconBadge, SectionTitle, useNow } from "./bits";

export function ShopifyApprovalCard({ a, now }: { a: ShopifyApproval; now: number }) {
  const { s } = useThemed(styles);
  const v = approvalView(a, now);
  const [busy, setBusy] = useState<null | "approve" | "deny">(null);
  const [confirming, setConfirming] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const decide = async (approve: boolean) => {
    setBusy(approve ? "approve" : "deny"); setErr(null);
    try {
      if (approve && needsBiometric(a, Platform.OS)) {
        const r = await confirmWithBiometrics(`Approve: ${a.title}`);
        if (!r.ok) { setErr(r.message); return; }
      }
      const done = await shopify.decideApproval(a.id, approve);
      setShopify((st) => ({ approvals: upsertById(st.approvals, { ...done, decidedAt: done.decidedAt ?? new Date().toISOString() }) }));
      if (approve) haptic.success(); else haptic.warn();
      setConfirming(false);
    } catch (e) { setErr(decideErrorText(e)); } finally { setBusy(null); }
  };

  const waiting = a.status === "pending" && !v.expired;
  return (
    <ApprovalCardFrame testID={`shopify-approval-${a.id}`} accessibilityLabel={v.a11y} dimmed={!waiting && v.outcome === "Expired"} style={[s.card, v.high && waiting && s.high]}>
      {v.high ? (
        <ApprovalRiskBanner tone="danger" title="High risk" body={v.warning ?? ""} style={{ marginBottom: space(3) }} testID={`shopify-approval-high-${a.id}`} />
      ) : null}
      <View style={s.head}>
        <IconBadge icon={v.high ? "cash-outline" : "storefront-outline"} tone={v.high ? "bad" : "accent"} />
        <View style={{ flex: 1 }}>
          <T kind="small">{v.clientLine}</T>
          <Text style={s.title} accessibilityRole="header">{a.title}</Text>
          <T kind="small">{a.shop}</T>
        </View>
      </View>
      {a.reason ? <Text style={s.reason}>{`“${a.reason}”`}</Text> : null}
      {a.details.length ? (
        <View style={s.details} testID={`shopify-approval-details-${a.id}`}>
          {a.details.map((d, i) => (
            <View key={i} style={s.detail}><Text style={s.bullet}>{"•"}</Text><Text style={s.detailText}>{d}</Text></View>
          ))}
        </View>
      ) : null}

      {v.outcome ? (
        <ApprovalOutcomeRow
          kind={v.outcome === "Approved" ? "approved" : v.outcome === "Denied" ? "denied" : "expired"}
          label={v.outcome}
          testID={`shopify-approval-outcome-${a.id}`}
        />
      ) : confirming ? (
        <View style={s.confirm} testID={`shopify-approval-confirm-${a.id}`}>
          <Text style={s.confirmTitle} accessibilityRole="header">Confirm this high-risk change</Text>
          <T kind="small">{`You are about to allow: ${a.title}. ${Platform.OS === "web" ? "" : "You will be asked to confirm it's you."}`}</T>
          <View style={s.stack}>
            <Btn title={Platform.OS === "web" ? "Confirm approval" : "Confirm it's you"} kind="danger" busy={busy === "approve"}
              disabled={!!busy} onPress={() => void decide(true)} testID={`shopify-approval-confirm-go-${a.id}`} />
            <Btn title="Go back" kind="secondary" disabled={!!busy} onPress={() => { setConfirming(false); setErr(null); }} testID={`shopify-approval-back-${a.id}`} />
          </View>
        </View>
      ) : (
        <View style={v.secondStep ? s.stack : s.actions}>
          {v.secondStep ? (
            <Btn title="Review and approve" kind="danger" disabled={!!busy} onPress={() => setConfirming(true)} testID={`shopify-approval-review-${a.id}`} />
          ) : null}
          <Btn title="Deny" kind="secondary" small={!v.secondStep} busy={busy === "deny"} disabled={!!busy} onPress={() => void decide(false)} testID={`shopify-approval-deny-${a.id}`} />
          {v.secondStep ? null : (
            <Btn title="Approve" kind="primary" small busy={busy === "approve"} disabled={!!busy} onPress={() => void decide(true)} testID={`shopify-approval-approve-${a.id}`} />
          )}
        </View>
      )}
      <ErrorText testID={`shopify-approval-error-${a.id}`}>{err}</ErrorText>
      {waiting ? <T kind="faint" style={{ marginTop: space(2), textAlign: "center" }} testID={`shopify-approval-expiry-${a.id}`}>{`Expires in ${v.remaining.replace(" left", "")}`}</T> : null}
    </ApprovalCardFrame>
  );
}

/** Pending Shopify approvals (all stores), live. Renders nothing when there are none. */
export function PendingShopifyApprovals({ storeId, title }: { storeId?: string; title?: string }) {
  const all = useShopify((s) => s.approvals);
  const live = all.some((a) => a.status === "pending" || a.status === "approved" || a.status === "denied");
  const now = useNow(live);
  const list = visibleApprovals(all, now).filter((a) => !storeId || a.storeId === storeId);
  if (!list.length) return null;
  const waiting = pendingApprovals(list, now).length;
  return (
    <View testID="shopify-approvals" accessibilityLabel={title ?? `${waiting} Shopify approval${waiting === 1 ? "" : "s"} waiting`}>
      {title ? <SectionTitle>{title}</SectionTitle> : null}
      {list.map((a) => <ShopifyApprovalCard key={a.id} a={a} now={now} />)}
    </View>
  );
}

const styles = (t: WorkTheme) => StyleSheet.create({
  card: { backgroundColor: t.card, borderRadius: radius.lg, padding: space(4), marginBottom: space(3), borderWidth: borderW, borderColor: t.line },
  high: {},
  banner: { flexDirection: "row", gap: space(2), backgroundColor: t.badSoft, borderRadius: radius.md, padding: space(3), marginBottom: space(3) },
  bannerTitle: { color: t.bad, fontSize: 14, lineHeight: 20, fontWeight: "600" },
  bannerBody: { color: t.text, fontSize: 13, lineHeight: 18, marginTop: 2 },
  head: { flexDirection: "row", gap: space(3), alignItems: "flex-start", marginBottom: space(3) },
  title: { color: t.text, fontSize: 16, lineHeight: 22, fontWeight: "600", letterSpacing: -0.2, marginVertical: 2 },
  reason: { color: t.dim, fontSize: 14, lineHeight: 20, marginBottom: space(3) },
  details: { backgroundColor: t.sunk, borderRadius: radius.md, paddingHorizontal: space(3), paddingVertical: space(2), marginBottom: space(3) },
  detail: { flexDirection: "row", gap: space(2), paddingVertical: 4 },
  bullet: { color: t.faint, fontSize: 14, lineHeight: 20 },
  detailText: { flex: 1, color: t.text, fontSize: 14, lineHeight: 20 },
  stack: { gap: space(2), marginTop: space(1) },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: space(2), marginTop: space(1) },
  outcome: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 36 },
  confirm: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.line, paddingTop: space(3), gap: space(2) },
  confirmTitle: { color: t.bad, fontSize: 15, lineHeight: 22, fontWeight: "600" },
});
