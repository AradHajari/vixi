import type { MemoryKind } from "./ops.ts";
import type { MemoryOrigin } from "./store.ts";

/** Why a statement is not worth keeping for years. */
export const ADMISSION_REASONS = [
  "transient_task",
  "code_trivia",
  "repo_docs",
  "uninformative",
] as const;
export type AdmissionReason = (typeof ADMISSION_REASONS)[number];

export interface AdmissionInput {
  readonly statement: string;
  readonly origin: MemoryOrigin;
  readonly kind?: MemoryKind | undefined;
  readonly slot?: string | undefined;
  /** The user asked for this to be remembered, so only the secret check still applies. */
  readonly explicit?: boolean | undefined;
  /** Passages of the repo's own instructions and README. The caller reads and caches the files. */
  readonly repoDocs?: ReadonlyArray<string> | undefined;
}

export type AdmissionResult =
  | { readonly status: "ok" }
  | { readonly status: "rejected"; readonly reason: AdmissionReason }
  /** Plausible but unproven: goes to the Checkup inbox instead of active memory. */
  | { readonly status: "review"; readonly reason: AdmissionReason };

/** Pure gate in front of agent, extractor and import writes. Admits everything until it has rules. */
export const admit = (_input: AdmissionInput): AdmissionResult => ({ status: "ok" });
