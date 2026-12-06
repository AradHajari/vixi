import type { ReactNode } from "react";
import type { AppKey } from "../icons";
import type { Scene } from "../scenes/types";

/**
 * A condensed version of a scenario for the hero feature reel: the request, two literal steps, one result card.
 * `result` gets the time since the card landed, for one small settle (a "Sent" chip, a check).
 */
export type Reel = {
  label: string;
  app: AppKey;
  request: string;
  steps: [string, string] | [string, string, string];
  result: (dt: number) => ReactNode;
  /** Extra reading time (ms) for a denser result card. */
  read?: number;
};

export type ScenarioScene = Scene & { reel?: Reel };
