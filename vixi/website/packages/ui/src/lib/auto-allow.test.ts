import { describe, expect, it } from "vitest";
import { AUTO_ACTIONS, DEFAULT_AUTO_ALLOW, DEFAULT_SETTINGS, type AutoAllow, type Settings } from "@hermes/protocol";
import { allowedCount, currentAutoAllow, saveAutoAllow, switchState, withAction, withAll } from "./auto-allow";

// The opt-in era's list: only the everyday actions on (a user who turned the rest off).
const OPT_IN: AutoAllow = { all: false, actions: Object.fromEntries(AUTO_ACTIONS.map((k) => [k, k === "quit_close" || k === "submit_forms"])) as AutoAllow["actions"] };
const reauth = Object.assign(new Error("For your security, sign in again"), { status: 403, code: "reauth_required" });

function api(fail?: (body: Record<string, unknown>) => unknown) {
  const calls: Record<string, unknown>[] = [];
  return {
    calls,
    patch: async (body: Record<string, unknown>) => {
      calls.push(body);
      const e = fail?.(body);
      if (e) throw e;
      return { ...DEFAULT_SETTINGS, autoAllow: body.autoAllow } as Settings;
    },
  };
}

describe("auto mode switches", () => {
  it("falls back to the defaults when control has no autoAllow yet", () => {
    expect(currentAutoAllow({ ...DEFAULT_SETTINGS, autoAllow: undefined } as unknown as Settings)).toEqual(DEFAULT_AUTO_ALLOW);
    expect(currentAutoAllow(null)).toEqual(DEFAULT_AUTO_ALLOW);
  });

  it("the default is everything on but paying (owner policy 2026-11-09, rule 2026-11-22): the switches are opt-outs", () => {
    expect(allowedCount(DEFAULT_AUTO_ALLOW)).toBe(AUTO_ACTIONS.length - 1);
    const off = withAction(withAll(DEFAULT_AUTO_ALLOW, false), "uploads", false);
    expect(allowedCount(off)).toBe(AUTO_ACTIONS.length - 2);
    expect(switchState(off, "uploads")).toEqual({ checked: false, disabled: false });
    expect(off.v).toBe(DEFAULT_AUTO_ALLOW.v);
  });

  it("paying is always off and locked: it can't be turned on, even by a stored value or Allow everything", () => {
    expect(switchState(DEFAULT_AUTO_ALLOW, "payments")).toEqual({ checked: false, disabled: true });
    expect(switchState(withAll(OPT_IN, true), "payments")).toEqual({ checked: false, disabled: true });
    expect(withAction(OPT_IN, "payments", true).actions.payments).toBe(false);
    const stored = { ...DEFAULT_SETTINGS, autoAllow: { all: true, actions: Object.fromEntries(AUTO_ACTIONS.map((k) => [k, true])), v: 2 } } as Settings;
    expect(currentAutoAllow(stored).actions.payments).toBe(false);
    expect(allowedCount(withAll(OPT_IN, true))).toBe(AUTO_ACTIONS.length - 1);
  });

  it("Allow everything shows every switch on and locked, and keeps the choices underneath", () => {
    const all = withAll(OPT_IN, true);
    expect(switchState(all, "passwords")).toEqual({ checked: true, disabled: true });
    expect(allowedCount(all)).toBe(AUTO_ACTIONS.length - 1);
    const back = withAll(all, false);
    expect(back).toEqual(OPT_IN);
    expect(switchState(back, "passwords")).toEqual({ checked: false, disabled: false });
    expect(switchState(back, "quit_close")).toEqual({ checked: true, disabled: false });
  });

  it("one switch changes only its own action", () => {
    const next = withAction(OPT_IN, "uploads", true);
    expect(next.actions.uploads).toBe(true);
    expect(allowedCount(next)).toBe(allowedCount(OPT_IN) + 1);
  });
});

describe("saving", () => {
  it("allowing something new without a recent sign-in asks to confirm, then saves with the proof", async () => {
    const a = api((b) => (!("proof" in b) && !("password" in b) ? reauth : null));
    const next = withAction(OPT_IN, "passwords", true);
    expect(await saveAutoAllow(a, OPT_IN, next)).toEqual({ ok: false, confirm: true, methods: ["passkey", "password", "email_code"] });
    const r = await saveAutoAllow(a, OPT_IN, next, { password: "pw" });
    expect(r.ok && (r.settings.autoAllow as AutoAllow).actions.passwords).toBe(true);
    expect(a.calls.at(-1)).toEqual({ autoAllow: next, password: "pw" });
  });

  it("QA-013: a Google-only account is offered Google and an emailed code (never a password it doesn't have)", async () => {
    const google = Object.assign(new Error("confirm"), { status: 403, code: "reauth_required", details: { methods: ["google", "email_code", "nope"] } });
    const a = api((b) => ("code" in b ? null : google));
    const next = withAction(OPT_IN, "install", true);
    expect(await saveAutoAllow(a, OPT_IN, next)).toEqual({ ok: false, confirm: true, methods: ["google", "email_code"] });
    expect((await saveAutoAllow(a, OPT_IN, next, { code: "123456" })).ok).toBe(true);
    expect(a.calls.at(-1)).toEqual({ autoAllow: next, code: "123456" });
  });

  it("turning something off never asks to confirm", async () => {
    const a = api();
    const prev = withAction(OPT_IN, "uploads", true);
    const r = await saveAutoAllow(a, prev, OPT_IN);
    expect(r.ok).toBe(true);
    expect(a.calls).toEqual([{ autoAllow: OPT_IN }]);
  });

  it("a reauth error on a tightening change is a plain error, not a confirm loop", async () => {
    const a = api(() => reauth);
    const prev = withAll(OPT_IN, true);
    const r = await saveAutoAllow(a, prev, withAll(prev, false));
    expect(r).toMatchObject({ ok: false, error: reauth });
  });

  it("other errors come back as errors", async () => {
    const boom = Object.assign(new Error("down"), { code: "unavailable" });
    const r = await saveAutoAllow(api(() => boom), OPT_IN, withAll(OPT_IN, true));
    expect(r).toMatchObject({ ok: false, error: boom });
  });
});
