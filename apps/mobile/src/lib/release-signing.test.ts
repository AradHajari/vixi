import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { applyReleaseSigning } = require("../../plugins/with-release-signing.js") as { applyReleaseSigning: (s: string) => string };

// Shape of the Expo-generated android/app/build.gradle (SDK 58) around signing.
const GRADLE = `
android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig = signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            signingConfig = signingConfigs.debug
            minifyEnabled enableMinifyInReleaseBuilds
        }
    }
}
`;

describe("with-release-signing", () => {
  it("signs release with the upload key from the env, debug stays on the debug key", () => {
    const out = applyReleaseSigning(GRADLE);
    expect(out).toMatch(/signingConfigs \{\n        debug \{[\s\S]*?\n        \}\n        release \{[\s\S]*HERMES_ANDROID_UPLOAD_STORE_FILE[\s\S]*?\n    \}\n    buildTypes/);
    const release = out.slice(out.indexOf("buildTypes"));
    expect(release).toMatch(/debug \{\n            signingConfig = signingConfigs\.debug\n/);
    expect(release).toContain('signingConfig = System.getenv("HERMES_ANDROID_UPLOAD_STORE_FILE") ? signingConfigs.release : signingConfigs.debug');
    expect(out).not.toMatch(/storePassword '(?!android)/); // no secrets baked into the generated file
    expect(applyReleaseSigning(out)).toBe(out); // idempotent across prebuilds
  });

  it("fails loudly when the template no longer has the expected blocks", () => {
    expect(() => applyReleaseSigning("android {\n}\n")).toThrow(/with-release-signing/);
  });
});
