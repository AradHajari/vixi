// Shake-to-report and "Report a problem": shake the phone anywhere in the app (or use Settings) to open a sheet with a
// note, an optional screenshot (taken just before the sheet opened; you can remove it) and the app/device details.
// Sends to Vixi AI, or copies the details / opens an email if sending isn't possible.
import * as Clipboard from "expo-clipboard";
import { usePathname, useSegments } from "expo-router";
import { useState } from "react";
import { Image, Keyboard, Linking, StyleSheet, Text, View } from "react-native";
import { newId } from "@/lib/turns";
import { hermes } from "@/lib/hermes";
import { useStore } from "@/lib/store";
import { isNetworkError } from "@/lib/trust/network";
import { markOffline, useOnline } from "@/lib/trust/netState";
import { buildContentReport, buildReport, mailtoUrl, NOTE_MAX, reportDisclosure, reportText, toPayload, type Report } from "@/lib/trust/report";
import { closeReport, deviceFacts, dropScreenshot, openReport, useReportState, useShakePref } from "@/lib/trust/reportStore";
import { useShake } from "@/lib/trust/useShake";
import { colors, radius, space, type, themed, weight } from "@/theme";
import { Button, CheckMark, Field, Sheet } from "./ui";

export function ReportHost() {
  const segments = useSegments();
  const pathname = usePathname();
  const shakeOn = useShakePref();
  const st = useReportState();
  const screen = segments.length ? "/" + segments.join("/") : pathname;
  useShake(() => { void openReport(screen); }, shakeOn && !st.open);
  return <ReportSheet />;
}

type Phase = "write" | "sending" | "sent" | "failed";

function ReportSheet() {
  const st = useReportState();
  const online = useOnline();
  const signedIn = useStore((s) => s.signedIn);
  const instance = useStore((s) => s.instance);
  const [note, setNote] = useState("");
  const [phase, setPhase] = useState<Phase>("write");
  const [id, setId] = useState(() => newId("rep"));
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const answerId = st.answerId;
  const report = (): Report => answerId ? buildContentReport({ id, messageId: answerId, note, env: { ...deviceFacts(), online, screen: st.screen, signedIn, instanceStatus: instance?.status ?? null } }) : buildReport({ id, note, screenshot: st.screenshot, env: { ...deviceFacts(), online, screen: st.screen, signedIn, instanceStatus: instance?.status ?? null } });
  const close = () => {
    Keyboard.dismiss();
    closeReport();
    // Keep the note if it didn't go through; start fresh after a sent report.
    if (phase === "sent") { setNote(""); setPhase("write"); setId(newId("rep")); setError(null); setCopied(false); }
  };

  const send = async () => {
    const r = report();
    setPhase("sending"); setError(null);
    try {
      await hermes.sendFeedback(r.id, toPayload(r));
      setPhase("sent");
    } catch (e) {
      if (isNetworkError(e)) markOffline();
      setError(isNetworkError(e) ? "No signal, so this couldn't be sent." : e instanceof Error ? e.message : "This couldn't be sent.");
      setPhase("failed");
    }
  };
  const copy = async () => { await Clipboard.setStringAsync(reportText(report())); setCopied(true); setTimeout(() => setCopied(false), 1600); };
  const email = () => { void Linking.openURL(mailtoUrl(report())).catch(() => { void copy(); setError("No mail app found. The details were copied instead."); }); };

  const r = report();
  const d = r.env;
  const empty = answerId ? false : !note.trim();
  return (
    <Sheet open={st.open} onClose={close} title={phase === "sent" ? "Thanks" : answerId ? "Report this answer" : "Report a problem"} testID="report-sheet"
      footer={phase === "sent" ? (
        <Button title="Done" onPress={close} testID="report-done" />
      ) : (
        <View style={{ gap: space(2) }}>
          {signedIn && phase !== "failed" ? (
            <Button title={phase === "sending" ? "Sending…" : "Send report"} busy={phase === "sending"} disabled={empty || phase === "sending"} onPress={() => void send()} testID="report-send" />
          ) : (
            <>
              {signedIn ? <Button title="Try sending again" disabled={empty} onPress={() => void send()} testID="report-retry" /> : null}
              <Button title="Email us" kind={signedIn ? "secondary" : "primary"} icon="mail-outline" disabled={empty} onPress={email} testID="report-email" />
              <Button title={copied ? "Copied" : "Copy details"} kind="secondary" icon={copied ? "checkmark" : "copy-outline"} disabled={empty} onPress={() => void copy()} testID="report-copy" />
            </>
          )}
        </View>
      )}>
      {phase === "sent" ? (
        <View style={{ alignItems: "center", paddingVertical: space(4) }} testID="report-sent">
          <View style={styles.done}><CheckMark size={24} color={colors.successText} /></View>
          <Text style={[type.body, { marginTop: space(3), textAlign: "center" }]}>We got your report. Thank you for telling us.</Text>
        </View>
      ) : (
        <>
          <Text style={[type.small, { marginBottom: space(3) }]}>{answerId ? "Tell us what was wrong with this answer (optional). We send only which answer it was, not what it said, unless you write it here." : "What went wrong? What did you expect to happen?"}</Text>
          <Field value={note} onChangeText={(t) => setNote(t.slice(0, NOTE_MAX))} multiline placeholder={answerId ? "Add a note (optional)" : "Describe the problem"}
            style={styles.input} editable={phase !== "sending"} accessibilityLabel="Describe the problem" testID="report-note" maxLength={NOTE_MAX} autoCapitalize="sentences" autoCorrect />
          {st.screenshot ? (
            <View style={styles.shot} testID="report-screenshot">
              <Image source={{ uri: `data:${st.screenshot.mime};base64,${st.screenshot.base64}` }} style={styles.thumb} resizeMode="cover" accessibilityLabel="Screenshot of the screen you were on" />
              <View style={{ flex: 1 }}>
                <Text style={[type.ui, { fontWeight: weight.medium }]}>Screenshot attached</Text>
                <Text style={type.small}>It may show private content on your screen.</Text>
              </View>
              <Button title="Remove" kind="ghost" size="sm" onPress={dropScreenshot} testID="report-remove-shot" />
            </View>
          ) : null}
          <Text style={[type.small, { marginTop: space(3) }]} testID="report-details">
            {reportDisclosure(d, online, !!st.screenshot)}{answerId ? " Not the answer itself." : ""}
          </Text>
          {error ? <Text style={[type.small, { color: colors.dangerText, marginTop: space(2) }]} testID="report-error" accessibilityRole="alert">{error}</Text> : null}
        </>
      )}
    </Sheet>
  );
}

export { openReport };
const styles = themed(() => StyleSheet.create({
  input: { minHeight: 112, maxHeight: 200 },
  done: { width: 44, height: 44, borderRadius: radius.field, backgroundColor: colors.successSoft, alignItems: "center", justifyContent: "center" },
  shot: { flexDirection: "row", alignItems: "center", gap: space(3), padding: space(2), borderRadius: radius.md, backgroundColor: colors.hover },
  thumb: { width: 44, height: 78, borderRadius: radius.sm, backgroundColor: colors.pressed },
}));
