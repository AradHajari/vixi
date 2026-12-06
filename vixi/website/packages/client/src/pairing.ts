// Pairing a computer or browser extension, shared by the web, desktop and phone apps: reading a typed or scanned code,
// the link a desktop QR encodes, the facts an approve screen shows, and approve-with-confirm (including "replace a
// computer" when the plan is full and "Not now" that tells the requester at once). Pure; unit tested in pairing.test.ts.
import type { PairInfo } from "@hermes/protocol";
import { HermesApiError } from "./types";

/** The letters control draws codes from (no 0/1/I/O). */
export const PAIR_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** What control accepts (routes/account.ts PairCode): A-Z and 2-9, with or without the dash. A typed I or O passes so the
 *  server answers "not found" instead of the field silently refusing the letter. */
const CODE_RE = /^[A-Z2-9]{4}-?[A-Z2-9]{4}$/;
/** Hosts a desktop QR may use besides the app schemes. */
const PAIR_HOSTS = ["tavix.dev", "www.tavix.dev", "hermes.tavix.dev"];

/** The one place people type a code shown by a computer or extension. Every surface says this path. */
export const PAIR_WHERE = "Devices › Add a computer";
/** The web page a pairing link opens (and where codes are typed). */
export const PAIR_PATH = "/app/devices";

/** Normalises a typed or scanned code to `ABCD-2345`, or null when it is not one. */
export function normalizePairCode(raw: string): string | null {
  const t = raw.trim().toUpperCase().replace(/[\s‐-―]+/g, (m) => (/\s/.test(m) ? "" : "-"));
  if (!CODE_RE.test(t)) return null;
  const c = t.replace("-", "");
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}

