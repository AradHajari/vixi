// Loads/sets this chat's model choice (Best / Fast, or null = Default: the plan's own) from the instance via the edge;
// same contract as web (sidecar model_choice.py over upstream's session model lock). Fail-soft: null when unreachable or
// when the instance offers no named option (no pill then). A new chat keeps the pick here and applies it right after
// its session is created, before the first message runs.
import type { ModelChoiceState, SessionModelTier } from "@hermes/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { hermes } from "./hermes";

/** Pure: the state shown for a chat (or for a chat not created yet, with its local pick). */
export function shownModel(s: ModelChoiceState, pending: SessionModelTier | undefined, hasSession: boolean): ModelChoiceState | null {
  if (!s.tiers.some((x) => x.available)) return null;
  if (hasSession || pending === undefined) return s;
  return { ...s, choice: pending, effective: pending ?? s.default };
}

export function useModelChoice(sessionId: string | null) {
  const [server, setServer] = useState<ModelChoiceState | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<SessionModelTier | undefined>(undefined);
  const pendingRef = useRef<SessionModelTier | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    hermes.sessionModel(sessionId).then((s) => { if (alive) setServer(s); }).catch(() => { if (alive) setServer(null); });
    return () => { alive = false; };
  }, [sessionId]);

  const setChoice = useCallback(async (tier: SessionModelTier) => {
    if (!sessionId) { pendingRef.current = tier; setPending(tier); return; }
    const prev = server;
    setServer((s) => (s ? { ...s, choice: tier, effective: tier ?? s.default } : s));
    setBusy(true);
    try { setServer(await hermes.setSessionModel(sessionId, tier)); } catch { setServer(prev); } finally { setBusy(false); }
  }, [server, sessionId]);

  /** Applies a pick made on a new chat once its session exists (awaited before the first message runs). */
  const applyPending = useCallback(async (sid: string) => {
    const tier = pendingRef.current;
    pendingRef.current = undefined;
    setPending(undefined);
    if (tier === undefined || tier === null) return;
    try { setServer(await hermes.setSessionModel(sid, tier)); } catch { /* the chat runs on the default */ }
  }, []);

  return { state: server ? shownModel(server, pending, !!sessionId) : null, busy, setChoice, applyPending };
}
