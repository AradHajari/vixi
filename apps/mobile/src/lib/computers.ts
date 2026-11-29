// Control room glue for the phone: deep links for pairing. The pure logic (codes, states, prompts) lives in @hermes/client.
import { isUpgradeRequired, pairCodeFrom } from "@hermes/client";
import { hasFeature, isBrowserOs, upgradeMessage, type ComputerNode, type PlanId } from "@hermes/protocol";
import { sanitizeServerCopy } from "@/lib/policy";

/** `hermes://pair?code=ABCD-2345` (a scanned QR opened by the camera app) → the confirm screen. Null for anything else. */
export function pairPathFor(url: string): string | null {
  if (!/^(?:tavix|hermes):\/\/\/?pair(?:[/?#]|$)/i.test(url) && !/^https:\/\/[^/]+\/(?:app\/)?pair(?:[/?#]|$)/i.test(url)) return null;
  const code = pairCodeFrom(url);
  return code ? `/computers/pair?code=${encodeURIComponent(code)}` : null;
}

/** The text of the Face ID / fingerprint prompt for pairing. The name comes from the computer, so strip control and bidi characters and cap it. */
export function pairConfirmPrompt(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim().slice(0, 40) || "this computer";
  return `Connect ${clean} to your Vixi AI`;
}

/** Computers that count toward the plan limit (not browsers): the list on the Computers screen. */
export function ownComputers(nodes: ComputerNode[] | null): ComputerNode[] {
  return (nodes ?? []).filter((n) => n.computer !== false && !(n.caps.includes("browser") && !n.caps.includes("terminal")));
}

/** Free pre-check before Face ID: the cached plan and computer list already show the second-computer limit. Null when pairing may go ahead (the server still decides). */
export function pairLimitMessage(plan: PlanId | null | undefined, nodes: ComputerNode[] | null, target?: { platform?: string; os?: string } | null): string | null {
  // Browsers (Chrome/Safari extensions) pair through the same flow but never count toward the limit (server: isBrowserOs).
  if (target && (target.platform === "browser" || isBrowserOs(target.os ?? ""))) return null;
  if (!plan || hasFeature(plan, "multipleComputers") || ownComputers(nodes).length < 1) return null;
  return upgradeMessage("multipleComputers");
}

/** Why pairing failed, in words for the phone. `upgrade` means the plan does not allow another computer: show the Upgrade note, not a red line. */
export function pairFailure(e: unknown, os: string): { text: string; upgrade: boolean } {
  const code = (e as { code?: string } | null)?.code;
  return { upgrade: isUpgradeRequired(e), text: e instanceof Error ? sanitizeServerCopy(e.message, os, code) : "Couldn't connect that computer." };
}
