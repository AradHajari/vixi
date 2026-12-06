import type { Scene } from "./types";

/** When each piece of a scene appears (ms from the start). One rhythm for every scene, so they read alike. */
export function timeline(scene: Scene) {
  const n = scene.chat.steps.length;
  const bubble = 500;
  const stepAt = (i: number) => 1100 + i * 750;
  const stepDone = (i: number) => stepAt(i) + 600;
  const work = stepAt(n);
  const card = work + 200;
  const approve = card + (scene.chat.card ? 1700 : 300);
  const answer = approve + 600;
  const end = answer + 400;
  /** The k-th item in the work pane arrives while Vixi works. */
  const item = (k: number) => Math.min(1100 + k * 420, work);
  return { bubble, stepAt, stepDone, work, card, approve, answer, end, item };
}

export type Timeline = ReturnType<typeof timeline>;
