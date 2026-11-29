// Approval mode for one chat (pure helpers): the Settings default, applied by the instance as Hermes approvals.mode,
// plus a per-chat override with the same three modes (Ask / Smart / Auto). The hook lives in useApprovalMode.ts.
import type { ApprovalState } from "@hermes/client";
import type { ReviewMode } from "@hermes/protocol";
import { reviewModeInfo } from "@hermes/protocol";

/** The one-word mode name, the same words the web pill and segmented control use (messages app.chat.permission.pill). */
export function modeName(mode: ReviewMode): string {
  return mode === "manual" ? "Ask" : reviewModeInfo(mode).short;
}

/** Short chip text, e.g. "Ask" or "Smart · this chat" (the same mode word as the sheet and the web pill). */
export function chipLabel(state: Pick<ApprovalState, "effective" | "sessionMode">): string {
  return modeName(state.effective) + (state.sessionMode ? " · this chat" : "");
}
