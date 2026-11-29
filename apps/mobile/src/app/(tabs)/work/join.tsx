// Join an organization from an invite link (`/app/work/join?token=`, `tavix://work/join?token=`) or a pasted one.
import { HermesApiError } from "@hermes/client";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { PageTitle, useScrolled } from "@/components/ui";
import { Btn, Card, CardHead, ErrorText, haptic, Header, Input, Screen, T } from "@/components/work/ui";
import { colors, space } from "@/theme";
import { useStore } from "@/lib/store";
import { inviteTokenFrom } from "@/lib/work";
import { refreshInvites, refreshOrg, useWork, work } from "@/lib/workStore";
import { sanitizeServerCopy } from "@/lib/policy";
import { InviteCards } from "@/components/work/InviteCards";
import { useNeedsEmailVerify, VerifyEmailCard } from "@/components/work/VerifyEmailCard";
import { Platform } from "react-native";

export default function Join() {
  const { scrolled, scrollProps } = useScrolled();
  const invites = useWork((w) => w.invites);
  const router = useRouter();
  const params = useLocalSearchParams<{ token?: string }>();
  const email = useStore((s) => s.user?.email);
  const current = useWork((w) => w.org);
  const [link, setLink] = useState(params.token ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [verify, setVerify] = useState(false);
  const needsVerify = useNeedsEmailVerify();
  const token = inviteTokenFrom(link);

  const join = async () => {
    if (!token) return;
    setBusy(true); setErr(null);
    try {
      await work.acceptInvite(token);
      haptic.success();
      await refreshOrg();
      router.replace("/work");
    } catch (e) {
      // A password account that never confirmed its address: confirm it right here, then this link joins.
      if (e instanceof HermesApiError && e.code === "not_verified") { setVerify(true); return; }
      setErr(e instanceof HermesApiError && e.status === 404 ? "This invite has expired or was already used. Ask for a new one." : e instanceof Error ? sanitizeServerCopy(e.message, Platform.OS) : String(e));
    } finally { setBusy(false); }
  };

  return (
    <Screen testID="work-join">
      <Header back title="Join your organization" scrolled={scrolled} />
      <ScrollView {...scrollProps} contentContainerStyle={{ paddingHorizontal: space(4), paddingBottom: space(16), gap: space(3) }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <PageTitle title="Vixi AI for Work"
          lead={`${params.token ? "You've been invited to your company's Vixi AI." : "Paste the invite link from your company."}${email ? ` You'll join as ${email}.` : ""}`} />
        {verify ? <VerifyEmailCard reason="accept" testID="join-verify" onVerified={async () => { setVerify(false); await refreshInvites(); await join(); }} />
          : !params.token && !current ? (needsVerify ? <VerifyEmailCard onVerified={refreshInvites} /> : <InviteCards testID="join-invites" />) : null}
        <Card>
          <CardHead icon="business-outline" title="Join with a link" subtitle={params.token ? "Your invite link is ready." : "It looks like https://…/app/work/join?token=…"} />
          {current ? <T kind="small" style={{ color: colors.warnText, marginTop: space(3) }}>You're already in {current.org.name}. Leave it in Settings first.</T> : null}
          {!params.token ? <View style={{ marginTop: space(3) }}><Input testID="join-link" placeholder="https://…/app/work/join?token=…" value={link} onChangeText={setLink} autoCapitalize="none" accessibilityLabel="Invite link" /></View> : null}
          <ErrorText testID="join-error">{err}</ErrorText>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", marginTop: space(3) }}>
            <Btn title="Join organization" small kind={verify || (!params.token && !current && !needsVerify && invites?.length) ? "secondary" : "primary"} busy={busy} disabled={!token || !!current} onPress={() => void join()} testID="join-submit" />
          </View>
        </Card>
      </ScrollView>
    </Screen>
  );
}
