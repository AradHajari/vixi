import { chrome } from "./chrome";
import { computer } from "./computer";
import { devices } from "./devices";
import { handoff } from "./handoff";
import { memory } from "./memory";
import { pullRequests } from "./pull-requests";
import type { SceneScript } from "./types";

export const SCENES = { memory, pullRequests, chrome, computer, handoff, devices } satisfies Record<
  string,
  SceneScript
>;

export type SceneId = keyof typeof SCENES;
