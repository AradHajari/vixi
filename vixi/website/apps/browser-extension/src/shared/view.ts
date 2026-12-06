// What the popup says about the connection. One pure function from the worker's Status to one of eight states, each with a
// short line for the header, a title and ONE plain-words next step. Never a raw error string: the worker's `reason` kinds
// are phrased here. All words live in STRINGS so a translation only has to replace this table (the popup had no i18n before).
import type { Status } from "./types";

export type ViewState = "connected" | "working" | "connecting" | "waiting" | "offline" | "signedout" | "paused" | "pairing";
export type Tone = "success" | "warn" | "neutral";

export interface View {
  state: ViewState;
  /** The few words beside the logo (the e2e tests and the store screenshots read it). */
  line: string;
  tone: Tone;
  title: string;
  /** What to do next, in plain words: one short line. The panel prints it only where there is something to do (offline, asleep, paused); elsewhere it is the tooltip of the status line. */
  next: string;
}

export const STRINGS = {
  connectedLine: "Vixi is ready",
  connectedTitle: (name: string) => `Connected as ${name}`,
  /** With the approving account (newer servers): the person sees at once whose Vixi this browser joined. */
  connectedAccountTitle: (name: string, account: string) => `Connected as ${name} to ${account}. Not you? Disconnect.`,
  connectedNext: "Ask Vixi to do something in your browser.",
  workingLine: "Vixi is working",
  workingNext: "Press Stop to pause Vixi in this browser.",
  connectingLine: "Connecting…",
  connectingTitle: "Connecting to Vixi AI",
  connectingNext: "This takes a few seconds.",
  startingLine: "Vixi is starting",
  startingTitle: "Connected, Vixi is getting ready",
  startingNext: "Vixi is registering this browser.",
  waitingLine: "Vixi is asleep",
  waitingTitle: "Vixi is asleep",
  waitingNext: "Message Vixi in the app to wake it.",
  offlineLine: "Offline",
  offlineTitle: "Can't reach Vixi AI",
  offlineNetworkNext: "Check your internet. Retrying by itself.",
  offlineServerNext: "Vixi AI is not answering. Retrying by itself.",
  offlineClockNext: "Fix this computer's date and time.",
  signedoutLine: "Not connected",
  signedoutTitle: "This browser is not connected",
  signedoutNext: "Connect, then approve this browser in Vixi AI.",
  revokedNext: "This browser was removed from your Vixi AI. Connect it again to use it.",
  pausedLine: "Paused",
  pausedTitle: "Vixi is paused",
  pausedNext: "Vixi can't use this browser.",
  pairingLine: "Waiting for approval",
  testOk: "Connection is working",
  testFailed: "No answer. Trying to reconnect.",
} as const;

export function connectionView(s: Status, onLine = true): View {
  const S = STRINGS;
  const connectedTitle = (name: string) => (s.account ? S.connectedAccountTitle(name, s.account) : S.connectedTitle(name));
  if (s.phase === "unpaired" || s.phase === "revoked") {
    return { state: "signedout", line: S.signedoutLine, tone: "neutral", title: S.signedoutTitle, next: s.phase === "revoked" ? S.revokedNext : S.signedoutNext };
  }
  if (s.phase === "pairing") return { state: "pairing", line: S.pairingLine, tone: "warn", title: S.pairingLine, next: "" };
  if (s.paused) return { state: "paused", line: S.pausedLine, tone: "warn", title: S.pausedTitle, next: S.pausedNext };
  if (s.phase === "online") {
    if (s.instance === "running") {
      // While a tool call runs the line says so: "ready" would be untrue with Vixi clicking in a tab.
      if (s.registered && s.activity) return { state: "working", line: S.workingLine, tone: "success", title: connectedTitle(s.deviceName), next: S.workingNext };
      return s.registered
        ? { state: "connected", line: S.connectedLine, tone: "success", title: connectedTitle(s.deviceName), next: S.connectedNext }
        : { state: "connecting", line: S.startingLine, tone: "warn", title: S.startingTitle, next: S.startingNext };
    }
    // Any other instance state (sleeping, stopped, waking, starting, draining…) means the person's Vixi is not up yet.
    if (s.instance) return { state: "waiting", line: S.waitingLine, tone: "neutral", title: S.waitingTitle, next: S.waitingNext };
    return { state: "connecting", line: S.connectingLine, tone: "warn", title: S.connectingTitle, next: S.connectingNext };
  }
  if (s.phase === "connecting") return { state: "connecting", line: S.connectingLine, tone: "warn", title: S.connectingTitle, next: S.connectingNext };
  // phase "offline": a drop a moment ago (no reason yet) still reads as connecting; a known failure reads as offline.
  const reason = !onLine ? "network" : s.reason;
  if (!reason) return { state: "connecting", line: S.connectingLine, tone: "warn", title: S.connectingTitle, next: S.connectingNext };
  const next = reason === "clock" ? S.offlineClockNext : reason === "server" ? S.offlineServerNext : S.offlineNetworkNext;
  return { state: "offline", line: S.offlineLine, tone: "warn", title: S.offlineTitle, next };
}
