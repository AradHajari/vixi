// oxlint-disable effecttsgo/node-builtin-import -- standalone module with no Effect runtime, like the package's CLI and core
// Claude Code and Codex write one JSONL transcript per session. Both are only ever opened for reading.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { readLines } from "./lines.ts";
import type { HistorySource, OnMessage } from "./types.ts";

export type TranscriptSource = Extract<HistorySource, "claude-code" | "codex">;

export interface Transcript {
  readonly source: TranscriptSource;
  readonly path: string;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : undefined);

const parse = (line: Buffer): Json | null => {
  try {
    const value: unknown = JSON.parse(line.toString("utf8"));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
};

const entries = async (dir: string) => {
  try {
    return await NodeFSP.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

const walk = async (dir: string, depth: number): Promise<ReadonlyArray<string>> => {
  const found: Array<string> = [];
  for (const entry of await entries(dir)) {
    const path = NodePath.join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith(".jsonl")) found.push(path);
    else if (entry.isDirectory() && depth > 0) found.push(...(await walk(path, depth - 1)));
  }
  return found;
};

export const listTranscripts = async (
  home: string,
  sources: ReadonlyArray<HistorySource>,
): Promise<ReadonlyArray<Transcript>> => {
  const found: Array<Transcript> = [];
  if (sources.includes("claude-code")) {
    // One level only: subagent transcripts sit deeper, under their session's directory.
    const projects = NodePath.join(home, ".claude", "projects");
    for (const project of await entries(projects)) {
      if (!project.isDirectory()) continue;
      for (const path of await walk(NodePath.join(projects, project.name), 0)) {
        found.push({ source: "claude-code", path });
      }
    }
  }
  if (sources.includes("codex")) {
    for (const path of await walk(NodePath.join(home, ".codex", "sessions"), 8)) {
      found.push({ source: "codex", path });
    }
  }
  return found;
};

/** Runs that another program drives (T3 Code, SDK scripts): their prompts are not all the user's. */
const isDriven = (entrypoint: string | undefined) =>
  entrypoint !== undefined && /^(?:t3|sdk)/i.test(entrypoint);

const readClaude = (
  path: string,
  range: { readonly start: number; readonly end: number },
  onMessage: OnMessage,
) =>
  readLines(path, range, (line) => {
    if (!line.includes('"user"')) return;
    const entry = parse(line);
    if (
      entry?.type !== "user" ||
      entry.isSidechain === true ||
      entry.isMeta === true ||
      entry.isCompactSummary === true ||
      (isRecord(entry.origin) && entry.origin.kind !== "human") ||
      isDriven(text(entry.entrypoint)) ||
      !isRecord(entry.message)
    ) {
      return;
    }
    const content = text(entry.message.content);
    if (content === undefined) return;
    onMessage({
      source: "claude-code",
      sessionId: text(entry.sessionId) ?? path,
      text: content,
      at: Date.parse(text(entry.timestamp) ?? "") || 0,
      cwd: text(entry.cwd),
    });
  });

const HEAD_BYTES = 1 << 20;

const readCodex = async (
  path: string,
  range: { readonly start: number; readonly end: number },
  onMessage: OnMessage,
) => {
  let cwd: string | undefined;
  let sessionId = path;
  let typed = true;
  const meta = (line: Buffer) => {
    if (!line.includes('"session_meta"')) return;
    const entry = parse(line);
    if (entry?.type !== "session_meta" || !isRecord(entry.payload)) return;
    const { payload } = entry;
    cwd = text(payload.cwd) ?? cwd;
    sessionId = text(payload.id) ?? sessionId;
    // Subagents record an object here, and `codex exec` runs come from scripts.
    typed =
      payload.thread_source !== "subagent" &&
      (payload.source === undefined ||
        (typeof payload.source === "string" && payload.source !== "exec"));
  };
  // The session's cwd is only on its first line, which a resumed read is past.
  if (range.start > 0) {
    await readLines(path, { start: 0, end: Math.min(HEAD_BYTES, range.start) }, meta);
  }
  return readLines(path, range, (line) => {
    meta(line);
    if (!typed || !line.includes('"user"')) return;
    const entry = parse(line);
    if (entry?.type !== "response_item" || !isRecord(entry.payload)) return;
    const { payload } = entry;
    if (payload.type !== "message" || payload.role !== "user") return;
    const content = Array.isArray(payload.content) ? payload.content : [];
    onMessage({
      source: "codex",
      sessionId,
      text: content
        .flatMap((part) => (isRecord(part) && typeof part.text === "string" ? [part.text] : []))
        .join("\n"),
      at: Date.parse(text(entry.timestamp) ?? "") || 0,
      cwd,
    });
  });
};

/** Reads user messages between two byte offsets; returns where the next read should start. */
export const readTranscript = (
  transcript: Transcript,
  range: { readonly start: number; readonly end: number },
  onMessage: OnMessage,
): Promise<number> =>
  transcript.source === "claude-code"
    ? readClaude(transcript.path, range, onMessage)
    : readCodex(transcript.path, range, onMessage);
