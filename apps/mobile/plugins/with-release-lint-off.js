// Config plugin: skip Android lint-vital on release builds.
// @stripe/stripe-react-native has a compileOnly dependency on Stripe's push-provisioning library, which needs Google's
// non-public play-services-tapandpay; release lint-vital tries to resolve it for the library's lint model and fails.
// Lint still runs on demand (`./gradlew lint`); this only stops it from blocking `assembleRelease`.
const { withAppBuildGradle } = require("expo/config-plugins");

const MARK = "// @hermes release-lint-off";

module.exports = function withReleaseLintOff(config) {
  return withAppBuildGradle(config, (c) => {
    if (!c.modResults.contents.includes(MARK)) {
      c.modResults.contents = c.modResults.contents.replace(
        /\nandroid\s*\{/,
        `\nandroid {\n    ${MARK}\n    lint {\n        checkReleaseBuilds false\n        abortOnError false\n    }`,
      );
    }
    return c;
  });
};
