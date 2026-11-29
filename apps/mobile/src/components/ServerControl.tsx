// The quiet "Server" line under the sign-in form, and the sheet that changes it. The rules are in @hermes/client server.ts:
// the server is looked up, shown by name, and used only after the person trusts it.
import { discoverServer, parseServerAddress, ServerError, type DiscoveredServer, type ServerErrorCode } from "@hermes/client";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Button, Field, Sheet, SheetOption, Toggle } from "@/components/ui";
import { tr } from "@/i18n";
import { PLAIN_HTTP } from "@/lib/config";
import { chooseServer, currentServer } from "@/lib/server";
import { colors, space, themed, type } from "@/theme";

const ERRORS: Record<ServerErrorCode | "failed" | "noHttp", string> = {
  empty: "Enter a server address.",
  invalid: "That isn’t a server address. Enter something like vixi.example.com.",
  insecure: "This address needs https. Plain http works only for this device and private network addresses.",
  official: "That address belongs to Vixi Cloud. Choose Vixi Cloud instead.",
  unreachable: "Can’t reach that server. Check the address and that the server is running.",
  redirected: "That address forwards to another one. Enter the final address instead.",
  notVixi: "There’s no Vixi server at that address.",
  badEndpoints: "That server’s addresses aren’t safe to use. Ask the person who runs it to check its settings.",
  failed: "Couldn’t change the server. Try again.",
  noHttp: "Phones block plain http, even on a private network. Set up https on your server to use it here.",
};
const hostOf = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

export function ServerControl({ disabled }: { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const server = currentServer();
  return (
    <>
      <Button testID="server-control" kind="ghost" size="sm" icon="globe-outline" disabled={disabled} style={{ alignSelf: "center", marginTop: space(3) }}
        title={`${tr("Server")}: ${server ? hostOf(server.origin) : "Vixi Cloud"}`} onPress={() => setOpen(true)} />
      {open ? <Picker onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function Picker({ onClose }: { onClose: () => void }) {
  const now = currentServer();
  const [own, setOwn] = useState(!!now);
  const [address, setAddress] = useState(now?.origin ?? "");
  const [found, setFound] = useState<DiscoveredServer | null>(null);
  const [trustOthers, setTrustOthers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<keyof typeof ERRORS | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof ServerError ? e.code : "failed"); }
    setBusy(false);
  };
  const next = () => run(async () => {
    if (!own) { if (now) await chooseServer(null); else onClose(); return; }
    const { origin, insecure } = parseServerAddress(address);
    if (insecure && !PLAIN_HTTP) { setError("noHttp"); return; }
    setTrustOthers(false);
    setFound(await discoverServer(origin));
  });
  const close = () => { if (!busy) onClose(); };

  if (found) {
    return (
      <Sheet open onClose={close} title={tr("Trust this server?")} testID="server-confirm">
        <Text style={type.heading} testID="server-host">{hostOf(found.origin)}</Text>
        <Text style={styles.text}>{tr("Your password, messages and files will go to this server. Continue only if you know who runs it.")}</Text>
        {found.insecure ? <Text style={styles.text}>{tr("This connection isn’t encrypted. Anyone on the same network could read it. Use it only on a network you trust.")}</Text> : null}
        {found.otherHosts.length ? (
          <View>
            <Text style={styles.text}>{tr("This server also uses these addresses:")}</Text>
            {found.otherHosts.map((h) => <Text key={h} style={type.body}>{h}</Text>)}
            <View style={styles.row}>
              <Text style={[type.body, { flex: 1 }]}>{tr("I trust these addresses too")}</Text>
              <Toggle testID="server-trust-others" label={tr("I trust these addresses too")} value={trustOthers} onValueChange={setTrustOthers} />
            </View>
          </View>
        ) : null}
        {found.needsSetup ? <Text style={styles.text}>{tr("This server isn’t set up yet. Open its setup link in a browser first, then sign in here.")}</Text> : null}
        {error ? <Text style={styles.error} accessibilityLiveRegion="polite">{tr(ERRORS[error])}</Text> : null}
        <Button testID="server-connect" title={tr("Connect")} busy={busy} disabled={found.otherHosts.length > 0 && !trustOthers} style={{ marginTop: space(4) }} onPress={() => run(() => chooseServer(found))} />
        <Button title={tr("Back")} kind="ghost" disabled={busy} style={{ marginTop: space(2) }} onPress={() => { setFound(null); setError(null); }} />
      </Sheet>
    );
  }
  return (
    <Sheet open onClose={close} title={tr("Choose a server")} testID="server-sheet">
      <Text style={styles.text}>{tr("Your password, messages and files go to the server you choose.")}</Text>
      <SheetOption testID="server-cloud" label={"Vixi Cloud"} description={tr("The Vixi AI service. This is the default.")} selected={!own} onPress={() => { setOwn(false); setError(null); }} />
      <SheetOption testID="server-own" label={tr("Self-hosted server")} description={tr("A Vixi server that you or your team runs.")} selected={own} onPress={() => setOwn(true)} />
      {own ? <View style={{ marginTop: space(3) }}><Field testID="server-address" label={tr("Server address")} placeholder="vixi.example.com" value={address} onChangeText={(v) => { setAddress(v); setError(null); }} keyboardType="url" autoComplete="off" /></View> : null}
      {error ? <Text style={styles.error} testID="server-error" accessibilityLiveRegion="polite">{tr(ERRORS[error])}</Text> : null}
      <Button testID="server-continue" title={tr("Continue")} busy={busy} style={{ marginTop: space(3) }} onPress={next} />
    </Sheet>
  );
}

const styles = themed(() => StyleSheet.create({
  text: { ...type.small, marginTop: space(2), marginBottom: space(2) },
  error: { ...type.small, color: colors.dangerText, marginTop: space(2) },
  row: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 44, marginTop: space(2) },
}));
