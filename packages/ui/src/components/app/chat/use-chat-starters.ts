"use client";
// Connect-first starter hook extracted from chat.tsx (FE-006).
import { useEffect, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { afterConnect, type Connection, type Interest, type Starter } from "@hermes/protocol";
import { useConnections } from "../../../lib/connections";
import { useStarters } from "../../../lib/starters";
import { useConnectFlow } from "../connect-flow";
import type { StarterConnectState } from "./empty";
import { readPendingStarter, writePendingStarter, type PendingStarter } from "./chat-helpers";

export type StarterComposerKind = "attach" | "grade-files" | "grade-lms";

export interface UseChatStartersArgs {
  empty: boolean;
  active: string | null;
  showWelcome: boolean;
  welcomeUndecided: boolean;
  interests: Interest[];
  startersReloadRef: MutableRefObject<() => void>;
  sendRef: MutableRefObject<(text: string) => Promise<void>>;
  setPrefill: Dispatch<SetStateAction<{ text: string; n: number } | null>>;
  setComposerAction: Dispatch<SetStateAction<{ kind: StarterComposerKind; n: number } | null>>;
}

export function useChatStarters({
  empty,
  active,
  showWelcome,
  welcomeUndecided,
  interests,
  startersReloadRef,
  sendRef,
  setPrefill,
  setComposerAction,
}: UseChatStartersArgs) {
  const starters = useStarters({ enabled: empty && !active && !showWelcome && !welcomeUndecided, interests });
  startersReloadRef.current = starters.reload;
  const connectFlow = useConnectFlow({ inlineOAuth: true });
  const { list: connList } = useConnections();
  const [pendingStarter, setPendingStarterState] = useState<PendingStarter | null>(readPendingStarter);
  const setPendingStarter = (p: PendingStarter | null) => {
    writePendingStarter(p);
    setPendingStarterState(p);
  };
  const stillEmpty = empty && !active;

  useEffect(() => {
    if (!pendingStarter) return;
    const d = afterConnect({
      conn: connList?.find((c) => c.id === pendingStarter.connId),
      startedAt: pendingStarter.startedAt,
      now: Date.now(),
      stillEmpty,
      sent: !!pendingStarter.sent,
    });
    if (d === "send") {
      setPendingStarter({ ...pendingStarter, sent: true });
      void sendRef.current(pendingStarter.text);
    } else if (d === "drop") {
      setPendingStarter(null);
    }
  }, [pendingStarter, connList, stillEmpty]); // eslint-disable-line react-hooks/exhaustive-deps

  const connectState: StarterConnectState | null = (() => {
    if (!pendingStarter) return null;
    const live = connList?.find((c) => c.id === pendingStarter.connId);
    if (live?.state === "connected" && !live.needsReconnect) return { key: pendingStarter.key, phase: "connected" };
    const o = connectFlow.oauth?.id === pendingStarter.connId ? connectFlow.oauth : null;
    if (o?.blocked) return { key: pendingStarter.key, phase: "blocked" };
    if (o?.abandoned) return null;
    return connectFlow.busy === pendingStarter.connId || o ? { key: pendingStarter.key, phase: "connecting" } : null;
  })();

  function onStarter(s: Starter, text: string) {
    if (s.connect) {
      const id = s.connect.id;
      if (connectState?.key === s.key && connectState.phase === "blocked" && connectFlow.oauth?.id === id) {
        connectFlow.oauth.retry();
        return;
      }
      if (connectState?.key === s.key && connectState.phase !== "blocked") return;
      const c: Connection = connList?.find((x) => x.id === id)
        ?? { id, name: s.connect.name, kind: "oauth", icon: id, state: "not_connected", unlocks: [], configured: true };
      void connectFlow.connect(c);
      setPendingStarter({ key: s.key, connId: id, text, startedAt: Date.now() });
      return;
    }
    if (s.action === "prefill") {
      setPrefill((p) => ({ text, n: (p?.n ?? 0) + 1 }));
    } else if (s.action === "attach") {
      setPrefill((p) => ({ text, n: (p?.n ?? 0) + 1 }));
      setComposerAction((c) => ({ kind: "attach", n: (c?.n ?? 0) + 1 }));
    } else if (s.action === "grade-files" || s.action === "grade-lms") {
      const kind = s.action;
      setComposerAction((c) => ({ kind, n: (c?.n ?? 0) + 1 }));
    } else {
      void sendRef.current(text);
    }
  }

  return { starters, connectFlow, connectState, onStarter };
}
