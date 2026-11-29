// The landing demos' entrances (apps/website/components/demos/demos.css): `dm-rise` (fade + 5px up, 280 ms), `dm-pop`
// (fade + 4px up, 260 ms) and `dm-card` (320 ms), all on the house curve. Everything goes through motion(), so reduced
// motion skips it. On web only the predefined fade is used: Reanimated web pins any custom keyframe / initial-values
// entering to `position: absolute` once it ends, which collapses the thread.
import { Platform } from "react-native";
import { FadeIn, Keyframe } from "react-native-reanimated";
import { motion } from "@/lib/motion";
import { ease } from "../ui";

/** What `entering` accepts (Keyframe is one at runtime; its type isn't in the union in this Reanimated version). */
type Entering = ReturnType<typeof FadeIn.duration>;

const cache = new Map<string, Entering>();
/** Fade in while rising `dy` px. */
export const rise = (ms = 280, dy = 5) => {
  if (Platform.OS === "web") return motion(FadeIn.duration(ms));
  const k = `${ms}:${dy}`;
  let kf = cache.get(k);
  if (!kf) {
    kf = new Keyframe({
      0: { opacity: 0, transform: [{ translateY: dy }] },
      100: { opacity: 1, transform: [{ translateY: 0 }], easing: ease },
    }).duration(ms) as unknown as Entering;
    cache.set(k, kf);
  }
  return motion(kf);
};
/** A step pill or chip landing. */
export const pop = () => rise(260, 4);
/** An approval / payment / result card arriving. */
export const cardIn = () => rise(320, 4);
export const fade = (ms = 220) => motion(FadeIn.duration(ms));
