import { describe, expect, it } from "vitest";
import { DEFAULT_AUTO_ALLOW, AUTO_ACTIONS } from "./index";
import { PHONE_ACTION_KEYS, phoneActionsSupported, phoneMissingKeys } from "./phone-actions";

describe("phone actions", () => {
  it("only uses existing Auto keys", () => {
    for (const keys of Object.values(PHONE_ACTION_KEYS)) for (const k of keys) expect(AUTO_ACTIONS).toContain(k);
  });
  it("gates like the desktop twin", () => {
    const optIn = { all: false, actions: Object.fromEntries(AUTO_ACTIONS.map((k) => [k, k === "quit_close" || k === "submit_forms"])) as typeof DEFAULT_AUTO_ALLOW.actions };
    expect(phoneMissingKeys(optIn, "phone.pay")).toEqual(["payments"]);
    expect(phoneMissingKeys(optIn, "phone.app.launch")).toEqual([]);
    expect(phoneMissingKeys(optIn, "phone.app.uninstall")).toEqual(["install", "destructive"]);
    expect(phoneMissingKeys({ ...optIn, all: true }, "phone.pay")).toEqual(["payments"]);   // paying is never allowed in Auto (2026-11-22)
    expect(phoneMissingKeys(optIn, "phone.something.new")).toEqual(["send_as_you"]);
    expect(phoneMissingKeys(DEFAULT_AUTO_ALLOW, "phone.pay")).toEqual(["payments"]);
    expect(phoneMissingKeys(DEFAULT_AUTO_ALLOW, "phone.app.launch")).toEqual([]);
  });
  it("is Android only", () => {
    expect(phoneActionsSupported("android")).toBe(true);
    expect(phoneActionsSupported("ios")).toBe(false);
  });
});
