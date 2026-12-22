/** Scanner ids, as stored in `inbox.source`. */
export const HISTORY_SOURCES = ["claude-code", "codex", "t3code", "chatgpt"] as const;
export type HistorySource = (typeof HISTORY_SOURCES)[number];

/** One thing the user typed to an agent. */
export interface HistoryMessage {
  readonly source: HistorySource;
  readonly sessionId: string;
  readonly text: string;
  readonly at: number;
  readonly cwd?: string | undefined;
}

export type OnMessage = (message: HistoryMessage) => void;
