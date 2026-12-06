// Control room helpers shared by the phone, web and desktop apps: how a
// computer's state reads in plain words, and the node-approval countdown. Pure; unit tested in computers.test.ts.
import { nodeApprovalProofString, type ComputerNode, type Device, type ComputerStatus, type NodeApproval, type NodeApprovalProof } from "@hermes/protocol";

/**
 * The live computer list plus the Macs that are paired (an account device row) but have not connected yet, shown
 * Offline. The server's computer limit counts those device rows, so the list must too, except control's own runtime
 * devices (`platformHeld`: a workflow's or a teammate's), which the server never counts. `devices === null` (the devices
 * call failed) leaves the list as it is.
 */
/** A computer the person paired (a Devices row with platform "node"), not control's own runtime device. Devices lists
 *  these under Computers only (with Rename and Remove there), never again under "Signed in". */
export const isPairedComputer = (d: Pick<Device, "platform"> & Partial<Pick<Device, "platformHeld">>): boolean => d.platform === "node" && !d.platformHeld;

export function mergePairedComputers(nodes: ComputerNode[], devices: Device[] | null): ComputerNode[] {
  if (!devices) return nodes;
  const known = new Set(nodes.flatMap((n) => [n.id, n.node_id].filter((x): x is string => !!x)));
  const extra = devices
    .filter((d) => isPairedComputer(d) && !d.revokedAt && !known.has(d.id))
    .map((d): ComputerNode => ({ id: d.id, name: d.name, os: d.os ?? "", online: false, last_seen: d.lastSeenAt, caps: ["terminal"], computer: true }));
  return extra.length ? [...nodes, ...extra] : nodes;
}

// Pairing codes and links moved to ./pairing (one module for web, desktop and phone); re-exported for older imports.
export { normalizePairCode, pairCodeFrom } from "./pairing";

export type ControlTone = "ok" | "warn" | "bad" | "idle";
export type ControlCode = "offline" | "online" | "stopped" | "not_set_up" | "needs_permission" | "no_apps" | "ready" | "files_only";
export type ComputerPlatform = "mac" | "windows" | "linux" | "other";
/** `files_only_app`: a Mac without the Vixi AI app (e.g. paired with the command line): screen control needs the app. */
export type ControlDetailCode = Exclude<ControlCode, "ready"> | "ready_asks" | "ready_auto" | "files_only_app";
export interface ControlState {
  /** Stable id of the state, for UIs that show their own wording. */
  code: ControlCode;
  tone: ControlTone;
  /** Short chip text in English: "Ready", "Stopped", "Offline"… UIs translate by `code` and use this as the fallback. */
  label: string;
  /** One sentence for the user in English, with the next step when something is missing. UIs translate by `detailCode` + `vars`. */
  detail: string;
  /** Stable id of the sentence in `detail` (`ready` splits into `ready_asks` / `ready_auto`). */
  detailCode: ControlDetailCode;
  /** What the translated sentence needs: the computer's name, the missing permissions joined, platform and system words. */
  vars: Record<string, string>;
  /** Plain names of the permissions macOS still needs. */
  missing: string[];
}

export const isMac = (n: Pick<ComputerNode, "os">) => /^(mac|darwin)/i.test(n.os);
/** The platform of a computer: the server's `platform`, else read from its os string. */
export function platformOf(n: Pick<ComputerNode, "os"> & Partial<Pick<ComputerNode, "platform">>): ComputerPlatform {
  const p = n.platform ?? (/^(mac|darwin)/i.test(n.os) ? "macos" : /^win/i.test(n.os) ? "windows" : /^linux/i.test(n.os) ? "linux" : "other");
  return p === "macos" ? "mac" : p;
}

/** The first vixi-node release shipped inside a desktop app that updates itself (QA-006). Those nodes also report `app_version`. */
export const FIRST_SELF_UPDATING_NODE = "0.3.0";
const versionParts = (v: string) => { const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim()); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; };
/** a < b for x.y.z versions; null when either is not one. */
export function versionBefore(a: string, b: string): boolean | null {
  const x = versionParts(a), y = versionParts(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]!;
  return false;
}
/**
 * A computer running a Vixi AI app from before in-app updates: it cannot update itself, so Devices asks for one reinstall.
 * Told by the node's version (those apps bundle a node older than FIRST_SELF_UPDATING_NODE and report no `app_version`).
 * Unknown versions, browsers and phones are never flagged.
 */
export function desktopAppOutdated(n: Pick<ComputerNode, "os"> & Partial<Pick<ComputerNode, "platform" | "computer" | "version" | "app_version">>): boolean {
  if (n.computer === false || n.app_version || !n.version || platformOf(n) === "other") return false;
  return versionBefore(n.version, FIRST_SELF_UPDATING_NODE) === true;
}

