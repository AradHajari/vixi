import { HermesApiError } from "@hermes/client";
import type { PairInfo } from "@hermes/protocol";
import { askConfirm, splitQuestion } from "./confirm";
import { uiText } from "./ui-text";

/** What the person is asked before a typed pairing code is approved (the connect page already names the device; the typed-code forms did not). */
export function pairQuestion(info: Pick<PairInfo, "name" | "os" | "platform" | "requester">): string {
  const browser = info.platform === "browser";
  const q = browser
    ? uiText("pairConfirm.browser", "Allow the browser “{name}” ({os}) to use your Vixi AI?\n\nOnly continue if you just started this on your own browser.", { name: info.name, os: info.os })
    : uiText("pairConfirm.computer", "Allow the computer “{name}” ({os}) to use your Vixi AI?\n\nOnly continue if you just started this on your own computer.", { name: info.name, os: info.os });
  const from = requesterText(info.requester);
  return from ? `${q}\n\n${uiText("pairConfirm.requester", "Requested from {from}.", { from })}` : q;
}

/** "203.0.113.9 · Vixi AI 1.4 (macOS)": the requesting address and a short app/browser name, or "" when the server did not say. */
export function requesterText(r: PairInfo["requester"]): string {
  const ip = typeof r?.ip === "string" ? r.ip.trim().slice(0, 64) : "";
  const agent = typeof r?.agent === "string" ? shortAgent(r.agent) : "";
  return [ip, agent].filter(Boolean).join(" · ");
}

function shortAgent(ua: string): string {
  const s = ua.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  // Control already sends a coarse "Chrome on macOS" (routes/account.ts coarseAgent): keep it whole. Raw UAs carry "/".
  if (!s.includes("/")) return s.slice(0, 48);
  const known = /(Vixi[ A-Za-z]*\/[\d.]+|Edg\/[\d]+|Firefox\/[\d]+|Chrome\/[\d]+|Version\/[\d.]+ Safari)/.exec(s)?.[1];
  const name = known ? known.replace("Edg/", "Edge ").replace("Version/", "Safari ").replace(/ Safari$/, "").replace("/", " ") : s.split(/[\s(]/)[0] ?? "";
  return name.slice(0, 48);
}

/**
 * Look the code up first and name the device before approving it (TST-extension-p2r-008: three forms approved a code
 * blind, so a code read out by someone else would have paired their computer). Resolves false when the person says no.
 * Throws the 403 `upgrade_required` the server would give when the plan already blocks this computer.
 */
export async function confirmPairing(
  client: { pairInfo(code: string): Promise<PairInfo> },
  code: string,
  ask: (message: string) => boolean | Promise<boolean> = (m) => askConfirm(splitQuestion(m, uiText("pairConfirm.allow", "Allow"))),
): Promise<boolean> {
  const info = await client.pairInfo(code);
  // The plan blocks this one: say so (the callers show their Upgrade prompt for it) instead of asking "Allow?" first.
  if (info.limit) throw new HermesApiError(403, "upgrade_required", info.limit.message);
  return ask(pairQuestion(info));
}

/** Codes this page already acted on (the Connections page and AppRoot both look at `?pair=`; only one may ask). */
const takenCodes = new Set<string>();

/**
 * The `?pair=<code>` of a scanned desktop QR (/app/connections?pair=…), taken once per page load: null when there is
 * none, it is malformed, or it was already taken. Pairing is control-only (/v1/nodes/pair/info, /approve), so it must
 * work while Vixi is asleep or in line, when the Connections page itself sits behind the wake gate (QA #48).
 */
export function takePairCode(pathname: string | null | undefined, search: string): string | null {
  if ((pathname ?? "").replace(/\/+$/, "") !== "/app/connections") return null;
  const code = new URLSearchParams(search).get("pair")?.trim();
  if (!code || !/^[A-Za-z0-9-]{4,24}$/.test(code) || takenCodes.has(code)) return null;
  takenCodes.add(code);
  return code;
}

/** Ask (naming the device), then approve. Resolves the approved computer's name, or null when the person said no. */
export async function approvePairCode(
  client: { pairInfo(code: string): Promise<PairInfo>; approveNode(code: string): Promise<{ name: string }> },
  code: string,
  ask?: (message: string) => boolean | Promise<boolean>,
): Promise<string | null> {
  if (!(await confirmPairing(client, code, ask))) return null;
  return (await client.approveNode(code)).name;
}
