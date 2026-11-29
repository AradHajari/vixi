// Crash screens. A render error in one screen shows "Something went wrong on this screen" in place of that screen only
// (ScreenBoundary: the root Stack and the tab bar wrap every screen in one through `screenLayout`), with Try again
// (re-mounts just that screen; once a retry has failed too, Reload Vixi AI goes back to the start screen) and Report
// (error, stack, component stack, app version and device to POST /v1/feedback, the shake-to-report endpoint; Copy
// details / Email instead when it can't be sent). AppBoundary is the last line around the whole navigator. The real
// stack always goes to console.error. The approval hosts sit outside both, so a crashed screen never blocks them.
import * as Clipboard from "expo-clipboard";
import { router } from "expo-router";
import { Component, Fragment, useState, type ErrorInfo, type ReactNode } from "react";
import { Linking, Text, View } from "react-native";
import { tr } from "@/i18n";
import { hermes } from "@/lib/hermes";
import { useStore } from "@/lib/store";
import { crashNote } from "@/lib/trust/crash";
import { buildReport, mailtoUrl, reportText, scrubRoute, toPayload, type Report } from "@/lib/trust/report";
import { deviceFacts } from "@/lib/trust/reportStore";
import { newId } from "@/lib/turns";
import { colors, space, type } from "@/theme";
import { Vixi } from "./brand";
import { Button, CheckMark, IconTile } from "./ui";

/** A retry counts as failed when the same screen crashes again within this long. */
const RETRY_WINDOW_MS = 30_000;

type Props = {
  children: ReactNode;
  /** Names the boundary in reports and logs (the route name). */
  name?: string;
  /** A new value clears a caught error (a theme switch rebuilds the tree, so a stale failure must not stick). */
  resetKey?: unknown;
  /** "screen": one screen (the rest of the app keeps working). "app": the whole app. */
  variant?: "screen" | "app";
};
type State = { error: Error | null; componentStack: string; attempt: number; retriedAt: number; retryFailed: boolean };

const toError = (e: unknown) => (e instanceof Error ? e : new Error(typeof e === "string" ? e : String(e)));

export class ScreenBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: "", attempt: 0, retriedAt: 0, retryFailed: false };
  static getDerivedStateFromError(e: unknown): Partial<State> { return { error: toError(e) }; }
  componentDidCatch(e: unknown, info: ErrorInfo) {
    const error = toError(e);
    console.error(`[app] ${this.props.name ?? "screen"} crashed: ${error.message}\n${error.stack ?? ""}\nComponent stack:${info.componentStack ?? ""}`);
    this.setState((s) => ({ componentStack: info.componentStack ?? "", retryFailed: s.retriedAt > 0 && Date.now() - s.retriedAt < RETRY_WINDOW_MS }));
  }
  componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey && (this.state.error || this.state.retriedAt)) {
      this.setState((s) => ({ error: null, componentStack: "", attempt: s.attempt + 1, retriedAt: 0, retryFailed: false }));
    }
  }
  /** Re-mounts the children (a new key): the screen starts again without restarting the app. */
  retry = () => this.setState((s) => ({ error: null, componentStack: "", attempt: s.attempt + 1, retriedAt: Date.now() }));
  restart = () => {
    this.setState((s) => ({ error: null, componentStack: "", attempt: s.attempt + 1, retriedAt: 0, retryFailed: false }));
    try { router.replace("/"); } catch { /* the navigator itself is gone: remounting is all we can do */ }
  };
  render() {
    const { error, componentStack, attempt, retryFailed } = this.state;
    if (!error) return <Fragment key={attempt}>{this.props.children}</Fragment>;
    return (
      <CrashView name={this.props.name ?? "screen"} error={error} componentStack={componentStack} variant={this.props.variant ?? "screen"}
        retryFailed={retryFailed} onRetry={this.retry} onRestart={this.restart} />
    );
  }
}

/** The last line around the whole navigator. */
export function AppBoundary({ children, resetKey }: { children: ReactNode; resetKey?: number }) {
  return <ScreenBoundary name="app" variant="app" resetKey={resetKey}>{children}</ScreenBoundary>;
}

type Phase = "idle" | "sending" | "sent" | "failed";

function CrashView({ name, error, componentStack, variant, retryFailed, onRetry, onRestart }: {
  name: string; error: Error; componentStack: string; variant: "screen" | "app"; retryFailed: boolean; onRetry: () => void; onRestart: () => void;
}) {
  const signedIn = useStore((s) => s.signedIn);
  const [phase, setPhase] = useState<Phase>("idle");
  const [copied, setCopied] = useState(false);
  const [id] = useState(() => newId("rep"));
  const report = (): Report => buildReport({
    id, note: crashNote(name, error, componentStack),
    env: { ...deviceFacts(), online: true, screen: scrubRoute(name.startsWith("/") ? name : `/${name}`), signedIn, instanceStatus: null },
  });
  const send = async () => {
    setPhase("sending");
    try { await hermes.sendFeedback(id, toPayload(report())); setPhase("sent"); } catch (e) { console.error("[app] crash report not sent", e); setPhase("failed"); }
  };
  const app = variant === "app";
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: "center", justifyContent: "center", padding: space(8) }} testID="app-crashed" accessibilityRole="alert">
      {app ? <Vixi pose="sleep" size={96} /> : <IconTile icon="alert-circle-outline" size={44} color={colors.textDim} />}
      <Text style={[type.title3, { textAlign: "center", marginTop: space(4) }]} accessibilityRole="header">{tr(app ? "Something went wrong" : "Something went wrong on this screen")}</Text>
      <Text style={[type.body, { color: colors.textDim, textAlign: "center", marginTop: space(1), maxWidth: 300 }]}>
        {tr(retryFailed ? "That didn't fix it. Reloading Vixi AI usually does." : app ? "Vixi AI hit a problem. Try again, or report it so we can fix it." : "The rest of Vixi AI still works. Try again, or report it so we can fix it.")}
      </Text>
      <View style={{ alignSelf: "center", width: "100%", maxWidth: 280, gap: space(2), marginTop: space(6) }}>
        {retryFailed
          ? <Button title={tr("Reload Vixi AI")} onPress={onRestart} testID="app-restart" />
          : <Button title={tr("Try again")} onPress={onRetry} testID="app-retry" />}
        {phase === "sent"
          ? <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space(2), minHeight: 44 }}><CheckMark size={16} /><Text style={type.small} accessibilityRole="text" testID="app-report-sent">{tr("Thanks. We got the report.")}</Text></View>
          : <Button title={tr(phase === "sending" ? "Sending…" : "Report")} kind="ghost" busy={phase === "sending"} onPress={() => void send()} testID="app-report" />}
        {phase === "failed" ? (
          <>
            <Text style={[type.small, { textAlign: "center", color: colors.dangerText }]}>{tr("Couldn't send the report. Copy the details or email them to us instead.")}</Text>
            <Button title={tr(copied ? "Copied" : "Copy details")} kind="secondary" size="md" onPress={() => { void Clipboard.setStringAsync(reportText(report())).then(() => setCopied(true)); }} />
            <Button title={tr("Email instead")} kind="ghost" size="md" onPress={() => { void Linking.openURL(mailtoUrl(report())).catch(() => undefined); }} />
          </>
        ) : null}
      </View>
    </View>
  );
}
