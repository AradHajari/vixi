// services/placement.ts: eligibility, rank, hysteresis (docs/handoffs/multi-device.md §2). Pure, no database.
import { describe, expect, it } from "vitest";
import { compareDevices, eligibility, place, type PlacementDevice, type PlacementInput, type RunnerFacts } from "../src/services/placement";

const NOW = Date.parse("2026-11-17T12:00:00Z");
const facts = (f: Partial<RunnerFacts> = {}): RunnerFacts => ({
  os: "macos", arch: "arm64", cores: 12, perf_cores: 8, mem_gb: 32, on_battery: false, battery_pct: 100, thermal: "nominal",
  sandbox: "seatbelt", pack: true, pack_version: "1", app_version: "1", enabled: true, preferred: false, helper_host: true, ...f,
});
const dev = (id: string, f: Partial<RunnerFacts> | null = {}, o: Partial<PlacementDevice> = {}): PlacementDevice => ({
  id, platform: "node", ownKeys: true, revoked: false, online: true, createdAt: Date.parse("2026-01-01T00:00:00Z"),
  facts: f === null ? null : facts(f), factsAt: f === null ? null : NOW - 10_000, ...o,
});
const input = (devices: PlacementDevice[], o: Partial<PlacementInput> = {}): PlacementInput => ({
  devices, runner: { kind: "cloud", deviceId: null, live: false }, busy: false, idleMs: Infinity, now: NOW, ...o,
});
const holding = (id: string) => ({ runner: { kind: "device" as const, deviceId: id, live: true } });
const best = (...ds: PlacementDevice[]) => place(input(ds)).primary.deviceId;

describe("eligibility", () => {
  const cases: Array<[string, PlacementDevice, string | null]> = [
    ["eligible", dev("a"), null],
    ["phone", dev("a", {}, { platform: "ios" }), "not_computer"],
    ["platform-held runtime", dev("a", {}, { ownKeys: false }), "not_computer"],
    ["revoked", dev("a", {}, { revoked: true }), "revoked"],
    ["offline", dev("a", {}, { online: false }), "offline"],
    ["never sent facts", dev("a", null), "no_facts"],
    ["facts 90 s old", dev("a", {}, { factsAt: NOW - 90_000 }), "stale_facts"],
    ["toggle off", dev("a", { enabled: false }), "disabled"],
    ["no sandbox", dev("a", { sandbox: "none" }), "no_sandbox"],
    ["unknown sandbox", dev("a", { sandbox: "chroot" as never }), "no_sandbox"],
    ["no pack", dev("a", { pack: false }), "no_pack"],
    ["battery 19 %", dev("a", { on_battery: true, battery_pct: 19 }), "low_battery"],
    ["thermal critical", dev("a", { thermal: "critical" }), "thermal"],
    ["bwrap probe failed", dev("a", { sandbox: "bwrap", sandbox_probe: "failed" }), "no_sandbox"],
    ["gateway crash loop 1 h ago", dev("a", { gateway_crash_loop: { since: new Date(NOW - 3600_000).toISOString(), count: 6 } }), "crash_loop"],
    ["crash loop 5 h ago is over", dev("a", { gateway_crash_loop: { since: new Date(NOW - 5 * 3600_000).toISOString(), count: 6 } }), null],
    ["bwrap probe ok", dev("a", { sandbox: "bwrap", sandbox_probe: "ok" }), null],
  ];
  for (const [name, d, reason] of cases) it(name, () => expect(eligibility(d, NOW).reason).toBe(reason));
  it("facts 89 s old are fresh", () => expect(eligibility(dev("a", {}, { factsAt: NOW - 89_999 }), NOW).eligible).toBe(true));
  it("battery 20 % on battery is fine, 5 % on AC is fine", () => {
    expect(eligibility(dev("a", { on_battery: true, battery_pct: 20 }), NOW).eligible).toBe(true);
    expect(eligibility(dev("a", { on_battery: false, battery_pct: 5 }), NOW).eligible).toBe(true);
  });
  it("thermal serious is fine; every real sandbox kind counts", () => {
    expect(eligibility(dev("a", { thermal: "serious" }), NOW).eligible).toBe(true);
    for (const s of ["seatbelt", "landlock", "bwrap", "appcontainer"] as const) expect(eligibility(dev("a", { sandbox: s }), NOW).eligible).toBe(true);
  });
});

