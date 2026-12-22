/** Candidates and memories waiting for the user's decision. Local to this device, never synced. */
import type { MemoryKind } from "./ops.ts";
import type { MemoryView } from "./views.ts";

export const CHECKUP_MAX_CARDS = 12;

export type InboxState = "pending" | "snoozed" | "kept" | "forgotten";

/** A statement found in past chats. Nothing here is active memory until the user keeps it. */
export interface InboxItem {
  readonly id: string;
  /** Hash of the normalized statement; a hash seen before is never offered again. */
  readonly hash: string;
  readonly statement: string;
  readonly kind: MemoryKind;
  readonly scope: string;
  /** The scanner that found it, such as `claude-code` or `codex`. */
  readonly source: string;
  readonly quote: string | null;
  /** Distinct sessions that said it. */
  readonly sessions: number;
  readonly score: number;
  readonly state: InboxState;
  /** Epoch ms when it was found or decided; for a snoozed item, when it comes back. */
  readonly at: number;
}

export type InboxCandidate = Omit<InboxItem, "id" | "state">;

export interface InboxStore {
  /** Adds new candidates and returns how many were not known by hash. */
  add(candidates: ReadonlyArray<InboxCandidate>): number;
  get(id: string): InboxItem | undefined;
  /** Pending items plus snoozed ones that are due, best score first. */
  pending(limit: number): ReadonlyArray<InboxItem>;
  setState(id: string, state: InboxState, at: number): void;
}

export type CheckupReason =
  | "disputed"
  /** Dismissed repeatedly without ever being confirmed. */
  | "dismissed"
  /** Still recalled, but its evidence is old. */
  | "stale"
  /** A confirmed rule or preference that would otherwise be archived. */
  | "fading"
  | "pin_due"
  /** Over the global pin limit. */
  | "pin_overflow";

/** `id` is the memory's or the inbox item's own id. */
export type CheckupCard =
  | {
      readonly type: "memory";
      readonly id: string;
      readonly reason: CheckupReason;
      readonly memory: MemoryView;
    }
  | { readonly type: "candidate"; readonly id: string; readonly item: InboxItem };

export type CheckupAction =
  | { readonly type: "keep"; readonly id: string }
  | { readonly type: "edit"; readonly id: string; readonly statement: string }
  /** Archives a memory or drops a candidate; undoable, unlike erase. */
  | { readonly type: "forget"; readonly id: string }
  | { readonly type: "snooze"; readonly id: string }
  | { readonly type: "undo"; readonly undoToken: string };

export interface CheckupResult {
  /** The queue after the action. */
  readonly cards: ReadonlyArray<CheckupCard>;
  /** The memory the action kept, edited or archived; null when it touched none. */
  readonly memory: MemoryView | null;
  /** Pass to `undo`; null when there is nothing to take back. */
  readonly undoToken: string | null;
}

export interface BootstrapOptions {
  /** Without it the scan is a preview and writes nothing. */
  readonly apply?: boolean | undefined;
  /** Scanner names; every available source when omitted. */
  readonly sources?: ReadonlyArray<string> | undefined;
}

export interface BootstrapResult {
  readonly applied: boolean;
  readonly sources: ReadonlyArray<{
    readonly source: string;
    readonly sessions: number;
    readonly candidates: number;
  }>;
  readonly candidates: ReadonlyArray<InboxCandidate>;
  /** Items new to the inbox; 0 for a preview. */
  readonly added: number;
}
