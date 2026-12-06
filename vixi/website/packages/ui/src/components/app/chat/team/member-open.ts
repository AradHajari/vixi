// What a helper's chat shows the moment it opens (S12 F4: WebKit showed a skeleton for ~2 s while the transcript loaded,
// although the tree already knew the task, its helpers, its asks and what it waits for).

export type MemberChatBody = "gone" | "error" | "skeleton" | "thread";

export interface MemberOpenState {
  gone: boolean;
  /** useMemberTranscript's state: "loading" only while there is no cached transcript (a refresh never flickers). */
  txState: string;
  /** The task its parent gave it (stored goal, transcript or tree), "" when unknown. */
  task: string;
  /** The tree has a row for it (name, status, sub-helpers, asks, wait). */
  hasNode: boolean;
}

/** The chat body: the whole skeleton only when nothing is known yet (a cold link); else the thread at once. */
export function memberChatBody(s: MemberOpenState): MemberChatBody {
  if (s.gone) return "gone";
  if (s.txState === "error") return "error";
  if (s.txState === "loading" && !s.task && !s.hasNode) return "skeleton";
  return "thread";
}

/** In the thread, only the turns wait for the transcript (two quiet lines); everything else is drawn from the tree. */
export function turnsPending(s: Pick<MemberOpenState, "txState">): boolean {
  return s.txState === "loading";
}
