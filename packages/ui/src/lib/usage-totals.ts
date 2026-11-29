// One definition of "tokens" across Billing > Activity and Settings > Usage (QA #21): input counts every input token,
// cached reads and cache writes included, so input + output on Billing equals the Usage total for the same period.
type Totals = { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number };

/** Every input token (fresh, read from cache, written to cache). */
export const allInputTokens = (t: Totals): number => t.inputTokens + (t.cacheReadTokens ?? 0) + (t.cacheWriteTokens ?? 0);
/** The Usage page's token total: all input plus output. */
export const allTokens = (t: Totals): number => allInputTokens(t) + t.outputTokens;