/** Can this computer ever do screen control? The server/node flag wins; older ones fall back to the OS (Windows and Linux have no driver yet). */
export function supportsScreenControl(n: Pick<ComputerNode, "os"> & Partial<Pick<ComputerNode, "platform" | "computer_control_supported" | "computer_status">>): boolean {
  const flag = n.computer_control_supported ?? n.computer_status?.supported;
  if (typeof flag === "boolean") return flag;
  const p = platformOf(n);
  return p !== "linux" && p !== "windows";
}

const PLATFORM_NAME: Record<ComputerPlatform, string> = { mac: "Mac", windows: "Windows PC", linux: "Linux computer", other: "computer" };
const PLATFORM_SYSTEM: Record<ComputerPlatform, string> = { mac: "macOS", windows: "Windows", linux: "Linux", other: "this system" };
/** The one sentence for a computer without screen control (same wording as the agent and the skills). A Mac has screen
 *  control through the Vixi AI app, so a Mac without it (the command line) is told to get the app, never "not on macOS". */
export const filesOnlySentence = (n: Parameters<typeof platformOf>[0]): string => {
  const p = platformOf(n);
  if (p === "mac") return "This Mac can run files and commands. Screen control needs the Vixi AI app.";
  return `This ${PLATFORM_NAME[p]} can run files and commands; screen control is not available on ${PLATFORM_SYSTEM[p]} yet.`;
};
const filesOnlyCode = (n: Parameters<typeof platformOf>[0]): ControlDetailCode => (platformOf(n) === "mac" ? "files_only_app" : "files_only");
export const platformName = (n: Parameters<typeof platformOf>[0]): string => PLATFORM_NAME[platformOf(n)];

/** A node that can take part in the control room: a Mac that reports computer-control status. */
export const hasControl = (n: ComputerNode) => isMac(n) && !!n.computer_status;

export function missingPermissions(s: ComputerStatus): string[] {
  const out: string[] = [];
  if (!s.permissions.accessibility) out.push("Accessibility");
  if (!s.permissions.screen_recording) out.push("Screen Recording");
  return out;
}

/** How a computer reads on the phone. Stopped beats everything online: the user must see that it is off on purpose. */
export function controlState(n: ComputerNode): ControlState {
  const s = n.computer_status;
  const p = platformOf(n);
  const base = { name: n.name, platform: PLATFORM_NAME[p], system: PLATFORM_SYSTEM[p] };
  const st = (code: ControlCode, tone: ControlTone, label: string, detail: string, missing: string[] = [], detailCode: ControlDetailCode = code as ControlDetailCode): ControlState =>
    ({ code, tone, label, detail, missing, detailCode, vars: { ...base, missing: missing.join(" and ") } });
  if (!n.online) return st("offline", "idle", "Offline", `${n.name} is asleep or not connected. Wake it or open the Vixi AI app on it.`);
  if (!supportsScreenControl(n)) return st("files_only", "idle", "Files and commands", filesOnlySentence(n), [], filesOnlyCode(n));
  if (!s) return st("online", "idle", "Online", `${n.name} is connected. Update the Vixi AI app on it to control it from here.`);
  if (s.stopped) return st("stopped", "bad", "Stopped", "Control is stopped. Turn it back on in the Vixi AI app on the Mac.", missingPermissions(s));
  // A node paired with `vixi-node login` and no Vixi AI app (no app_version; an old app is told by its version) has no
  // screen control to set up and no app to open: it runs files and commands (#19, #37).
  if (!s.installed && !n.app_version && !desktopAppOutdated(n)) return st("files_only", "idle", "Files and commands", filesOnlySentence(n), [], filesOnlyCode(n));
  if (!s.installed) return st("not_set_up", "warn", "Not set up", "Open the Vixi AI app on the Mac and finish setting up Computer control.");
  const missing = missingPermissions(s);
  if (missing.length) return st("needs_permission", "warn", "Needs permission", `macOS still needs: ${missing.join(" and ")}. Open Vixi AI > Computer on the Mac.`, missing);
  if (!s.apps) return st("no_apps", "warn", "No apps allowed", "Choose which apps Vixi may use in Vixi AI > Computer on the Mac.", missing);
  return s.approval
    ? st("ready", "ok", "Ready", "Vixi asks before each action. You can approve from this phone.", missing, "ready_asks")
    : st("ready", "ok", "Ready", "Approvals are off on this Mac: Vixi acts without asking.", missing, "ready_auto");
}

