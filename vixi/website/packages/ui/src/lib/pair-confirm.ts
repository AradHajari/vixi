import { HermesApiError, approvePairing, isPairCodeRejected, pairFacts, requesterText, type PairOutcome, type PairWords, type PairingClient } from "@hermes/client";
import { errorMessage } from "./hermes";
import type { PairInfo } from "@hermes/protocol";
import { askConfirm, splitQuestion } from "./confirm";
import { uiText } from "./ui-text";

export { requesterText };

/** What the person is asked before a pairing code is approved: the device's name and OS, and where it asked from. */
export function pairQuestion(info: Pick<PairInfo, "name" | "os" | "platform" | "requester">): string {
  const f = pairFacts(info, pairWords());
  const q = f.kind === "browser"
    ? uiText("pairConfirm.browser", "Allow the browser “{name}” ({os}) to use your Vixi AI?\n\nOnly continue if you just started this on your own browser.", { name: f.name, os: f.os })
    : uiText("pairConfirm.computer", "Allow the computer “{name}” ({os}) to use your Vixi AI?\n\nOnly continue if you just started this on your own computer.", { name: f.name, os: f.os });
  return f.from ? `${q}\n\n${uiText("pairConfirm.requester", "Requested from {from}.", { from: f.from })}` : q;
}

/** This app's words for the Vixi helper that asked ("Vixi AI app" / "Vixi command line"), never the raw user agent. */
export const pairWords = (): PairWords => ({
  app: uiText("pairConfirm.app", "Vixi AI app"),
  cli: uiText("pairConfirm.cli", "Vixi command line"),
});

/** A failed approve, in words: a code the server did not take reads "That code didn't work…" (translated), never the
 *  server's English "Code not found or expired". */
export function pairErrorMessage(e: unknown): string {
  return isPairCodeRejected(e) ? uiText("pairConfirm.codeInvalid", "That code didn't work. Check it and try again.") : errorMessage(e);
}

const defaultAsk = (m: string) => askConfirm(splitQuestion(m, uiText("pairConfirm.allow", "Allow")));

/**
 * Look the code up first and name the device before approving it (TST-extension-p2r-008: three forms approved a code
 * blind, so a code read out by someone else would have paired their computer). Resolves false when the person says no
 * (and then tells the requesting device at once when the client can: "Not now" = deny).
 * Throws the 403 `upgrade_required` the server would give when the plan already blocks this computer.
 */
export async function confirmPairing(
  client: { pairInfo(code: string): Promise<PairInfo>; denyPairing?(code: string): Promise<unknown> },
  code: string,
  ask: (message: string) => boolean | Promise<boolean> = defaultAsk,
): Promise<boolean> {
  const info = await client.pairInfo(code);
  // The plan blocks this one: say so (the callers show their Upgrade / Replace prompt for it) instead of asking "Allow?" first.
  if (info.limit) throw new HermesApiError(403, "upgrade_required", info.limit.message);
  const ok = await ask(pairQuestion(info));
  if (!ok) await client.denyPairing?.(code).catch(() => undefined);
  return ok;
}

/** Codes this page already acted on (Devices, Connections and AppRoot all look at `?pair=`; only one may ask). */
const takenCodes = new Set<string>();
/** Pages a desktop QR or pairing link opens with `?pair=<code>`: Devices (today's QR) and Connections (older apps). */
const PAIR_PAGES = ["/app/devices", "/app/connections"];

/**
 * The `?pair=<code>` of a scanned desktop QR (/app/devices?pair=…, older apps /app/connections?pair=…), taken once per
 * page load: null when there is none, it is malformed, or it was already taken. Pairing is control-only
 * (/v1/nodes/pair/info, /approve), so it must work while Vixi is asleep or in line (QA #48).
 */
export function takePairCode(pathname: string | null | undefined, search: string): string | null {
  if (!PAIR_PAGES.includes((pathname ?? "").replace(/\/+$/, ""))) return null;
  const code = new URLSearchParams(search).get("pair")?.trim();
  if (!code || !/^[A-Za-z0-9-]{4,24}$/.test(code) || takenCodes.has(code)) return null;
  takenCodes.add(code);
  return code;
}

/** Ask (naming the device), then approve. Resolves the approved computer's name, or null when the person said no. */
export async function approvePairCode(
  client: { pairInfo(code: string): Promise<PairInfo>; approveNode(code: string): Promise<{ name: string }>; denyPairing?(code: string): Promise<unknown> },
  code: string,
  ask?: (message: string) => boolean | Promise<boolean>,
): Promise<string | null> {
  if (!(await confirmPairing(client, code, ask))) return null;
  return (await client.approveNode(code)).name;
}

/**
 * The shared approve-with-confirm (packages/client pairing.ts) with this app's question: approved, declined (the
 * requester was told), or `limit` (show Upgrade and Replace). `replace` removes that computer first, then approves.
 */
export function approveWithConfirm(
  client: PairingClient,
  code: string,
  opts: { replace?: string; confirmed?: boolean; ask?: (message: string) => boolean | Promise<boolean> } = {},
): Promise<PairOutcome> {
  const ask = opts.ask ?? defaultAsk;
  return approvePairing(client, code, { replace: opts.replace, confirmed: opts.confirmed, ask: (_f, info) => ask(pairQuestion(info)) });
}
