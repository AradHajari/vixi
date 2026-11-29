import { describe, expect, it } from "vitest";
import build from "../../app.config";

const cfg = build({ config: {} } as never) as unknown as { ios: { supportsTablet: boolean; infoPlist: Record<string, unknown> }; plugins: Array<string | [string, Record<string, unknown>]> };
const opts = (name: string) => { const p = cfg.plugins.find((x) => Array.isArray(x) && x[0] === name) as [string, Record<string, unknown>] | undefined; return p?.[1]; };

describe("app.config purpose strings and device family (App Store M7, M11)", () => {
  it("is iPhone only for v1", () => { expect(cfg.ios.supportsTablet).toBe(false); });
  it("switches off Reminders, Core Motion, Always location and background location", () => {
    expect(opts("expo-calendar")).toMatchObject({ remindersPermission: false });
    expect(opts("expo-sensors")).toMatchObject({ motionPermission: false });
    expect(opts("expo-location")).toMatchObject({ locationAlwaysAndWhenInUsePermission: false, locationAlwaysPermission: false, isIosBackgroundLocationEnabled: false, motionUsagePermission: false });
  });
  it("uses one camera sentence everywhere, and it mentions scanning", () => {
    const s = cfg.ios.infoPlist.NSCameraUsageDescription as string;
    expect(s).toMatch(/scan/i);
    expect(opts("expo-camera")!.cameraPermission).toBe(s);
    expect(opts("expo-image-picker")!.cameraPermission).toBe(s);
  });
});