/**
 * The pairing code in what the camera read or the person pasted: `hermes://pair?code=ABCD-2345`, `tavix://pair?code=…`,
 * `https://tavix.dev/pair?code=…`, `https://tavix.dev/app/devices?pair=…` (the desktop QR), the older
 * `/app/connections?pair=…`, or the bare code. Anything else (a class QR, a stranger's URL, a look-alike host) is null, so
 * a scanned code can never send the person somewhere else. `extraHosts` adds the configured web host (staging).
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
    : /^\/app\/(connections|devices)\/?$/.test(u.pathname) ? "pair"
    : null;
  if (!param) return null;
  const code = u.searchParams.get(param);
  return code ? normalizePairCode(code) : null;
}

/** The link a desktop QR encodes: opens Devices on the web (or the phone app through its universal link) with the code. */
export function pairWebLink(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, "")}${PAIR_PATH}?pair=${encodeURIComponent(normalizePairCode(code) ?? code)}`;
}

/** "a•••@d.com": enough for the person to recognise their account, not enough to read it off a shared screen. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "•••";
  return `${email[0]}•••${email.slice(at)}`;
}

/** What an approve screen shows: the device's name and OS, whether it is a computer or browser, and where it asked from. */
export interface PairFacts { name: string; os: string; kind: "computer" | "browser"; from: string }
/** The app's own words for the Vixi helpers that ask to pair (default English). */
export interface PairWords { app: string; cli: string }
export const PAIR_WORDS: PairWords = { app: "Vixi AI app", cli: "Vixi command line" };
export function pairFacts(info: Pick<PairInfo, "name" | "os" | "platform" | "requester">, words: PairWords = PAIR_WORDS): PairFacts {
  const kind = info.platform === "browser" ? "browser" : "computer";
  return { name: info.name, os: kind === "computer" ? friendlyOs(info.os) : info.os, kind, from: requesterText(info.requester, words) };
}

/**
 * The OS a computer reported (`vixi-node`: "macos 27.2.1 arm64", "windows 10.0.22631 AMD64", "linux 6.8.0-45 x86_64")
 * as people say it: "macOS 27.2", "Windows 11", "Linux". Anything else is returned as it came.
 */
export function friendlyOs(os: string | null | undefined): string {
  const s = (os ?? "").trim();
  const mac = /^(?:macos|darwin|mac ?os(?: x)?)\b\s*(\d+(?:\.\d+)?)?/i.exec(s);
  if (mac) return mac[1] && /^mac/i.test(s) ? `macOS ${mac[1]}` : "macOS";
  const win = /^win(?:dows|32)?\b\s*(\d+)?(?:\.\d+\.(\d+))?/i.exec(s);
  if (win) {
    const build = win[2] ? Number(win[2]) : null;
    if (build != null) return build >= 22000 ? "Windows 11" : "Windows 10";
    return win[1] ? `Windows ${win[1]}` : "Windows";
  }
  if (/^linux\b/i.test(s)) return "Linux";
  return s;
}

/** "203.0.113.9 · Chrome on macOS": the requesting address and a short app/browser name, or "" when the server did not say. */
export function requesterText(r: PairInfo["requester"], words: PairWords = PAIR_WORDS): string {
  const ip = typeof r?.ip === "string" ? r.ip.trim().slice(0, 64) : "";
  const agent = typeof r?.agent === "string" ? shortAgent(r.agent, words) : "";
  return [ip, agent].filter(Boolean).join(" · ");
}

function shortAgent(ua: string, words: PairWords): string {
  const s = ua.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  // The Vixi helper (vixi-node): newer ones say whether the Vixi AI app runs them ("vixi-app/…") or the command line
  // ("vixi-cli/…"); an older one only says "hermes-node", which is almost always the app. Never the internal name.
  if (/^vixi-cli\b/i.test(s)) return words.cli;
  if (/^(vixi-app|hermes-node|vixi-node)\b/i.test(s)) return words.app;
  // Control already sends a coarse "Chrome on macOS" (routes/account.ts coarseAgent): keep it whole. Raw UAs carry "/".
  if (!s.includes("/")) return s.slice(0, 48);
  const known = /(Vixi[ A-Za-z]*\/[\d.]+|Edg\/[\d]+|Firefox\/[\d]+|Chrome\/[\d]+|Version\/[\d.]+ Safari)/.exec(s)?.[1];
  const name = known ? known.replace("Edg/", "Edge ").replace("Version/", "Safari ").replace(/ Safari$/, "").replace("/", " ") : s.split(/[\s(]/)[0] ?? "";
  return name.slice(0, 48);
}

/**
 * The server did not take the typed or scanned code (control answers 404 "Code not found or expired" for an unknown,
 * used or expired code, 400 for one that is not a code at all). UIs show their own translated "That code didn't work"
 * instead of the server's English sentence.
 */
export function isPairCodeRejected(e: unknown): boolean {
  if (!(e instanceof HermesApiError)) return false;
  return e.status === 404 || e.code === "not_found" || (e.status === 400 && (e.code === "invalid" || e.code === "invalid_request"));
}

export interface PairingClient {
  pairInfo(code: string): Promise<PairInfo>;
  approveNode(code: string): Promise<{ deviceId: string; name: string }>;
  denyPairing?(code: string): Promise<unknown>;
  revokeDevice?(id: string): Promise<unknown>;
}

export type PairOutcome =
  | { status: "approved"; name: string; deviceId: string }
  /** The person said no ("Not now"): the requesting device was told at once (best effort). */
  | { status: "declined" }
  /** The plan blocks one more computer: offer Upgrade, or Replace one of `computers` (approvePairing with `replace`). */
  | { status: "limit"; message: string; info: PairInfo };

/**
 * Look the code up, name the device and ask before approving (a code read out by someone else must never pair their
 * computer blind). `ask` gets the facts and resolves true for Allow. When the plan is full the answer is `limit`
 * instead of a question; pass `replace` (an old computer's device id, chosen by the person) to remove that one first and
 * then approve. `confirmed: true` skips the question (the caller already asked, e.g. on the limit screen).
 */
export async function approvePairing(
  client: PairingClient,
  code: string,
  opts: { ask?: (facts: PairFacts, info: PairInfo) => boolean | Promise<boolean>; replace?: string; confirmed?: boolean } = {},
): Promise<PairOutcome> {
  const info = await client.pairInfo(code);
  if (info.limit && !opts.replace) return { status: "limit", message: info.limit.message, info };
  if (!opts.confirmed && opts.ask && !(await opts.ask(pairFacts(info), info))) {
    await client.denyPairing?.(code).catch(() => undefined);
    return { status: "declined" };
  }
  if (opts.replace) {
    if (!client.revokeDevice) throw new Error("revokeDevice is required to replace a computer");
    await client.revokeDevice(opts.replace);
  }
  try {
    const r = await client.approveNode(code);
    return { status: "approved", name: r.name, deviceId: r.deviceId };
  } catch (e) {
    // The plan check raced (another computer was paired meanwhile): same answer as the pre-check.
    if (e instanceof HermesApiError && e.code === "upgrade_required") return { status: "limit", message: e.message, info };
    throw e;
  }
}
