// The thinking toggle (this phone): off = low effort, on = medium, for every model and plan. Same wire field as the
// web app: request `metadata.thinking`. Kept on the device, like the web's per-browser choice.
import { devicePref } from "./devicePrefs";

export const THINKING_KEY = "vixi.thinking";
export type ThinkingLevel = "low" | "medium";
export const thinkingPref = devicePref<boolean>(THINKING_KEY, (raw) => raw === true);
export const thinkingLevel = (on: boolean = thinkingPref.get()): ThinkingLevel => (on ? "medium" : "low");
/** Request metadata with the thinking level added (the study chip's metadata is kept). */
export const withThinking = (metadata?: Record<string, unknown>, level: ThinkingLevel = thinkingLevel()): Record<string, unknown> => ({ ...metadata, thinking: level });
/** The level for a request about to go out: waits for the stored choice, so the first turn after launch uses it. */
export const thinkingOnce = async (): Promise<ThinkingLevel> => { await thinkingPref.ready(); return thinkingLevel(); };
