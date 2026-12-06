"use client";
// Pending-delete + Undo (⌘Z) + pagehide flush hook extracted from chat.tsx (FE-006).
import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { HermesClient, Session } from "@hermes/client";
import { errorMessage } from "../../../lib/hermes";
import { createPendingDeletes, type PendingDeletes } from "../../../lib/pending-delete";
import { editingText, UNDO_MS } from "./chat-helpers";

export interface UsePendingChatDeletesArgs {
  client: HermesClient;
  activeRef: MutableRefObject<string | null>;
  listEpoch: MutableRefObject<number>;
  ownDeletes: MutableRefObject<Set<string>>;
  loadSessions: () => Promise<void>;
  setSessions: Dispatch<SetStateAction<Session[] | null>>;
  scheduleChatTimer: (fn: () => void, ms: number) => void;
  replaceRoute: (href: string) => void;
  toast: (msg: string, kind?: "info" | "success" | "error", opts?: { ms?: number; action?: { label: string; onClick: () => void } }) => number;
  dismissToast: (id: number) => void;
  labels: { deleted: string; undo: string; restored: string };
}

export function usePendingChatDeletes({
  client,
  activeRef,
  listEpoch,
  ownDeletes,
  loadSessions,
  setSessions,
  scheduleChatTimer,
  replaceRoute,
  toast,
  dismissToast,
  labels,
}: UsePendingChatDeletesArgs) {
  const [pendingDel, setPendingDel] = useState<ReadonlySet<string>>(() => new Set());
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());

  const loadSessionsRef = useRef(loadSessions);
  loadSessionsRef.current = loadSessions;
  const undoStack = useRef<{ id: string; wasActive: boolean; toastId: number }[]>([]);
  const pendingRef = useRef<PendingDeletes | null>(null);
  if (!pendingRef.current) {
    pendingRef.current = createPendingDeletes({
      delayMs: UNDO_MS,
      commit: async (id, keepalive) => {
        undoStack.current = undoStack.current.filter((u) => u.id !== id);
        ownDeletes.current.add(id);
        try {
          await client.deleteSession(id, { keepalive });
        } catch (e) {
          ownDeletes.current.delete(id);
          throw e;
        }
        listEpoch.current++;
        setSessions((list) => list?.filter((x) => x.id !== id) ?? null);
      },
      onError: (_id, e) => {
        toast(errorMessage(e), "error");
        void loadSessionsRef.current();
      },
      onChange: setPendingDel,
    });
  }
  const pending = pendingRef.current;

  function undo(id: string) {
    const entry = undoStack.current.find((u) => u.id === id);
    undoStack.current = undoStack.current.filter((u) => u.id !== id);
    if (!pending.cancel(id)) return;
    if (entry) dismissToast(entry.toastId);
    setLeaving((l) => {
      const n = new Set(l);
      n.delete(id);
      return n;
    });
    if (entry?.wasActive && !activeRef.current) replaceRoute(`/app?s=${encodeURIComponent(id)}`);
    toast(labels.restored, "success");
  }

  function remove(s: Session) {
    const wasActive = activeRef.current === s.id;
    setLeaving((l) => new Set(l).add(s.id));
    if (wasActive) replaceRoute("/app");
    scheduleChatTimer(() => {
      setLeaving((l) => {
        const n = new Set(l);
        n.delete(s.id);
        return n;
      });
    }, 240);
    pending.schedule(s.id);
    const toastId = toast(labels.deleted, "info", { ms: UNDO_MS, action: { label: labels.undo, onClick: () => undo(s.id) } });
    undoStack.current = [...undoStack.current.filter((u) => u.id !== s.id), { id: s.id, wasActive, toastId }];
  }

  const undoRef = useRef(undo);
  undoRef.current = undo;

  useEffect(() => {
    const flush = () => pending.flush(true);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      for (const u of undoStack.current) dismissToast(u.toastId);
      undoStack.current = [];
      pending.flush(true);
    };
  }, [pending, dismissToast]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
      const last = undoStack.current.at(-1);
      if (!last || editingText(e.target) || editingText(document.activeElement)) return;
      e.preventDefault();
      undoRef.current(last.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return { pendingDel, leaving, remove, undo };
}
