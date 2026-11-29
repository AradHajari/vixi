// "What is Hermes doing?": recent changes (who, what, risk, result) with Restore = dry-run preview, then confirm.
import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { ShopifyChange } from "@hermes/protocol";
import type { ShopifyRestorePlan } from "@hermes/client";
import { apiCode, changeView, errorText, isRestorePlan, restoreConflicts, restoreSteps } from "@/lib/shopify";
import { refreshChanges, shopify } from "@/lib/shopifyStore";
import { CheckMark } from "@/components/ui";
import { colors, font, radius, size, space, themed, type, weight } from "@/theme";
import { Btn, Card, CardHead, Chip, ErrorText, haptic, T } from "../work/ui";
import { Hint } from "./bits";

export function ChangeRow({ c, now }: { c: ShopifyChange; now: number }) {
  const v = changeView(c, now);
  const [plan, setPlan] = useState<ShopifyRestorePlan | null>(null);
  const [busy, setBusy] = useState<null | "preview" | "restore">(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const preview = async () => {
    setBusy("preview"); setErr(null);
    try { const r = await shopify.restoreChange(c.id, { dryRun: true }); if (isRestorePlan(r)) setPlan(r); } catch (e) { setErr(errorText(e, "Couldn't prepare the restore.")); } finally { setBusy(null); }
  };
  const restore = async (force: boolean) => {
    setBusy("restore"); setErr(null);
    try {
      const r = await shopify.restoreChange(c.id, { force });
      haptic.success();
      setDone(("message" in r && r.message) || "Restored. The restore is in your history.");
      setPlan(null);
      void refreshChanges(c.storeId).catch(() => {});
    } catch (e) {
      const { status } = apiCode(e);
      setErr(status === 409 ? `${errorText(e, "The store changed since.")} Restore anyway only if you are sure.` : errorText(e, "Couldn't restore that change."));
    } finally { setBusy(null); }
  };
  const steps = plan ? restoreSteps(plan) : [];
  const conflicts = plan ? restoreConflicts(plan) : [];
  // Something can be put back (conflicts can be forced with "Restore anyway").
  const restorable = !!plan && plan.wouldRestore + plan.conflicts > 0;
  return (
    <Card testID={`shopify-change-${c.id}`}>
      <View accessible accessibilityLabel={`${c.title}. ${v.statusLabel}. ${v.who}, ${v.when}.${v.high ? " High risk." : ""}`}>
        <CardHead title={c.title} subtitle={`${v.who} · ${v.when}`} lines={3} />
        <View style={s.chips}>
          <Chip label={v.statusLabel} tone={v.tone === "accent" ? "dim" : v.tone} />
          {v.high ? <Chip label="High risk" tone="bad" /> : null}
          {c.approval === "approved" ? <Chip label="You approved" tone="dim" /> : null}
        </View>
        {v.summary ? <T kind="small" style={{ marginTop: space(3), color: colors.text }}>{v.summary}</T> : null}
        {c.reason ? <T kind="small" style={{ marginTop: space(1) }}>{c.reason}</T> : null}
      </View>
      {done ? (
        <View style={s.done} accessibilityLiveRegion="polite" testID={`shopify-restored-${c.id}`}><CheckMark size={18} /><T kind="small" style={{ flex: 1, color: colors.text }}>{done}</T></View>
      ) : plan ? (
        <View style={s.plan} testID={`shopify-restore-plan-${c.id}`}>
          <Text style={s.planTitle} accessibilityRole="header">{!restorable ? "This can't be restored" : "Restore preview (nothing changed yet)"}</Text>
          {plan.message ? <T kind="small">{plan.message}</T> : null}
          {steps.map((x, i) => <View key={i} style={s.step}><Text style={[type.ui, { color: colors.textFaint }]}>{"•"}</Text><Text style={[type.ui, { flex: 1 }]}>{x}</Text></View>)}
          {conflicts.length ? (
            <View style={s.conflict} accessibilityRole="alert">
              <Ionicons name="alert-circle" size={16} color={colors.warnText} style={{ marginTop: 2 }} />
              <View style={{ flex: 1 }}>
                <Text style={[type.small, { color: colors.warnText, fontWeight: weight.semibold }]}>The store changed since</Text>
                {conflicts.map((x, i) => <T key={i} kind="small" style={{ color: colors.text }}>{x}</T>)}
              </View>
            </View>
          ) : null}
          <View style={s.actions}>
            <Btn title="Cancel" kind="secondary" small disabled={busy === "restore"} onPress={() => { setPlan(null); setErr(null); }} testID={`shopify-restore-cancel-${c.id}`} />
            {restorable ? (
              <Btn title={conflicts.length ? "Restore anyway" : "Restore"} kind={conflicts.length ? "danger" : "primary"} small busy={busy === "restore"}
                onPress={() => void restore(conflicts.length > 0)} testID={`shopify-restore-confirm-${c.id}`} />
            ) : null}
          </View>
        </View>
      ) : v.canRestore ? (
        <View style={s.actions}>
          <Btn title="Restore…" kind="secondary" small busy={busy === "preview"} onPress={() => void preview()} testID={`shopify-restore-${c.id}`} />
        </View>
      ) : v.whyNot ? (
        <View style={{ marginTop: space(2) }}><Hint testID={`shopify-restore-why-${c.id}`}>{v.whyNot}</Hint></View>
      ) : null}
      <ErrorText testID={`shopify-restore-error-${c.id}`}>{err}</ErrorText>
    </Card>
  );
}

const s = themed(() => StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: space(3) },
  done: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(3), minHeight: 36 },
  plan: { marginTop: space(3), backgroundColor: colors.hover, borderRadius: radius.md, padding: space(3), gap: 6 },
  planTitle: { color: colors.text, fontSize: size.ui, lineHeight: 20, fontWeight: weight.semibold, fontFamily: font.text },
  step: { flexDirection: "row", gap: space(2) },
  conflict: { flexDirection: "row", gap: space(2), backgroundColor: colors.warnSoft, borderRadius: radius.sm, padding: space(3) },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: space(2), marginTop: space(3) },
}));
