import type { ReactNode } from "react";
import type { AppKey } from "../icons";
import type { ChatScript } from "../kit";

export const HOLD = 3200;

export type Scene = {
  chat: ChatScript;
  /** Total film length including the calm hold at the end. */
  duration: number;
  /** Small label in the window title bar. */
  app: AppKey;
  appLabel: string;
  Surface: (props: { t: number }) => ReactNode;
  /** Named moments (ms) used by static stills such as PhoneScreens. */
  moments?: Record<string, number>;
};
