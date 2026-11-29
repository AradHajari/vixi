"use client";
import { useEffect, useState } from "react";
import type { ToolCall, ToolResult } from "@hermes/client";
import { useAppOptional } from "../app-root";

/**
 * A step opened from history whose result came as a preview (`result.partial`, instance sidecar tool_preview.py): the
 * call with its whole output, fetched once (the client caches it per stored row). Until it lands the preview shows,
 * `loading` true; a failed read keeps the preview (`failed`). Calls without `partial` come back as they are.
 */
export function useFullCall<C extends ToolCall | undefined>(call: C): { call: C; loading: boolean; failed: boolean } {
  const client = useAppOptional()?.client;
  const ref = call?.result?.partial;
  const key = ref ? `${ref.sessionId}:${ref.messageId}` : null;
  const [got, setGot] = useState<{ key: string; result: ToolResult | null } | null>(null);
  useEffect(() => {
    if (!ref || !key || !client) return;
    let live = true;
    client.toolOutput(ref).then((result) => live && setGot({ key, result }), () => live && setGot({ key, result: null }));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the ref's identity changes on every history read; its key does not
  }, [client, key]);
  if (!ref || !client) return { call, loading: false, failed: false };
  const done = got?.key === key ? got : null;
  if (!done) return { call, loading: true, failed: false };
  if (!done.result) return { call, loading: false, failed: true };
  // The stored status (and a Stop's mark) stays; the whole result replaces the preview.
  return { call: { ...call!, result: done.result } as C, loading: false, failed: false };
}
