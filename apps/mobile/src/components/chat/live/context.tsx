// The session's live cards, provided once by the chat screen (folded across the whole thread) and read by every turn,
// so a ui_update in a later turn re-renders the card where its ui_show was. `send` is the chat's own send path: a
// click goes back to the agent as the user's next message on the same chat.
import { createContext, useContext, useMemo, useRef, type ReactNode } from "react";
import { EMPTY_THREAD, liveThread, type LiveThread } from "./logic";

export interface LiveCtx {
  thread: LiveThread;
  streaming: boolean;
  /** Sends a user message on this chat; absent = cards are read-only (e.g. a preview). */
  send?: (text: string) => void;
}
const Ctx = createContext<LiveCtx>({ thread: EMPTY_THREAD, streaming: false });
export const useLive = () => useContext(Ctx);

type TurnLike = Parameters<typeof liveThread>[0][number];

export function LiveCardsProvider({ turns, streaming, send, children }: { turns: readonly TurnLike[]; streaming: boolean; send?: (text: string) => void; children: ReactNode }) {
  const thread = useMemo(() => liveThread(turns), [turns]);
  // Stable identity: the screen's send closure changes every render.
  const sendRef = useRef(send);
  sendRef.current = send;
  const stableSend = useMemo(() => (send ? (text: string) => sendRef.current?.(text) : undefined), [!!send]); // eslint-disable-line react-hooks/exhaustive-deps
  const value = useMemo<LiveCtx>(() => ({ thread, streaming, send: stableSend }), [thread, streaming, stableSend]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
