// One approval: who wants to do what, risk chips, the taint banner, a preview of the arguments, approve / deny.
// Money approvals reuse the payment flow: hold, then the biometric payment key signs the approval (paymentKey.sign).
import { Ionicons } from "@expo/vector-icons";
import { HermesApiError } from "@hermes/client";
import { useState } from "react";
import { LayoutAnimation, Pressable, StyleSheet, Text, View } from "react-native";
import { HoldToApprove } from "@/components/HoldToApprove";
import { paymentKey } from "@/lib/paymentKey";
import { PaymentKeyError } from "@/lib/paymentKeyCore";
import { paymentErrorText } from "@/lib/payments";
import { useStore } from "@/lib/store";
import { ago, approvalAmount, decisionSentence, approvalProofString, isMoneyApproval, money, previewRows, requesterLine, riskChips, riskLevel, toolLabel, until, type Approval } from "@/lib/work";
import { markDecided, work } from "@/lib/workStore";
import { ApprovalOutcomeRow, ApprovalRiskBanner } from "@/components/ApprovalCardShell";
import { colors, font, radius, size, space, themed, weight } from "@/theme";
import { Btn, Card, CardHead, Chip, ErrorText, haptic, T } from "./ui";

export function decideError(e: unknown): string {
  if (e instanceof PaymentKeyError) return e.message;
  if (e instanceof HermesApiError) {
    if (e.code === "reauth_required") return paymentErrorText(e);
    if (e.status === 404) return "This approval is gone. Someone else may have decided it.";
    if (e.status === 409) return e.message || "This approval was already decided.";
    // An upstream gateway can answer with a JSON or HTML body the client could not parse: never show that.
    return /^\s*[{<[]/.test(e.message) || !e.message ? "Couldn't record your decision. Try again." : e.message;
  }
  return e instanceof Error ? e.message : "Something went wrong.";
}

export function ApprovalCard({ a, compact, onDone, onOpen }: { a: Approval; compact?: boolean; onDone?: (approved: boolean) => void; onOpen?: () => void }) {
  const userId = useStore((st) => st.user?.id ?? null);
  const [busy, setBusy] = useState<null | "approve" | "deny">(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<null | "approved" | "denied">(a.status === "approved" ? "approved" : a.status === "denied" ? "denied" : null);
  const moneyish = isMoneyApproval(a);
  const amount = approvalAmount(a);
  const level = riskLevel(a.risk.score);
  const chips = riskChips(a.risk);
  const rows = previewRows(a.argsPreview, compact ? 3 : 8);
  const [details, setDetails] = useState(false);
  const expired = a.status === "expired" || Date.parse(a.expiresAt) < Date.now();
  const who = requesterLine(a, userId);

  const finish = (approved: boolean) => {
    setDone(approved ? "approved" : "denied");
    if (approved) haptic.success(); else haptic.warn();
    // The card keeps showing its outcome; the next poll (or leaving the screen) drops it.
    markDecided(a.id, approved ? "approved" : "denied");
    if (onDone) setTimeout(() => onDone(approved), 2000);
  };
  const decide = async (approve: boolean) => {
    setBusy(approve ? "approve" : "deny"); setErr(null);
    try { await work.decide(a.id, approve); finish(approve); } catch (e) { setErr(decideError(e)); } finally { setBusy(null); }
  };
  const approveMoney = async () => {
    if (!userId) throw new Error("Sign in first.");
    const ts = Math.floor(Date.now() / 1000);
    const prompt = amount ? `Confirm payment of ${money(amount.minor, amount.currency)}` : `Confirm: ${toolLabel(a.tool)}`;
    let sig: string;
    try { sig = await paymentKey.sign(approvalProofString(a.id, userId, ts), prompt); } catch (e) { throw new Error(decideError(e)); }
    try { await work.decide(a.id, true, { proof: { kind: "device", sig, ts } }); } catch (e) { throw new Error(decideError(e)); }
    finish(true);
  };

  return (
    <Card testID={`approval-${a.id}`} onPress={compact ? onOpen : undefined} label={compact ? `${toolLabel(a.tool)}, ${level.label}. Open` : undefined}>
      <CardHead icon={moneyish ? "cash-outline" : a.tool.includes("mail") ? "mail-outline" : a.tool.includes("slack") || a.tool.includes("post") ? "chatbubble-ellipses-outline" : "flash-outline"}
        title={toolLabel(a.tool)} subtitle={`${who} · ${ago(a.createdAt)}`} subtitleTestID={`approval-requester-${a.id}`} lines={compact ? 1 : 2}
        right={amount ? <Text style={s.amount} accessibilityLabel={`Amount ${money(amount.minor, amount.currency)}`}>{money(amount.minor, amount.currency)}</Text> : null} />
      {a.tainted ? (
        <ApprovalRiskBanner
          tone="warn"
          title="Read outside content"
          body={a.taintReasons?.length ? a.taintReasons.join(" · ") : "This run read content from outside your company, so check it before approving."}
          numberOfLines={compact ? 2 : undefined}
          accessibilityLabel="Read outside content. This run read content from outside your company, so check it before approving."
          testID={`approval-taint-${a.id}`}
          style={{ marginTop: space(3) }}
        />
      ) : null}
      <View style={s.chips} testID={`approval-risk-${a.id}`}>
        <Chip label={level.label} tone={level.tone} testID={`approval-level-${a.id}`} />
        {chips.slice(0, compact ? 3 : 5).map((c) => <Chip key={c.key} label={c.label} tone={c.tone === "accent" ? "dim" : c.tone} />)}
      </View>
      {a.reason && !compact ? <T kind="small" style={{ marginTop: space(3) }}>{a.reason}</T> : null}
      {/* Pending cards keep the table open (read it before deciding); a decided card folds it behind Details. */}
      {(rows.length && !done) || (done && details) ? (
        <View style={s.preview}>
          {[...rows, ...(done ? [{ k: "Tool", v: a.tool }] : [])].map((r) => (
            <View key={r.k} style={s.prow}>
              <Text style={s.pk} numberOfLines={1}>{r.k}</Text>
              <Text style={s.pv} numberOfLines={compact ? 1 : 4} ellipsizeMode="tail" selectable={!compact}>{r.v}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {done ? (
        <>
        <ApprovalOutcomeRow
          kind={done}
          label={decisionSentence(a, done)}
          testID={`approval-done-${a.id}`}
          style={{ marginTop: space(3) }}
        />
        {!compact ? (
          <Pressable onPress={() => { LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut); setDetails((d) => !d); }} accessibilityRole="button"
            accessibilityLabel="Details" accessibilityState={{ expanded: details }} hitSlop={8} testID={`approval-details-${a.id}`} style={s.detailsBtn}>
            <T kind="small">Details</T>
            <Ionicons name={details ? "chevron-up" : "chevron-down"} size={14} color={colors.textFaint} />
          </Pressable>
        ) : null}
        </>
      ) : expired ? (
        <ApprovalOutcomeRow kind="expired" label="Expired" style={{ marginTop: space(3) }} />
      ) : moneyish ? (
        <View style={{ gap: space(2), marginTop: space(4) }}>
          <HoldToApprove testID={`approval-approve-${a.id}`} label={amount ? `Hold to approve ${money(amount.minor, amount.currency)}` : "Hold to approve"}
            prompt="Approve" biometric={false} verifiesInside onApproved={approveMoney} disabled={!!busy} />
          <Btn title="Deny" kind="ghost" busy={busy === "deny"} onPress={() => void decide(false)} testID={`approval-deny-${a.id}`} />
        </View>
      ) : (
        <View style={s.actions}>
          {!compact ? <T kind="faint" style={{ flex: 1 }}>Expires {until(a.expiresAt) || "soon"}</T> : null}
          <Btn title="Deny" kind="secondary" small busy={busy === "deny"} disabled={!!busy} onPress={() => void decide(false)} testID={`approval-deny-${a.id}`} />
          <Btn title="Approve" kind="primary" small busy={busy === "approve"} disabled={!!busy} onPress={() => void decide(true)} testID={`approval-approve-${a.id}`} />
        </View>
      )}
      <ErrorText testID={`approval-error-${a.id}`}>{err}</ErrorText>
      {!done && !expired && !compact && moneyish ? <T kind="faint" style={{ marginTop: space(2), textAlign: "center" }}>Expires {until(a.expiresAt) || "soon"}</T> : null}
    </Card>
  );
}

const s = themed(() => StyleSheet.create({
  amount: { fontSize: size.h3, fontWeight: weight.semibold, color: colors.text, letterSpacing: -0.4, fontFamily: font.display, fontVariant: ["tabular-nums"] },
  // Amber only here: the run read content from outside the company.
  taint: { flexDirection: "row", gap: space(2), backgroundColor: colors.warnSoft, borderRadius: radius.md, padding: space(3), marginTop: space(3) },
  taintTitle: { fontSize: size.ui, lineHeight: 20, fontWeight: weight.semibold, color: colors.warnText, fontFamily: font.text },
  taintBody: { fontSize: size.label, lineHeight: 18, color: colors.text, marginTop: 2, fontFamily: font.text },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: space(3) },
  preview: { backgroundColor: colors.hover, borderRadius: radius.md, paddingHorizontal: space(3), paddingVertical: space(2), marginTop: space(3) },
  prow: { flexDirection: "row", gap: space(3), paddingVertical: 4 },
  pk: { width: 84, fontSize: size.label, lineHeight: 18, color: colors.textDim, textTransform: "capitalize", fontFamily: font.text },
  pv: { flex: 1, fontSize: size.label, lineHeight: 18, color: colors.text, fontFamily: font.text },
  actions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: space(2), marginTop: space(4) },
  detailsBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, minHeight: 36 },
  done: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 36, marginTop: space(3) },
}));
