import {
  INJECT_SENSITIVITY_LIMIT,
  RECALL_CONTEXT_TOKENS,
  memoryContextBlock,
  type Primer,
} from "./primer.ts";
import type { ScopeContext } from "./scope.ts";
import type { MemoryStore } from "./store.ts";
import { jaccard } from "./views.ts";

/** Seed overlap below which a turn counts as a new topic and gets fresh recall. */
export const TOPIC_SHIFT_JACCARD = 0.3;
const SESSION_LIMIT = 512;

interface SessionState {
  readonly primer: Primer;
  readonly sent: Set<string>;
  seeds: ReadonlySet<string>;
}

export interface TurnMemory {
  /** `<memory_context>` block to send with the turn, or "" for nothing. */
  readonly block: string;
  readonly primerRev: string;
  readonly primerSent: boolean;
  readonly recalledIds: ReadonlyArray<string>;
}

/**
 * Per provider session memory context. The primer is built once per session key and reused
 * byte-for-byte, so it never invalidates the provider's prompt cache. A new key (new thread, a
 * restarted or compacted provider session) gets a fresh primer.
 */
export class MemorySessions {
  readonly #store: MemoryStore;
  readonly #sessions = new Map<string, SessionState>();

  constructor(store: MemoryStore) {
    this.#store = store;
  }

  primerFor(sessionKey: string, context: ScopeContext): Primer {
    return this.#session(sessionKey, context).state.primer;
  }

  #session(sessionKey: string, context: ScopeContext) {
    const existing = this.#sessions.get(sessionKey);
    if (existing !== undefined) {
      this.#sessions.delete(sessionKey);
      this.#sessions.set(sessionKey, existing);
      return { state: existing, fresh: false };
    }
    const state: SessionState = {
      primer: this.#store.primer(context),
      sent: new Set(),
      seeds: new Set(),
    };
    for (const id of state.primer.ids) state.sent.add(id);
    this.#sessions.set(sessionKey, state);
    for (const oldest of this.#sessions.keys()) {
      if (this.#sessions.size <= SESSION_LIMIT) break;
      this.#sessions.delete(oldest);
    }
    return { state, fresh: true };
  }

  forTurn(input: {
    readonly sessionKey: string;
    readonly text: string;
    readonly context: ScopeContext;
    /** Embedding of `text`, when the caller had one in time; recall stays lexical without it. */
    readonly queryVector?: Float32Array | undefined;
    readonly embModel?: string | undefined;
  }): TurnMemory {
    const { state, fresh } = this.#session(input.sessionKey, input.context);
    const result = this.#store.recall({
      query: input.text,
      context: input.context,
      budget: RECALL_CONTEXT_TOKENS,
      maxSensitivity: INJECT_SENSITIVITY_LIMIT - 1,
      exclude: state.sent,
      queryVector: input.queryVector,
      embModel: input.embModel,
    });
    const seeds = new Set(result.seeds.slice(0, 12).map((seed) => seed.id));
    const shifted = fresh || jaccard(seeds, state.seeds) < TOPIC_SHIFT_JACCARD;
    state.seeds = seeds;
    const recalled = shifted ? result.included : [];
    for (const candidate of recalled) state.sent.add(candidate.memory.id);
    const block = memoryContextBlock({
      primer: fresh ? state.primer.text : undefined,
      recall: recalled.map((candidate) => candidate.line).join("\n"),
    });
    return {
      block,
      primerRev: state.primer.rev,
      primerSent: fresh && state.primer.text !== "",
      recalledIds: recalled.map((candidate) => candidate.memory.id),
    };
  }

  /** Forget session state, e.g. after compaction, so the next turn rebuilds the primer. */
  reset(sessionKey: string) {
    this.#sessions.delete(sessionKey);
  }
}
