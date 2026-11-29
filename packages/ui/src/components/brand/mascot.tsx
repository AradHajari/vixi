import type { MascotPose } from "../../lib/brand";
import type { Translator } from "../../lib/i18n/format";

export type { MascotPose } from "../../lib/brand";
export { MASCOT_POSES } from "../../lib/brand";

/** English alt text per pose (the site uses the localized brandMark.mascot.<pose>, see mascotAlt). */
export const MASCOT_ALT: Record<MascotPose, string> = {
  wave: "Vixi waving hello",
  hello2: "Vixi saying hi",
  code: "Vixi coding on a laptop",
  calendar: "Vixi holding a calendar",
  mail: "Vixi sorting a stack of mail",
  chat: "Vixi chatting in message bubbles",
  travel: "Vixi with a suitcase and a boarding pass",
  pay: "Vixi holding a payment card",
  devices: "Vixi connected to a phone, a laptop and a watch",
  memory: "Vixi thinking about your favourite things",
  sleep: "Vixi asleep under the moon",
  celebrate: "Vixi celebrating",
  branch: "Vixi holding a code branch",
  shop: "Vixi with a shopping bag",
  voice: "Vixi talking on a phone",
  idea: "Vixi with a bright idea",
  shield: "Vixi with a security shield",
  read: "Vixi reading a book",
  build: "Vixi in a hard hat with blueprints",
  music: "Vixi listening to music on headphones",
  morning: "Vixi with a morning coffee in the sun",
  heart: "Vixi hugging a big heart",
  peek: "Vixi peeking over the edge",
  point: "Vixi pointing",
  approve: "Vixi with a green check mark",
};

/** The pose's alt text in `t`'s locale (`t`: a root translator). */
export function mascotAlt(t: Translator, pose: MascotPose): string {
  return t(`brandMark.mascot.${pose}`);
}

export { Mascot } from "./mascot-image";
/** Vixi with states (idle, wave, thinking, working, done, error, sleep): the mascot to use across the app. */
export { Vixi, type VixiState } from "./vixi";
