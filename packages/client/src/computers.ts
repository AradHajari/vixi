// Control room helpers shared by the phone, web and desktop apps: pairing-code parsing (QR / link / typed), how a
// computer's state reads in plain words, and the node-approval countdown. Pure; unit tested in computers.test.ts.
import { nodeApprovalProofString, type ComputerNode, type Device, type ComputerStatus, type NodeApproval, type NodeApprovalProof } from "@hermes/protocol";

/** Pairing codes are 8 characters from this alphabet, shown as XXXX-XXXX (no 0/1/I/O). */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_RE = new RegExp(`^[${CODE_ALPHABET}]{4}-?[${CODE_ALPHABET}]{4}$`);
/** Hosts a Mac's QR may use besides the app schemes. */
const PAIR_HOSTS = ["tavix.dev", "www.tavix.dev", "hermes.tavix.dev"];

/**
 * The live computer list plus the Macs that are paired (an account device row) but have not connected yet, shown
 * Offline. The server's computer limit counts those device rows, so the list must too, except control's own runtime
 * devices (`platformHeld`: a workflow's or a teammate's), which the server never counts. `devices === null` (the devices
 * call failed) leaves the list as it is.
 */
export function mergePairedComputers(nodes: ComputerNode[], devices: Device[] | null): ComputerNode[] {
  if (!devices) return nodes;
  const known = new Set(nodes.flatMap((n) => [n.id, n.node_id].filter((x): x is string => !!x)));
  const extra = devices
    .filter((d) => d.platform === "node" && !d.platformHeld && !d.revokedAt && !known.has(d.id))
    .map((d): ComputerNode => ({ id: d.id, name: d.name, os: d.os ?? "", online: false, last_seen: d.lastSeenAt, caps: ["terminal"], computer: true }));
  return extra.length ? [...nodes, ...extra] : nodes;
}

/** Normalises a typed or scanned code to `ABCD-2345`, or null when it is not one. */
export function normalizePairCode(raw: string): string | null {
  const t = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (!CODE_RE.test(t)) return null;
  const c = t.replace("-", "");
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}

/**
 * The pairing code in what the camera read: `hermes://pair?code=ABCD-2345` (what the Vixi AI apps draw),
 * `tavix://pair?code=…`, `https://tavix.dev/pair?code=…`, `https://tavix.dev/app/connections?pair=…` (the Windows and
 * Linux desktop app's QR), or the bare code. Anything else (a class QR, a stranger's URL, a look-alike host) is null, so
 * a scanned code can never send the user somewhere else. `extraHosts` adds the configured web host (staging).
 */
export function pairCodeFrom(data: string, extraHosts: string[] = []): string | null {
  const text = data.trim();
  const bare = normalizePairCode(text);
  if (bare) return bare;
  let u: URL;
  try { u = new URL(text); } catch { return null; }
  const scheme = u.protocol.replace(":", "");
  if (scheme === "hermes" || scheme === "tavix") {
    if (u.host !== "pair" && u.pathname.replace(/^\/+/, "") !== "pair") return null;
  } else if (scheme !== "https" || ![...PAIR_HOSTS, ...extraHosts].includes(u.hostname)) {
    return null;
  }
  const param = scheme !== "https" ? "code"
    : /^\/(app\/)?pair\/?$/.test(u.pathname) ? "code"
    : /^\/app\/connections\/?$/.test(u.pathname) ? "pair"
    : null;
  if (!param) return null;
  const code = u.searchParams.get(param);
  return code ? normalizePairCode(code) : null;
}

/** The link a Mac encodes in its QR code for a pairing code (the phone also accepts the bare code). */
export function pairLink(code: string): string {
  return `hermes://pair?code=${normalizePairCode(code) ?? code}`;
}

export type ControlTone = "ok" | "warn" | "bad" | "idle";
export type ControlCode = "offline" | "online" | "stopped" | "not_set_up" | "needs_permission" | "no_apps" | "ready" | "files_only";
export type ComputerPlatform = "mac" | "windows" | "linux" | "other";
export type ControlDetailCode = Exclude<ControlCode, "ready"> | "ready_asks" | "ready_auto";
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
/** The one sentence for a computer without screen control (same wording as the agent and the skills). */
export const filesOnlySentence = (n: Parameters<typeof platformOf>[0]): string => {
  const p = platformOf(n);
  return `This ${PLATFORM_NAME[p]} can run files and commands; screen control is not available on ${PLATFORM_SYSTEM[p]} yet.`;
};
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
  if (!supportsScreenControl(n)) return st("files_only", "idle", "Files and commands", filesOnlySentence(n));
  if (!s) return st("online", "idle", "Online", `${n.name} is connected. Update the Vixi AI app on it to control it from here.`);
  if (s.stopped) return st("stopped", "bad", "Stopped", "Control is stopped. Turn it back on in the Vixi AI app on the Mac.", missingPermissions(s));
  // A node paired with `vixi-node login` and no Vixi AI app (no app_version; an old app is told by its version) has no
  // screen control to set up and no app to open: it runs files and commands (#19, #37).
  if (!s.installed && !n.app_version && !desktopAppOutdated(n)) return st("files_only", "idle", "Files and commands", filesOnlySentence(n));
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
