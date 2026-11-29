// Who runs a person's agent (docs/handoffs/multi-device.md §2). Pure: plain data in, a decision out; no I/O.
//
// Eligible computer: a paired node (own keys, not revoked), edge socket online, runner toggle on, a sandbox, a runtime
// pack, facts < 90 s old, not (on battery and < 20 %), not thermal `critical`.
// Rank (first difference wins): preferred, on AC, battery % bucketed by 10, sandbox strength, perf cores, RAM GiB,
// created_at (older first), id.
// Hysteresis: a live primary computer keeps the role unless it became ineligible, or the best candidate is preferred and it
// is not, or it is on battery while the candidate is on AC and it has been idle >= 120 s. A move between computers is never
// started while the primary is busy, except when it became ineligible.
// A live holder that never reported facts (an old desktop) keeps the role: it cannot understand a handoff.

export const FACTS_FRESH_MS = 90_000;
export const LOW_BATTERY_PCT = 20;
export const MOVE_IDLE_MS = 120_000;

export const SANDBOX_KINDS = ["seatbelt", "landlock", "bwrap", "appcontainer", "none"] as const;
export type SandboxKind = (typeof SANDBOX_KINDS)[number];

/** Body of POST /v1/runner/facts, stored in devices.runner_facts. */
export interface RunnerFacts {
  os: string;
  arch: string;
  cores: number;
  perf_cores: number;
  mem_gb: number;
  on_battery: boolean;
  /** null = no battery (a desktop): ranks as full. */
  battery_pct: number | null;
  thermal: "nominal" | "fair" | "serious" | "critical" | string;
  sandbox: SandboxKind;
  pack: boolean;
  pack_version?: string | null;
  app_version?: string | null;
  enabled: boolean;
  preferred: boolean;
  helper_host: boolean;
  /** The sandbox really ran a probe here ("ok") or did not ("failed"). Older nodes omit it (their kind is trusted). */
  sandbox_probe?: "ok" | "failed" | null;
  /** The gateway kept exiting (node runner "keeps exiting"): when that run started and how many times. null = healthy. */
  gateway_crash_loop?: { since: string; count: number } | null;
}

/** A computer whose gateway crash-looped is not ranked primary again for this long (items 25/68). */
export const CRASH_LOOP_COOLDOWN_MS = 4 * 3600_000;

export interface PlacementDevice {
  id: string;
  platform: string;
  /** Paired with its own keys (not a platform-held runtime device). */
  ownKeys: boolean;
  revoked: boolean;
  /** Edge socket online (services/device-presence.ts devicesOnline). */
  online: boolean;
  createdAt: number;
  facts: RunnerFacts | null;
  factsAt: number | null;
}

export interface PlacementRunner {
  kind: "cloud" | "device";
  deviceId: string | null;
  /** The device's lease is live (instances.runner_online): today's `runner_other` condition. */
  live: boolean;
}

export interface PlacementInput {
  devices: PlacementDevice[];
  runner: PlacementRunner;
  /** The primary has an active turn or helper (see routes/runner.ts runnerBusy). */
  busy: boolean;
  /** Time since the primary was last busy or the person last acted; Infinity when unknown. */
  idleMs: number;
  now: number;
}

export type IneligibleReason = "not_computer" | "revoked" | "offline" | "no_facts" | "stale_facts" | "disabled" | "no_sandbox" | "no_pack" | "low_battery" | "thermal" | "crash_loop";
export type Role = "primary" | "helper" | "standby" | "ineligible";
export interface Ref { kind: "cloud" | "device"; deviceId: string | null }

export interface DevicePlacement { eligible: boolean; reason: IneligibleReason | null; role: Role; roleReason: string }
export interface Placement {
  /** Who should be primary after hysteresis. */
  primary: Ref;
  /** Set when a live holder must release to `primary.deviceId` (gracefully, `release {reason: "handoff"}`). */
  handoff: string | null;
  /** Why `primary` was chosen: best | keep | busy | hysteresis | preferred | on_ac | holder_ineligible | legacy_holder | no_eligible. */
  reason: string;
  /** Who acts as primary right now: the live holder until a handoff completes, else `primary`. */
  acting: Ref;
  /** Best eligible computer by rank alone (no hysteresis). */
  best: string | null;
  devices: Map<string, DevicePlacement>;
}

