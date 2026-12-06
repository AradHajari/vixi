// Pure helpers for the Notion live-updates status (notion-webhook.tsx). No React.
import type { NotionWebhookState } from "@hermes/protocol";

/** on: events flow; pending: Notion sent a token the admin must confirm; off: not set up yet. */
export const notionHookView = (s: NotionWebhookState): "on" | "pending" | "off" => (s.verified ? "on" : s.pending.length ? "pending" : "off");

/** Newest first: the token from the subscription the admin just made in Notion is usually the latest one. */
export const newestFirst = (s: NotionWebhookState) => [...s.pending].sort((a, b) => b.at.localeCompare(a.at));
