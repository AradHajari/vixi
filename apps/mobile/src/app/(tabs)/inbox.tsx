// Inbox: payments waiting for approval (approved right here with the same card as in the chat; "Open chat" is optional),
// credential requests (secure sheet), connection attention.
import type { CredentialRequest } from "@hermes/client";
import { SOCIAL_PROVIDER_NAMES, isSocialProvider, socialProvidersFor } from "@hermes/protocol";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { LinearTransition } from "react-native-reanimated";
import { PaymentCard } from "@/components/PaymentCard";
import { SecretSheet } from "@/components/SecretSheet";
import { TabHeader } from "@/components/ScreenHeader";
import { Button, Card, Empty, IconTile, PageTitle, SectionTitle, Stagger, useScrolled } from "@/components/ui";
import { relTime } from "@/lib/format";
import { hermes } from "@/lib/hermes";
import { attentionConnections, pendingPayments, refreshInbox, refreshConnections, refreshNodeApprovals, refreshPaymentMethods, reviewNodeApproval, setState, useStore } from "@/lib/store";
import { colors, space, type, themed } from "@/theme";
import { motion } from "@/lib/motion";

export default function Inbox() {
  const { scrolled, scrollProps } = useScrolled();
  const router = useRouter();
  const creds = useStore((s) => s.credentialRequests.filter((c) => c.status === "pending"));
  const payments = useStore(pendingPayments);
  const attention = useStore(attentionConnections);
  const macActions = useStore((s) => s.nodeApprovals);
  const [open, setOpen] = useState<CredentialRequest | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => { void refreshInbox(); void refreshPaymentMethods(); void refreshNodeApprovals(); }, []);
  // The run that asked was stopped or the request expired / was answered on another device: close its open sheet.
  const openStillPending = !open || creds.some((c) => c.id === open.id);
  useEffect(() => { if (!openStillPending) setOpen(null); }, [openStillPending]);
  const empty = !creds.length && !payments.length && !attention.length && !macActions.length;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TabHeader title="Inbox" scrolled={scrolled} />
      <ScrollView {...scrollProps} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(12) }}
        refreshControl={<RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await Promise.all([refreshInbox(), refreshConnections()]); setRefreshing(false); }} />}
      >
        <PageTitle title="Inbox" lead={empty ? null : "Things that need you."} />
        {empty ? <Empty icon="checkmark-done-circle-outline" title="All clear" body="Approvals, credential requests and connection problems show up here." /> : null}

        {macActions.length ? <SectionTitle>Your computer is asking</SectionTitle> : null}
        {macActions.map((a, i) => (
          <Animated.View key={a.id} layout={motion(LinearTransition)}>
            <Stagger i={i}>
              <Card style={styles.card} testID={`inbox-node-${a.id}`}>
                <View style={styles.head}>
                  <IconTile icon="laptop-outline" />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={type.heading} numberOfLines={1}>{a.nodeName}</Text>
                    <Text style={type.small} numberOfLines={2}>{a.summary}</Text>
                  </View>
                </View>
                <View style={styles.foot}>
                  <Button title="Review" size="md" icon="finger-print" onPress={() => reviewNodeApproval(a.id)} testID={`inbox-node-review-${a.id}`} />
                </View>
              </Card>
            </Stagger>
          </Animated.View>
        ))}

        {payments.length ? <SectionTitle>Payments to approve</SectionTitle> : null}
        {payments.map((p) => (
          <PaymentCard key={p.id} p={p} testID={`inbox-payment-${p.id}`} onOpenChat={p.sessionId ? () => router.push(`/session/${p.sessionId}`) : undefined} />
        ))}

        {creds.length ? <SectionTitle>Credential requests</SectionTitle> : null}
        {creds.map((c, i) => (
          <Animated.View key={c.id} layout={motion(LinearTransition)}>
            <Stagger i={i}>
              <Card style={styles.card} testID={`cred-${c.service}`}>
                <View style={styles.head}>
                  <IconTile icon="key-outline" />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={type.heading}>{c.service}</Text>
                    <Text style={type.small}>{c.fields.map((f) => f.label).join(" · ")} · {relTime(c.createdAt)}</Text>
                  </View>
                </View>
                <Text style={[type.body, { marginTop: space(3) }]}>{c.reason}</Text>
                <View style={styles.foot}>
                  <Button title="Enter securely" size="md" icon="lock-closed" onPress={() => setOpen(c)} testID={`cred-open-${c.service}`} />
                </View>
              </Card>
            </Stagger>
          </Animated.View>
        ))}

        {attention.length ? <SectionTitle>Connections</SectionTitle> : null}
        {attention.map((c, i) => (
          <Stagger key={c.id} i={i}>
            <Card style={styles.card} testID={`attention-${c.id}`}>
              <View style={styles.head}>
                <IconTile icon="alert-circle-outline" color={colors.warnText} />
                <View style={{ flex: 1, minWidth: 0 }}><Text style={type.heading}>Reconnect {c.name}</Text><Text style={type.small}>{c.unlocks.join(", ")}</Text></View>
              </View>
              <View style={styles.foot}>
                <Button title="Reconnect" kind="secondary" size="md" onPress={() => router.push({ pathname: "/connections", params: { focus: c.id } })} />
              </View>
            </Card>
          </Stagger>
        ))}
      </ScrollView>

      <SecretSheet
        visible={!!open}
        title={open?.kind === "site_login" ? `Save your login for ${open.service}` : open?.service ?? ""}
        reason={open?.reason}
        scope={open?.scope}
        site={open?.kind === "site_login" ? open.service : null}
        fields={open?.fields ?? []}
        social={open?.kind === "site_login" ? socialProvidersFor(open.origin ?? open.service).map((id) => ({ id, name: SOCIAL_PROVIDER_NAMES[id] })) : undefined}
        onSocial={async (id) => {
          if (!open || !isSocialProvider(id)) return;
          await hermes.socialCredential(open.id, id);
          setState((s) => ({ credentialRequests: s.credentialRequests.filter((x) => x.id !== open.id) }));
          void refreshInbox();
        }}
        onClose={() => setOpen(null)}
        onSubmit={async (values) => {
          if (!open) return;
          await hermes.fulfilCredential(open.id, values);
          setState((s) => ({ credentialRequests: s.credentialRequests.filter((x) => x.id !== open.id) }));
          void refreshInbox();
        }}
        onDecline={async () => {
          if (!open) return;
          await hermes.declineCredential(open.id);
          setState((s) => ({ credentialRequests: s.credentialRequests.filter((x) => x.id !== open.id) }));
        }}
      />
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  card: { marginBottom: space(3) },
  head: { flexDirection: "row", alignItems: "center", gap: space(3) },
  foot: { flexDirection: "row", justifyContent: "flex-end", marginTop: space(4) },
}));
