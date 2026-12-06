import type { DemoId } from "../types";
import { calendar } from "./calendar";
import { codeA as code } from "../scenarios/code";
import { devices } from "./devices";
import { email } from "./email";
import { github } from "./github";
import { ideas } from "./ideas";
import { memory } from "./memory";
import { payments } from "./payments";
import { shopping } from "./shopping";
import { slack } from "./slack";
import { travel } from "./travel";
import type { MaybeLocalized } from "../i18n";
import type { Scene } from "./types";

/** The a-scenario films. Entries are localized factories: resolve with resolveScene(SCENES[id], t). */
export const SCENES: Record<DemoId, MaybeLocalized<Scene>> = { code, email, calendar, slack, travel, payments, memory, devices, github, ideas, shopping };
export type { Scene };
