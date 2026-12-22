// oxlint-disable effecttsgo/global-date, effecttsgo/node-builtin-import -- standalone module with no Effect runtime, like the package's CLI and core
/**
 * Finds durable statements in the user's past agent chats. Every source is read-only, and the
 * result is a preview or rows in the local inbox: nothing becomes memory without the user.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";

import type { BootstrapResult } from "../core/inbox.ts";
import type { StorageAdapter } from "../core/storage.ts";
import type { MemoryStore } from "../core/store.ts";
import { readChatGptExport } from "./chatgpt.ts";
import { stageCandidates } from "./inbox.ts";
import { createDigest } from "./pipeline.ts";
import { readT3Database, t3Databases } from "./t3code.ts";
import { listTranscripts, readTranscript } from "./transcripts.ts";
import { HISTORY_SOURCES, type HistorySource } from "./types.ts";

export { HISTORY_SOURCES, type HistorySource } from "./types.ts";

const ALIASES: Record<string, HistorySource> = { claude: "claude-code" };

const isSource = (value: string): value is HistorySource =>
  (HISTORY_SOURCES as ReadonlyArray<string>).includes(value);

/** Every source for nothing or `all`; null when a name is unknown. */
export const resolveSources = (
  names: ReadonlyArray<string> | undefined,
): ReadonlyArray<HistorySource> | null => {
  if (names === undefined || names.includes("all")) return HISTORY_SOURCES;
  const resolved = names.map((name) => ALIASES[name] ?? name);
  return resolved.every(isSource) ? [...new Set(resolved)] : null;
};

export interface HistoryScanOptions {
  readonly home?: string | undefined;
  readonly sources?: ReadonlyArray<HistorySource> | undefined;
  /** ChatGPT's `conversations.json`; that source is skipped without it. */
  readonly chatgptPath?: string | undefined;
  readonly onError?: ((message: string) => void) | undefined;
}

const scan = async (options: HistoryScanOptions) => {
  const home = options.home ?? NodeOS.homedir();
  const sources = (options.sources ?? HISTORY_SOURCES).filter(
    (source) => source !== "chatgpt" || options.chatgptPath !== undefined,
  );
  const digest = createDigest();
  // One unreadable file must not hide the rest.
  const attempt = async (path: string, read: () => Promise<unknown> | void) => {
    try {
      await read();
    } catch (error) {
      options.onError?.(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  for (const transcript of await listTranscripts(home, sources)) {
    await attempt(transcript.path, async () => {
      const { size } = await NodeFSP.stat(transcript.path);
      await readTranscript(transcript, { start: 0, end: size }, digest.add);
    });
  }
  if (sources.includes("t3code")) {
    for (const path of t3Databases(home)) {
      await attempt(path, () => readT3Database(path, 0, digest.add));
    }
  }
  // The user named this file, so a problem with it is an error, not a skip.
  if (options.chatgptPath !== undefined && sources.includes("chatgpt")) {
    await readChatGptExport(options.chatgptPath, digest.add);
  }
  return { digest, sources };
};

const summarize = (
  { digest, sources }: Awaited<ReturnType<typeof scan>>,
  db: StorageAdapter | null,
  now: number,
): Omit<BootstrapResult, "applied" | "added"> => {
  const candidates = digest.candidates({ db, now });
  return {
    candidates,
    sources: sources.map((source) => ({
      source,
      sessions: digest.sessions(source),
      candidates: candidates.filter((candidate) => candidate.source === source).length,
    })),
  };
};

/** A preview that needs no writable store; `db` (optional, may be read-only) hides what is known. */
export const previewHistory = async (
  options: HistoryScanOptions & { readonly db: StorageAdapter | null; readonly now?: number },
): Promise<BootstrapResult> => ({
  ...summarize(await scan(options), options.db, options.now ?? Date.now()),
  applied: false,
  added: 0,
});

export const bootstrapHistory = async (
  options: HistoryScanOptions & { readonly store: MemoryStore; readonly apply: boolean },
): Promise<BootstrapResult> => {
  const { store, apply } = options;
  const result = summarize(await scan(options), store.db, store.now());
  return {
    ...result,
    applied: apply,
    added: apply ? stageCandidates(store, result.candidates) : 0,
  };
};