describe("rank (first difference wins)", () => {
  it("1. preferred beats everything below", () => expect(best(dev("a", { on_battery: true, battery_pct: 30, perf_cores: 2 }), dev("b", { preferred: true, on_battery: true, battery_pct: 30, perf_cores: 2 }), dev("c", { perf_cores: 16 }))).toBe("b"));
  it("1. preferred wins over AC when both on AC", () => expect(best(dev("a", { perf_cores: 16 }), dev("b", { preferred: true, perf_cores: 2 }))).toBe("b"));
  it("2. on AC beats battery", () => expect(best(dev("a", { on_battery: true, battery_pct: 100, perf_cores: 16 }), dev("b", { perf_cores: 2 }))).toBe("b"));
  it("3. battery bucket: 59 vs 61 differ, 51 vs 59 tie", () => {
    expect(best(dev("a", { on_battery: true, battery_pct: 59, perf_cores: 16 }), dev("b", { on_battery: true, battery_pct: 61, perf_cores: 2 }))).toBe("b");
    expect(best(dev("a", { on_battery: true, battery_pct: 51, perf_cores: 16 }), dev("b", { on_battery: true, battery_pct: 59, perf_cores: 2 }))).toBe("a");
  });
  it("3. no battery (null) ranks as full", () => expect(best(dev("a", { battery_pct: 90, perf_cores: 2 }), dev("b", { battery_pct: null, perf_cores: 2, mem_gb: 8 }))).toBe("b"));
  it("4. sandbox strength (os > none) in compare", () => {
    expect(compareDevices(dev("a", { sandbox: "none" }), dev("b"))).toBeGreaterThan(0);
  });
  it("5. performance cores", () => expect(best(dev("a", { perf_cores: 4, mem_gb: 64 }), dev("b", { perf_cores: 10, mem_gb: 8 }))).toBe("b"));
  it("6. RAM", () => expect(best(dev("a", { mem_gb: 16 }), dev("b", { mem_gb: 32 }))).toBe("b"));
  it("7. older device first", () => expect(best(dev("a", {}, { createdAt: 2000 }), dev("b", {}, { createdAt: 1000 }))).toBe("b"));
  it("8. device id last", () => expect(best(dev("b"), dev("a"))).toBe("a"));
  it("deterministic regardless of input order", () => {
    const ds = [dev("x", { mem_gb: 16 }), dev("y", { perf_cores: 10 }), dev("z", { on_battery: true, battery_pct: 80 })];
    expect(best(...ds)).toBe("y");
    expect(best(...ds.reverse())).toBe("y");
  });
  it("ineligible devices never win; none eligible -> cloud", () => {
    const p = place(input([dev("a", { preferred: true, sandbox: "none" }), dev("b", null)]));
    expect(p.primary).toEqual({ kind: "cloud", deviceId: null });
    expect(p.reason).toBe("no_eligible");
    expect(p.devices.get("a")!.role).toBe("ineligible");
    expect(p.devices.get("b")!.roleReason).toBe("no_facts");
  });
});

