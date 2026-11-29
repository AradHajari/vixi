import { clearSpotlight, parsePrefs } from "@hermes/spotlight";
import { devicePref } from "./devicePrefs";

/** Opt-in, off by default. `includePreviews` is a second opt-in on top of it. */
export const spotlightPrefs = devicePref("hermes.spotlight.v1", parsePrefs);

/** Sign-out: delete everything we put in Spotlight and forget the opt-in (the next account decides for itself). */
export async function wipeSpotlight() {
  await clearSpotlight();
  await spotlightPrefs.reset();
}
