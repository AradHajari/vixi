"use client";
// Contextual follow-up prompt suggestion: after Vixi finishes a turn, asks /v1/assist/text (kind: "followup") for one
// short likely next prompt. Shown as the composer placeholder until the user presses Tab (which fills it into the input
// so they can edit or press Enter to send whenever they want).
import { useEffect, useMemo, useRef, useState } from "react";
import type { HermesClient } from "@hermes/client";
import type { UiMessage } from "../../../lib/chat";

const MAX_CACHE = 40;

/** Compact recent context (up to the last 2 user+assistant exchanges, ~2400 chars) for follow-up generation. */
export function buildFollowUpContext(messages: readonly UiMessage[]): { key: string; text: string } | null {
  if (!messages.length) return null;
  const last = messages[messages.length - 1]!;
  if (last.role !== "assistant" || last.status !== "done" || !last.content.trim()) return null;
  const tail: UiMessage[] = [];
  for (let i = messages.length - 1; i >= 0 && tail.length < 4; i--) {
    const m = messages[i]!;
    if (m.teamNote || !m.content.trim()) continue;
    tail.unshift(m);
  }
  if (!tail.length) return null;
  const lines = tail.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.trim().slice(0, m.role === "user" ? 500 : 1200)}`);
  const text = lines.join("\n\n");
  const key = `${last.id}:${last.content.length}`;
  return { key, text };
}

/** Clean a raw model follow-up suggestion: single line, stripped quotes/bullets, capped length. */
export function cleanFollowUp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const line = raw
    .trim()
    .split(/\r?\n/)[0]
    ?.trim()
    .replace(/^[-*•]\s+/, "")
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "")
    .trim();
  if (!line || line.length < 3) return null;
  return line.slice(0, 120);
}

export function useFollowUpSuggestion(
  client: HermesClient,
  sessionId: string | null,
  messages: readonly UiMessage[],
  streaming: boolean,
): string | null {
  const ctx = useMemo(() => (streaming || !sessionId ? null : buildFollowUpContext(messages)), [messages, sessionId, streaming]);
  const fullKey = ctx && sessionId ? `${sessionId}:${ctx.key}` : null;
  const cache = useRef<Map<string, string | null>>(new Map());
  const [suggestion, setSuggestion] = useState<string | null>(null);

  useEffect(() => {
    if (!fullKey || !ctx) {
      setSuggestion(null);
      return;
    }
    if (cache.current.has(fullKey)) {
      setSuggestion(cache.current.get(fullKey) ?? null);
      return;
    }
    setSuggestion(null);
    const ac = new AbortController();
    const timer = setTimeout(() => {
      void client.assistText("followup", ctx.text, ac.signal).then(
        (res) => {
          if (ac.signal.aborted) return;
          const cleaned = cleanFollowUp(res?.text);
          if (cache.current.size >= MAX_CACHE) {
            const oldest = cache.current.keys().next().value;
            if (oldest !== undefined) cache.current.delete(oldest);
          }
          cache.current.set(fullKey, cleaned);
          setSuggestion(cleaned);
        },
        () => {
          // Best-effort UX enhancement: never surface errors or retry storms.
          if (!ac.signal.aborted) setSuggestion(null);
        },
      );
    }, 350);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [client, fullKey, ctx]);

  return suggestion;
}
