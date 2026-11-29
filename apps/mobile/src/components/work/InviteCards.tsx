// Invites waiting for the signed-in account (GET /v1/invites/mine): one tap joins, no link to paste. Used on the Work
// tab when there's no organization yet and above the paste field on Join.
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { sanitizeServerCopy } from "@/lib/policy";
import { roleLabel, until } from "@/lib/work";
import { refreshInvites, refreshOrg, useWork, work } from "@/lib/workStore";
import { space } from "@/theme";
import { Btn, Card, CardHead, ErrorText, haptic } from "./ui";

export function InviteCards({ testID = "work-invites" }: { testID?: string }) {
  const router = useRouter();
  const invites = useWork((w) => w.invites);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<{ id: string; msg: string } | null>(null);
  useEffect(() => { if (invites === null) void refreshInvites(); }, [invites]);
  if (!invites?.length) return null;

  const join = async (id: string) => {
    setBusy(id); setErr(null);
    try {
      await work.acceptMyInvite(id);
      haptic.success();
      await refreshOrg();
      router.replace("/work");
    } catch (e) {
      setErr({ id, msg: e instanceof Error ? sanitizeServerCopy(e.message, Platform.OS) : String(e) });
    } finally { setBusy(null); }
  };

  return (
    <View style={{ gap: space(3) }} testID={testID}>
      {invites.map((i) => (
        <Card key={i.id} testID="work-invite">
          <CardHead icon="business-outline" lines={3} title={i.inviterName ? `${i.inviterName} invited you to ${i.orgName}` : `You're invited to ${i.orgName}`}
            subtitle={`As ${roleLabel(i.role).toLowerCase()} · expires ${until(i.expiresAt)}`} />
          {err?.id === i.id ? <ErrorText testID="work-invite-error">{err.msg}</ErrorText> : null}
          <View style={{ flexDirection: "row", justifyContent: "flex-end", marginTop: space(3) }}>
            <Btn title="Join" small busy={busy === i.id} disabled={!!busy && busy !== i.id} onPress={() => void join(i.id)} testID="work-invite-join" />
          </View>
        </Card>
      ))}
    </View>
  );
}
