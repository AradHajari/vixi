// Config plugin: sign Android release builds with the Play upload key when one is provided.
// The generated build.gradle signs `release` with the Android Debug key, which Play rejects. This adds a `release`
// signingConfig that reads the upload keystore from the environment at Gradle time (no secrets in the generated file)
// and uses it for release builds when HERMES_ANDROID_UPLOAD_STORE_FILE is set; otherwise release stays debug-signed
// (local/sideload builds). scripts/android-build.sh fills the passwords from the macOS Keychain.
//   HERMES_ANDROID_UPLOAD_STORE_FILE      absolute path to the upload .jks/.keystore
//   HERMES_ANDROID_UPLOAD_STORE_PASSWORD  keystore password
//   HERMES_ANDROID_UPLOAD_KEY_ALIAS       key alias (default "upload")
//   HERMES_ANDROID_UPLOAD_KEY_PASSWORD    key password (default: the store password)
const { withAppBuildGradle } = require("expo/config-plugins");

const MARK = "// @hermes release-signing";

const RELEASE_CONFIG = `
        release {
            ${MARK}
            def uploadStore = System.getenv("HERMES_ANDROID_UPLOAD_STORE_FILE")
            if (uploadStore) {
                storeFile file(uploadStore)
                storePassword System.getenv("HERMES_ANDROID_UPLOAD_STORE_PASSWORD")
                keyAlias System.getenv("HERMES_ANDROID_UPLOAD_KEY_ALIAS") ?: "upload"
                keyPassword System.getenv("HERMES_ANDROID_UPLOAD_KEY_PASSWORD") ?: System.getenv("HERMES_ANDROID_UPLOAD_STORE_PASSWORD")
            }
        }`;

const RELEASE_SIGNING = `signingConfig = System.getenv("HERMES_ANDROID_UPLOAD_STORE_FILE") ? signingConfigs.release : signingConfigs.debug`;

/** Rewrites the generated app/build.gradle; idempotent. Throws if the template changed shape (so prebuild fails loudly). */
function applyReleaseSigning(contents) {
  if (contents.includes(MARK)) return contents;
  const withConfig = contents.replace(/(\n    signingConfigs \{\n[\s\S]*?\n        \})(\n    \})/, `$1${RELEASE_CONFIG}$2`);
  const releaseRe = /(\n        release \{[^}]*?)signingConfig =? ?signingConfigs\.debug/;
  if (withConfig === contents || !releaseRe.test(withConfig)) {
    throw new Error("with-release-signing: app/build.gradle signingConfigs/buildTypes.release not found (Expo template changed?)");
  }
  return withConfig.replace(releaseRe, `$1${RELEASE_SIGNING}`);
}

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (c) => {
    c.modResults.contents = applyReleaseSigning(c.modResults.contents);
    return c;
  });
};
module.exports.applyReleaseSigning = applyReleaseSigning;
