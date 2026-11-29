// Config plugin (iOS): resolve the Stripe iOS SDK through CocoaPods instead of Swift Package Manager.
// stripe-react-native's SPM path needs dynamic frameworks, which this Expo / React Native build (prebuilt React Native
// core, static pods) does not produce. Stripe documents `$StripeDisableSPM = true` as the fallback. Remove this
// plugin once Stripe's SPM path works with static linkage.
const { withPodfile } = require("expo/config-plugins");

const MARK = "# @hermes stripe-cocoapods";

module.exports = function withStripeCocoapods(config) {
  return withPodfile(config, (c) => {
    if (!c.modResults.contents.includes(MARK)) {
      c.modResults.contents = `${MARK}\n$StripeDisableSPM = true\n${c.modResults.contents}`;
    }
    return c;
  });
};