export function eligibility(d: PlacementDevice, now: number): { eligible: boolean; reason: IneligibleReason | null } {
  const no = (reason: IneligibleReason) => ({ eligible: false, reason });
  if (d.platform !== "node" || !d.ownKeys) return no("not_computer");
  if (d.revoked) return no("revoked");
  if (!d.online) return no("offline");
  const f = d.facts;
  if (!f || d.factsAt == null) return no("no_facts");
  if (now - d.factsAt >= FACTS_FRESH_MS) return no("stale_facts");
  if (!f.enabled) return no("disabled");
  if (!f.sandbox || f.sandbox === "none" || !(SANDBOX_KINDS as readonly string[]).includes(f.sandbox)) return no("no_sandbox");
  if (f.sandbox_probe === "failed") return no("no_sandbox");   // e.g. bwrap present but unable to run on this host
  if (!f.pack) return no("no_pack");
  const loop = f.gateway_crash_loop;
  if (loop && loop.count > 0 && now - (Date.parse(loop.since) || now) < CRASH_LOOP_COOLDOWN_MS) return no("crash_loop");
  if (f.on_battery && f.battery_pct != null && f.battery_pct < LOW_BATTERY_PCT) return no("low_battery");
  if (f.thermal === "critical") return no("thermal");
  return { eligible: true, reason: null };
}

const batteryBucket = (f: RunnerFacts) => (f.battery_pct == null ? 10 : Math.floor(Math.max(0, Math.min(100, f.battery_pct)) / 10));
const sandboxStrength = (f: RunnerFacts) => (f.sandbox && f.sandbox !== "none" ? 1 : 0);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Rank order: negative when `a` is the better primary. Both must have facts. */
export function compareDevices(a: PlacementDevice, b: PlacementDevice): number {
  const fa = a.facts!, fb = b.facts!;
  const desc: Array<[number, number]> = [
    [fa.preferred ? 1 : 0, fb.preferred ? 1 : 0],
    [fa.on_battery ? 0 : 1, fb.on_battery ? 0 : 1],
    [batteryBucket(fa), batteryBucket(fb)],
    [sandboxStrength(fa), sandboxStrength(fb)],
    [num(fa.perf_cores), num(fb.perf_cores)],
    [num(fa.mem_gb), num(fb.mem_gb)],
  ];
  for (const [x, y] of desc) if (x !== y) return y - x;
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function place(input: PlacementInput): Placement {
  const { devices, runner, busy, idleMs, now } = input;
  const elig = new Map(devices.map((d) => [d.id, eligibility(d, now)]));
  const ranked = devices.filter((d) => elig.get(d.id)!.eligible).sort(compareDevices);
  const best = ranked[0] ?? null;
  const toRef = (d: PlacementDevice | null): Ref => (d ? { kind: "device", deviceId: d.id } : { kind: "cloud", deviceId: null });

  let primary: Ref = toRef(best);
  let reason = best ? "best" : "no_eligible";
  let handoff: string | null = null;

  const holderId = runner.kind === "device" && runner.live ? runner.deviceId : null;
  if (holderId) {
    const holder = devices.find((d) => d.id === holderId) ?? null;
    const he = holder ? elig.get(holder.id)! : null;
    if (holder && holder.platform === "node" && holder.ownKeys && !holder.revoked && !holder.facts) {
      primary = toRef(holder); reason = "legacy_holder";
    } else if (!holder || !he!.eligible) {
      // Ineligible holder: move even while busy (to the best computer, else the cloud).
      reason = "holder_ineligible";
      if (best) handoff = best.id;
    } else if (!best || best.id === holder.id) {
      primary = toRef(holder); reason = "keep";
    } else {
      const hf = holder.facts!, bf = best.facts!;
      const wants = bf.preferred && !hf.preferred ? "preferred" : hf.on_battery && !bf.on_battery && idleMs >= MOVE_IDLE_MS ? "on_ac" : null;
      if (!wants) { primary = toRef(holder); reason = "hysteresis"; }
      else if (busy) { primary = toRef(holder); reason = "busy"; }
      else { reason = wants; handoff = best.id; }
    }
  }

  // Who acts as primary right now: the holder until a handoff completes, else the chosen one.
  const acting = handoff ? holderId : primary.deviceId;
  const out = new Map<string, DevicePlacement>();
  for (const d of devices) {
    const e = elig.get(d.id)!;
    let role: Role; let roleReason: string;
    if (d.id === acting) { role = "primary"; roleReason = handoff ? "handoff" : reason; }
    else if (!e.eligible) { role = "ineligible"; roleReason = e.reason!; }
    else if (d.id === handoff) { role = d.facts!.helper_host ? "helper" : "standby"; roleReason = "handoff_pending"; }
    else if (d.facts!.helper_host) { role = "helper"; roleReason = "helper_host"; }
    else { role = "standby"; roleReason = "not_best"; }
    out.set(d.id, { eligible: e.eligible, reason: e.reason, role, roleReason });
  }
  return { primary, handoff, reason, acting: handoff ? { kind: "device", deviceId: holderId } : primary, best: best?.id ?? null, devices: out };
}
