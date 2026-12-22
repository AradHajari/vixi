import type { ReactNode } from "react";

import type { MascotPose } from "../../../ui/brand/poses";
import type { Translator } from "../../../ui/i18n/format";
import type { ChatScript } from "../kit";

/** One scripted film: the chat on the left and what the agent is working in on the right. */
export interface Scene {
  pose: MascotPose;
  title: string;
  chat: ChatScript;
  duration: number;
  surface: (t: number) => ReactNode;
}

/** `t` is a root translator. Timings follow the length of the translated request. */
export type SceneScript = (t: Translator) => Scene;
