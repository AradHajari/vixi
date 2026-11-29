// tavix://auth/callback?exchange=… (SSO return). Usually the sign-in screen's auth session already handled it; this
// route covers the browser handing the link to the app directly (Android Custom Tabs), and shows `?error=`.
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { Button, IconTile, Skeleton } from "@/components/ui";
import { hermes } from "@/lib/hermes";
import { completeSsoExchange } from "@/lib/sso";
import { afterSignIn, getState } from "@/lib/store";
import { colors, radius, space, type } from "@/theme";

export default function AuthCallback() {
  const { exchange, error } = useLocalSearchParams<{ exchange?: string; error?: string }>();
  const router = useRouter();
  const [err, setErr] = useState<string | null>(error ?? null);
  useEffect(() => {
    if (!exchange || error) return;
    completeSsoExchange(exchange)
      .then(() => { if (!getState().signedIn) afterSignIn(); router.replace("/"); })
      .catch((e) => { if (hermes.signedIn) router.replace("/"); else setErr(e instanceof Error ? e.message : "Sign-in link expired."); });
  }, [exchange, error]);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: "center", justifyContent: "center", padding: space(8) }}>
      {err ? (
        <>
          <IconTile icon="alert-circle-outline" size={44} color={colors.textDim} />
          <Text style={[type.title3, { textAlign: "center", marginTop: space(4) }]} accessibilityRole="header">Couldn't sign you in</Text>
          <Text style={[type.body, { color: colors.textDim, textAlign: "center", marginTop: space(1), marginBottom: space(6), maxWidth: 300 }]} testID="sso-error">{err}</Text>
          <Button title="Back to sign in" onPress={() => router.replace("/sign-in")} style={{ minWidth: 200 }} />
        </>
      ) : (
        <View style={{ alignItems: "center", gap: space(3) }} accessibilityRole="progressbar" accessibilityLabel="Signing you in">
          <Skeleton width={44} height={44} radius={radius.field} />
          <Text style={type.small}>Signing you in…</Text>
        </View>
      )}
    </View>
  );
}
