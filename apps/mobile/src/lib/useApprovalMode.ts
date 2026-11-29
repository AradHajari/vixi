// Loads/sets the approval mode for one chat (Ask / Smart / Auto override, or null = follow the default) from the
// instance (via the edge). Fail-soft: null when unreachable. The default itself changes only in Settings › Approvals.
// A new chat has no session yet: the choice is kept here and applied right after the session is created.
import type { ApprovalState, SessionApprovalMode } from "@hermes/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { hermes } from "./hermes";
import { useStore } from "./store";

export function useApprovalMode(sessionId: string | null) {
  const [state, setState] = useState<ApprovalState | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<SessionApprovalMode | undefined>(undefined);

  const load = useCallback(() => {
    let alive = true;
    hermes.approvalState(sessionId).then((s) => {
      if (!alive) return;
      // Show a choice made before the chat existed until it is applied.
      setState(pending.current !== undefined && !sessionId ? { ...s, sessionMode: pending.current, effective: pending.current ?? s.mode } : s);
    }).catch(() => { if (alive) setState(null); });
    return () => { alive = false; };
  }, [sessionId]);
  useEffect(load, [load]);
  // Changed on another device (WS `session.approval_mode`): show the new mode here too.
  const changed = useStore((s) => (sessionId && s.approvalModeChanged?.sessionId === sessionId ? s.approvalModeChanged.n : 0));
  useEffect(() => { if (changed) return load(); }, [changed, load]);

  const setMode = useCallback(async (mode: SessionApprovalMode) => {
    if (!sessionId) {
      pending.current = mode;
      setState((s) => (s ? { ...s, sessionMode: mode, effective: mode ?? s.mode } : s));
      return;
    }
    setBusy(true);
    try { setState(await hermes.setSessionApprovalMode(sessionId, mode)); } catch { /* keep the current state */ } finally { setBusy(false); }
  }, [sessionId]);

  /** Applies a choice made on a new chat once its session exists (awaited before the first message runs). */
  const applyPending = useCallback(async (sid: string) => {
    const mode = pending.current;
    if (mode === undefined) return;
    pending.current = undefined;
    try { setState(await hermes.setSessionApprovalMode(sid, mode)); } catch { /* the chat runs with the default */ }
  }, []);

  return { state, busy, setMode, applyPending, reload: load };
}
