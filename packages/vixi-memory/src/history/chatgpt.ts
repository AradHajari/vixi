// oxlint-disable effecttsgo/node-builtin-import -- standalone module with no Effect runtime, like the package's CLI and core
import * as NodeFSP from "node:fs/promises";

import type { OnMessage } from "./types.ts";

type Json = Record<string, unknown>;
const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};

/** `conversations.json` from a ChatGPT data export. */
export const readChatGptExport = async (path: string, onMessage: OnMessage): Promise<void> => {
  const conversations: unknown = JSON.parse(await NodeFSP.readFile(path, "utf8"));
  if (!Array.isArray(conversations)) {
    throw new Error(`${path} is not a ChatGPT conversations.json export.`);
  }
  for (const [index, entry] of conversations.entries()) {
    const conversation = record(entry);
    const id = String(conversation.conversation_id ?? conversation.id ?? index);
    for (const node of Object.values(record(conversation.mapping))) {
      const message = record(record(node).message);
      const content = record(message.content);
      if (record(message.author).role !== "user" || !Array.isArray(content.parts)) continue;
      const parts = content.parts.filter((part) => typeof part === "string");
      const seconds = Number(message.create_time ?? conversation.create_time);
      onMessage({
        source: "chatgpt",
        sessionId: id,
        text: parts.join("\n"),
        at: Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0,
      });
    }
  }
};
