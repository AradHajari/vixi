// Removes everything this phone holds for the account that is leaving. Used by sign-out, account deletion and a 401.
import * as Notifications from "expo-notifications";
import { hermes } from "./hermes";
import { wipeFileCache } from "./fileCache";
import { wipeNudges } from "./nudges";
import { paymentKey } from "./paymentKey";
import { DEVICE_PREF_KEYS } from "./devicePrefKeys";
import { resetPlaces } from "./places/service";
import { pushPref } from "./push";
import { wipeSpotlight } from "./spotlight";
import { cacheStore } from "./storage";
import { clearTrustData } from "./trust/outboxStore";
import { stopWork } from "./workStore";
import { resetTime } from "./time/store";
import { runWipe } from "./wipeCore";

export const wipeSteps = {
  spotlight: wipeSpotlight,
  places: resetPlaces,
  nudges: wipeNudges,
  files: wipeFileCache,
  /** Offline queue, unsent drafts and the approval log. */
  trust: clearTrustData,
  paymentKey: () => paymentKey.clear(),
  work: stopWork,
  time: resetTime,
  /** Chat notifications choice, scheduled leave alerts, delivered notifications and the badge. */
  notifications: async () => {
    // Chat notifications are per sign-in (the token sits on the device record that is going away).
    await pushPref.reset();
    await Notifications.cancelAllScheduledNotificationsAsync();
    await Notifications.dismissAllNotificationsAsync();
    await Notifications.setBadgeCountAsync(0);
  },
  /** Session tokens in the Keychain/Keystore, even when the server could not be told. */
  session: () => hermes.clear(),
  /** Every AsyncStorage key except the device preferences (haptics, first-run seen, shake opt-in). */
  storage: () => cacheStore.clearExcept(DEVICE_PREF_KEYS),
};

export const wipeAllLocalData = () => runWipe(wipeSteps);
