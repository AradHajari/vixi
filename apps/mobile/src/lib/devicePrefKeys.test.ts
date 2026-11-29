import { describe, expect, it } from "vitest";
import { accountKeys, DEVICE_PREF_KEYS } from "./devicePrefKeys";
import { HAPTICS_KEY } from "./hapticsCore";

describe("what a sign-out removes", () => {
  const stored = [
    "hermes.cache.v2", "hermes.outbox.v1", "hermes.drafts.v1", "hermes.trustlog.v1", "hermes.msgs2.s1", "hermes.spotlight.v1", "hermes.quiet.v1",
    "hermes.nudges.held.v1", "tavix.places.prefs.v1", "tavix.places.reminders.v1", "tavix.places.geocache.v1", "tavix.work.v1",
    "hermes.haptics.enabled", "hermes.onboarding.v1", "hermes.shake.v1", "vixi.thinking", "some.future.key",
  ];
  it("removes account data and keeps only the device preferences", () => {
    const gone = accountKeys(stored);
    for (const k of ["hermes.cache.v2", "hermes.outbox.v1", "hermes.drafts.v1", "hermes.msgs2.s1", "hermes.spotlight.v1", "tavix.places.reminders.v1", "tavix.work.v1", "some.future.key"]) expect(gone).toContain(k);
    expect(stored.filter((k) => !gone.includes(k)).sort()).toEqual([...DEVICE_PREF_KEYS].sort());
  });
  it("lists the real haptics key", () => { expect(DEVICE_PREF_KEYS).toContain(HAPTICS_KEY); });
});