/** Only a Mac that is online, ready and not stopped can take a task or be stopped from here. */
export const canRunTask = (n: ComputerNode) => n.online && !!n.computer_status?.ready;
export const canEmergencyStop = (n: ComputerNode) => n.online && supportsScreenControl(n) && !!n.computer_status && !n.computer_status.stopped;

/** The text sent to a new chat for "Run on my Mac". Names the Mac so Vixi never picks another computer. */
export function macTaskPrompt(node: Pick<ComputerNode, "name">, task: string): string {
  return `On my Mac "${node.name}" (use its computer tools): ${task.trim()}`;
}

export const approvalSecondsLeft = (a: Pick<NodeApproval, "expiresAt">, now = Date.now()) => Math.max(0, Math.ceil((a.expiresAt - now) / 1000));

/** Drops expired requests and sorts the soonest-to-expire first (the one the Mac is also showing). */
export function livePending(list: NodeApproval[], now = Date.now()): NodeApproval[] {
  return list.filter((a) => a.expiresAt > now).sort((x, y) => x.expiresAt - y.expiresAt);
}

/** True when this request carries what the phone needs to sign an Allow (older instances or computers do not send a nonce). */
export const canAllowOnPhone = (a: Pick<NodeApproval, "nonce">): boolean => typeof a.nonce === "string" && a.nonce.length >= 16;

/**
 * Builds the Allow proof: `sign` is the biometric payment key (Face ID / fingerprint happens inside it) and returns the base64url
 * Ed25519 signature over the proof string. `signerDeviceId` is this phone's device id. Throws when the request has no nonce.
 */
export async function signNodeApproval(
  a: Pick<NodeApproval, "id" | "nodeId" | "nonce">, signerDeviceId: string, sign: (message: string) => Promise<string>, nowMs = Date.now(),
): Promise<NodeApprovalProof> {
  if (!canAllowOnPhone(a)) throw new Error("This computer's Vixi AI needs an update before the phone can allow its actions.");
  const ts = Math.floor(nowMs / 1000);
  return { ts, nonce: a.nonce!, signer: signerDeviceId, sig: await sign(nodeApprovalProofString(a.id, a.nodeId, true, ts, a.nonce!)) };
}

/**
 * One status vocabulary for a device on every surface (Devices, Computers, the chat's device menu, the phone):
 * Online, Working (Vixi is using it now), or Offline with "last seen <when>" only when that time is known. Never
 * "last seen never". UIs translate by `code`; `lastSeen` is what to format for `offline_seen`.
 */
export type PresenceCode = "online" | "working" | "offline" | "offline_seen";
export function presenceOf(p: { online: boolean | undefined | null; working?: boolean; lastSeen?: string | number | null }): { code: PresenceCode; lastSeen: string | number | null } {
  if (p.online) return { code: p.working ? "working" : "online", lastSeen: null };
  const seen = p.lastSeen === "" || p.lastSeen === undefined ? null : p.lastSeen;
  return seen == null ? { code: "offline", lastSeen: null } : { code: "offline_seen", lastSeen: seen };
}
export const PRESENCE_TEXT: Record<PresenceCode, string> = { online: "Online", working: "Working", offline: "Offline", offline_seen: "Offline · last seen {when}" };

/**
 * Why an online computer cannot run Vixi (placement `ineligible` reasons, services/control placement.ts), as a stable
 * code for UIs to translate, or null when there is nothing to tell (offline, not a computer, removed: the row already
 * says so). English in RUNNER_WHY_TEXT.
 */
export type RunnerWhyCode = "needs_app" | "no_sandbox" | "disabled" | "stale" | "low_battery" | "thermal" | "crash_loop" | "other";
export function runnerWhy(reason: string | null | undefined): RunnerWhyCode | null {
  switch (reason) {
    case "offline": case "not_computer": case "revoked": case null: case undefined: case "": return null;
    case "no_pack": case "no_facts": return "needs_app";
    case "no_sandbox": return "no_sandbox";
    case "disabled": return "disabled";
    case "stale_facts": return "stale";
    case "low_battery": return "low_battery";
    case "thermal": return "thermal";
    case "crash_loop": return "crash_loop";
    default: return "other";
  }
}
export const RUNNER_WHY_TEXT: Record<RunnerWhyCode, string> = {
  needs_app: "Can't run Vixi: it needs the Vixi AI app.",
  no_sandbox: "Can't run Vixi: there is no sandbox on this computer.",
  disabled: "Can't run Vixi: switched off in its settings.",
  stale: "Can't run Vixi right now: its details are out of date.",
  low_battery: "Can't run Vixi right now: the battery is low.",
  thermal: "Can't run Vixi right now: it is too hot.",
  crash_loop: "Can't run Vixi right now: it kept stopping. It tries again soon.",
  other: "Can't run Vixi right now.",
};
