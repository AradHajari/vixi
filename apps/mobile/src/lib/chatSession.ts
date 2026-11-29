// The chat a card is rendered in (provided by components/Chat.tsx's Thread). null = a chat not created yet. Absent
// outside a chat (a set page): cards then hide actions that pre-fill this chat's composer (the set card's "Turn into").
import { createContext } from "react";

export const ChatSessionContext = createContext<{
  sessionId: string | null;
  /** Makes this chat's next turns about a study set (`metadata.edu.setId`); absent when the screen has no study mode. */
  aboutSet?: (setId: string) => void;
} | undefined>(undefined);
