// Dependency-free text helpers, importable as "@hermes/client/markers" by code that must not pull the client (and zod via
// @hermes/protocol) into a bundle: the marketing site formats chat titles too. Re-exported from the client barrel.
/*
 * Out-of-band injections (QA-017). The agent wraps a mid-turn message (a steer) in its own protocol marker
 * (`[OUT-OF-BAND USER MESSAGE — …]` … `[/OUT-OF-BAND USER MESSAGE]`, upstream agent/prompt_builder.py STEER_MARKER_*) and
 * stores it as a `user` row with `display_kind: "steer"`. Who wrote it depends on the transcript: in a chat only the person
 * steers (Send now while a turn runs); in a helper's transcript the lead (swarm send_to) and the budget wrap-up do. The
 * marker is protocol, never shown: not in bubbles, titles, previews, search snippets, prints or notifications.
 */
const OOB_OPEN = /\[OUT-OF-BAND USER MESSAGE\b[^\]\n]*(?:\]|$)/gm;   // a cut title may lose the closing "]"
const OOB_CLOSE = /\[\/OUT-OF-BAND USER MESSAGE[^\]\n]*(?:\]|$)/gm;
/** True when the text is wrapped in the agent's out-of-band marker. */
export const isOutOfBand = (text: string | null | undefined): boolean => !!text && /^\s*\[OUT-OF-BAND USER MESSAGE\b/.test(text);
/** `text` with every out-of-band marker removed (the words inside stay), trimmed. Other text is returned as it is. */
export function stripProtocolMarkers(text: string): string;
export function stripProtocolMarkers(text: string | null | undefined): string | null | undefined;
export function stripProtocolMarkers(text: string | null | undefined): string | null | undefined {
  if (!text || !text.includes("OUT-OF-BAND USER MESSAGE")) return text;
  return text.replace(OOB_OPEN, "").replace(OOB_CLOSE, "").replace(/\n{3,}/g, "\n\n").trim();
}
