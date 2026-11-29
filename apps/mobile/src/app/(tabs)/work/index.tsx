// Work home: ask the company, what's waiting for you, your teammates, spaces search.
import { useRouter } from "expo-router";
import { useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { ApprovalCard } from "@/components/work/ApprovalCard";
import { InviteCards } from "@/components/work/InviteCards";
import { TeammateRow } from "@/components/work/TeammateRow";
import { useNeedsEmailVerify, VerifyEmailCard } from "@/components/work/VerifyEmailCard";
import { Btn, Card, CardHead, Chip, EmptyState, Header, LinkCard, LinkText, Loading, Screen, Section, T } from "@/components/work/ui";
import { CheckMark, PageTitle, Stagger, useScrolled } from "@/components/ui";
import { roleLabel } from "@/lib/work";
import { refreshInvites, refreshOrg, useWork } from "@/lib/workStore";
import { useStore } from "@/lib/store";
import { colors, space } from "@/theme";

export default function WorkHome() {
  const router = useRouter();
  const org = useWork((w) => w.org);
  const approvals = useWork((w) => w.approvals);
  const agents = useWork((w) => w.agents);
  const invites = useWork((w) => w.invites);
  const email = useStore((st) => st.user?.email);
  const needsVerify = useNeedsEmailVerify();
  const [refreshing, setRefreshing] = useState(false);
  const { scrolled, scrollProps } = useScrolled();
  const refresh = <RefreshControl tintColor={colors.textDim} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await refreshOrg(); setRefreshing(false); }} />;

  if (org === null) {
    return (
      <Screen>
        <Header title="Work" scrolled={scrolled} />
        <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(16) }} refreshControl={refresh}>
          <PageTitle title="Work" lead={needsVerify || invites?.length ? "You've been invited to join your team on Vixi AI." : null} />
          {needsVerify ? (
            <View style={{ gap: space(3), marginTop: space(4) }}>
              <VerifyEmailCard onVerified={refreshInvites} />
              <Btn title="I have an invite link" kind="ghost" onPress={() => router.push("/work/join")} />
            </View>
          ) : invites?.length ? (
            <View style={{ marginTop: space(4) }}><InviteCards /></View>
          ) : (
            <EmptyState icon="business-outline" title="You're not in an organization"
              body={email ? `No invites for ${email} yet. Ask your admin to invite this address.` : "Ask your admin to invite your email address."}
              action={<Btn title="I have an invite link" kind="secondary" onPress={() => router.push("/work/join")} />} />
          )}
        </ScrollView>
      </Screen>
    );
  }

  const pending = (approvals ?? []).filter((a) => a.status === "pending");
  const live = (agents ?? []).filter((a) => a.stage !== "retired");
  const company = org?.org.name ?? "your company";
  return (
    <Screen testID="work-home">
      <Header title="Work" scrolled={scrolled} />
      <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(16) }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" refreshControl={refresh}>
        <PageTitle title="Work" lead={org?.org.name ?? " "} right={org ? <Chip label={roleLabel(org.membership.role)} tone="dim" testID="work-role" /> : null} />
        <View style={{ marginTop: space(4) }}>
          <LinkCard icon="sparkles-outline" title="Ask the company" subtitle={`Cited answers from ${company}'s spaces`} role="search"
            label={`Ask anything about ${company}`} onPress={() => router.push("/work/ask")} testID="work-ask-open" />
        </View>

        <Section title={pending.length ? `Waiting for you · ${pending.length}` : "Waiting for you"}
          right={pending.length > 2 ? <LinkText onPress={() => router.push("/work/approvals")}>See all</LinkText> : null}>
          {approvals === null ? <Loading n={2} /> : pending.length === 0 ? (
            <Card testID="work-approvals-empty" style={{ paddingVertical: space(3) }}>
              <CardHead leading={<View style={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}><CheckMark size={20} /></View>}
                title="All clear" subtitle="Approvals from Vixi and your teammates show up here." />
            </Card>
          ) : (
            <View style={{ gap: space(3) }}>
              {pending.slice(0, 2).map((a, i) => (
                <Stagger key={a.id} i={i}><ApprovalCard a={a} compact onOpen={() => router.push(`/work/approvals/${a.id}`)} /></Stagger>
              ))}
              <Btn title="Open approvals" kind="ghost" small onPress={() => router.push("/work/approvals")} testID="work-approvals-open" />
            </View>
          )}
        </Section>

        <Section title="Teammates" right={live.length ? <LinkText onPress={() => router.push("/work/teammates")}>All</LinkText> : null}>
          {agents === null ? <Loading n={3} /> : (
            <Card style={{ paddingVertical: 0 }}>
              {live.length === 0 ? <T kind="small" style={{ paddingVertical: space(4) }}>No AI teammates yet. Admins add them on the web.</T>
                : live.slice(0, 4).map((a, i) => <TeammateRow key={a.id} a={a} first={i === 0} onPress={() => router.push(`/work/teammates/${a.id}`)} />)}
            </Card>
          )}
        </Section>

        <Section title="Knowledge">
          <LinkCard icon="search-outline" title="Search spaces" subtitle="Docs, threads and pages you can open" label="Search spaces" onPress={() => router.push("/work/spaces")} testID="work-spaces-open" />
        </Section>
      </ScrollView>
    </Screen>
  );
}