describe("hysteresis", () => {
  const strong = dev("strong", { perf_cores: 16, mem_gb: 64 });
  const weak = dev("weak", { perf_cores: 4, mem_gb: 16 });

  it("cloud runner: the best computer becomes primary at once", () => {
    const p = place(input([weak, strong]));
    expect(p.primary.deviceId).toBe("strong");
    expect(p.handoff).toBeNull();
    expect(p.devices.get("strong")!.role).toBe("primary");
    expect(p.devices.get("weak")!.role).toBe("helper");
  });
  it("a merely stronger computer does not take over from a live primary", () => {
    const p = place(input([weak, strong], holding("weak")));
    expect(p.primary.deviceId).toBe("weak");
    expect(p.reason).toBe("hysteresis");
    expect(p.handoff).toBeNull();
    expect(p.best).toBe("strong");
  });
  it("a preferred candidate takes over when the primary is not preferred (idle)", () => {
    const pref = dev("pref", { preferred: true, perf_cores: 2 });
    const p = place(input([weak, pref], { ...holding("weak"), idleMs: 0 }));
    expect(p.primary.deviceId).toBe("pref");
    expect(p.reason).toBe("preferred");
    expect(p.handoff).toBe("pref");
    expect(p.devices.get("weak")!.role).toBe("primary");      // still acting until it releases
    expect(p.devices.get("pref")!.roleReason).toBe("handoff_pending");
  });
  it("...but never while the primary is busy", () => {
    const pref = dev("pref", { preferred: true });
    const p = place(input([weak, pref], { ...holding("weak"), busy: true }));
    expect(p.primary.deviceId).toBe("weak");
    expect(p.reason).toBe("busy");
    expect(p.handoff).toBeNull();
  });
  it("a preferred primary keeps the role against another preferred one", () => {
    const a = dev("a", { preferred: true, perf_cores: 2 });
    const b = dev("b", { preferred: true, perf_cores: 16 });
    expect(place(input([a, b], holding("a"))).primary.deviceId).toBe("a");
  });
  describe("battery primary vs AC candidate", () => {
    const lap = dev("lap", { on_battery: true, battery_pct: 80, perf_cores: 16 });
    const desk = dev("desk", { perf_cores: 4 });
    it("idle >= 120 s: moves", () => {
      const p = place(input([lap, desk], { ...holding("lap"), idleMs: 120_000 }));
      expect(p.primary.deviceId).toBe("desk");
      expect(p.reason).toBe("on_ac");
      expect(p.handoff).toBe("desk");
    });
    it("idle 119 s: stays", () => {
      const p = place(input([lap, desk], { ...holding("lap"), idleMs: 119_999 }));
      expect(p.primary.deviceId).toBe("lap");
      expect(p.reason).toBe("hysteresis");
    });
    it("busy: stays even when idle clock says otherwise", () => {
      expect(place(input([lap, desk], { ...holding("lap"), idleMs: 600_000, busy: true })).primary.deviceId).toBe("lap");
    });
    it("primary on AC vs candidate on AC: no battery move", () => {
      const lapAc = dev("lap", { perf_cores: 2 });
      expect(place(input([lapAc, dev("desk", { perf_cores: 16 })], { ...holding("lap"), idleMs: 600_000 })).primary.deviceId).toBe("lap");
    });
  });
  describe("primary became ineligible", () => {
    it("moves even while busy", () => {
      const lap = dev("lap", { on_battery: true, battery_pct: 10 });
      const p = place(input([lap, weak], { ...holding("lap"), busy: true }));
      expect(p.reason).toBe("holder_ineligible");
      expect(p.primary.deviceId).toBe("weak");
      expect(p.handoff).toBe("weak");
    });
    it("to the cloud when nothing else is eligible (no handoff target)", () => {
      const p = place(input([dev("lap", { thermal: "critical" })], { ...holding("lap"), busy: true }));
      expect(p.primary).toEqual({ kind: "cloud", deviceId: null });
      expect(p.handoff).toBeNull();
      expect(p.devices.get("lap")!.role).toBe("ineligible");
    });
    it("a holder that is no longer in the device list (revoked/deleted)", () => {
      const p = place(input([weak], holding("gone")));
      expect(p.reason).toBe("holder_ineligible");
      expect(p.handoff).toBe("weak");
    });
  });
  it("a holder whose lease is not live does not count: the best computer is primary", () => {
    const p = place(input([weak, strong], { runner: { kind: "device", deviceId: "weak", live: false } }));
    expect(p.primary.deviceId).toBe("strong");
    expect(p.handoff).toBeNull();
  });
  it("a live holder that never sent facts (old desktop) keeps the role, no handoff", () => {
    const old = dev("old", null);
    const p = place(input([old, dev("pref", { preferred: true })], { ...holding("old"), idleMs: 600_000 }));
    expect(p.primary.deviceId).toBe("old");
    expect(p.reason).toBe("legacy_holder");
    expect(p.handoff).toBeNull();
    expect(p.devices.get("old")!.role).toBe("primary");
  });
  it("roles: helper_host off -> standby", () => {
    const p = place(input([strong, dev("quiet", { helper_host: false })]));
    expect(p.devices.get("quiet")).toMatchObject({ role: "standby", roleReason: "not_best" });
  });
});
