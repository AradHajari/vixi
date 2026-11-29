// "Activity today", account part: turns the account audit trail (GET /v1/audit) into plain-language rows. Sign-ins and
// device changes name the device (control resolves it; ids never reach the page) and flag "This device" / "New device",
// so a stranger's sign-in stands out. What Vixi did in chats is the other half of the page (activity-today.ts).
// Pure (no DOM, no React). Unit tested in activity-log.test.ts. Copy goes through uiText (English fallback; app.lib.activity).
import { uiText } from "./ui-text";

/** The device an entry is about, as control resolves it (GET /v1/audit). */
export interface AuditDevice { name: string; platform: string; os?: string | null; current: boolean; signedOut: boolean }
/** What the control service returns per entry (extra fields are ignored). */
export interface AuditRow {
  id?: string | number; at: string; action: string; actor?: string; target?: string | null;
  meta?: Record<string, unknown> | null;
  device?: AuditDevice | null;
  /** The device that did it, when it is not the subject ("Signed out Safari on iOS from this device"). */
  by?: { name: string; current: boolean } | null;
}

export type ActivityArea = "connections" | "logins" | "payments" | "devices" | "signins" | "plan" | "vixi" | "other";
export interface ActivityItem {
  key: string; at: number; area: ActivityArea; text: string; byTuti: boolean;
  /** Extra subtitle parts, already translated ("with Google", "Signed out since"). */
  sub?: string[];
  flag?: "this" | "new";
  /** A new device that is still signed in: offer "Not you? Sign it out". */
  checkDevices?: boolean;
  /** A wake, sleep or runner move (these get collapsed when they come in a row). */
  churn?: "wake" | "sleep" | "runner";
  /** How many rows a collapsed "Woke and slept" row stands for. */
  collapsed?: number;
}

export const AREA_LABEL: Record<ActivityArea, string> = {
  connections: "Connected apps", logins: "Saved logins and keys", payments: "Payments", devices: "Devices and computers",
  signins: "Sign-ins", plan: "Plan and billing", vixi: "Your Vixi", other: "Other account activity",
};
export const AREA_ORDER: ActivityArea[] = ["payments", "logins", "connections", "devices", "signins", "plan", "vixi", "other"];

/** Known actions → area + sentence. Anything else is shown in a generic, honest form (never hidden, never invented). */
// [pattern, area, key, English]; {t} = the target (or "an app"), {for} = " for <target>" (or nothing).
const KNOWN: Array<[RegExp, ActivityArea, string, string]> = [
  [/^connection\.connect$/, "connections", "connect", "Connected {t}"],
  [/^connection\.disconnect$/, "connections", "disconnect", "Disconnected {t}"],
  [/^credential_request\.create$/, "logins", "credentialAsked", "Asked you for a login or key{for}"],
  [/^credential_request\.fulfil$/, "logins", "credentialGave", "You gave a login or key{for}"],
  [/^credential_request\.decline$/, "logins", "credentialDeclined", "You declined a login or key request{for}"],
  [/^vault\./, "logins", "vault", "Changed your saved logins"],
  [/^payment\./, "payments", "payment", "Payment activity"],
  [/^browser\.pair$/, "devices", "browserPair", "Paired a browser"],
  [/^node\./, "devices", "node", "Computer activity"],
  [/^auth\./, "signins", "auth", "Sign-in activity"],
  [/provision/i, "vixi", "provision", "Created your Vixi"],
  [/instance.{0,3}status\W*(running|awake|ready)|(^|\W)wake/i, "vixi", "woke", "Your Vixi woke up"],
  [/instance.{0,3}status\W*(sleep|stopp|idle|paus)|(^|\W)sleep/i, "vixi", "slept", "Your Vixi went to sleep"],
  [/^instance\b/i, "vixi", "instance", "Your Vixi changed state"],
  [/^billing\.subscribe/, "plan", "planStart", "Started a plan"],
  [/^billing\.cancel$/, "plan", "planCancel", "Cancelled your plan"],
  [/^billing\.resume$/, "plan", "planResume", "Resumed your plan"],
  [/^billing\.change$/, "plan", "planChange", "Changed your plan"],
  [/^billing\.payment_method$/, "plan", "planCard", "Changed the card on your plan"],
  [/^billing\.retry$/, "plan", "planRetry", "Tried your plan payment again"],
  [/^billing\.lapsed$/, "plan", "planLapsed", "Your plan ended because the payment didn’t go through"],
  [/^billing\.trial_will_end$/, "plan", "planTrialEnding", "Your free trial ends soon"],
  [/^billing\.store_subscription$/, "plan", "planStore", "Your App Store or Google Play plan changed"],
  [/^billing\.(subscription|plan_applied)$/, "plan", "planUpdated", "Your plan was updated"],
  [/^billing\./, "plan", "plan", "Plan and billing activity"],
];

const areaOfPrefix = (action: string): ActivityArea =>
  /^(payment|mandate)/.test(action) ? "payments" : /^(vault|credential)/.test(action) ? "logins" : /^connection/.test(action) ? "connections"
  : /^(device|node|browser)/.test(action) ? "devices" : /^instance|provision/i.test(action) ? "vixi" : /^auth/.test(action) ? "signins" : /^billing/.test(action) ? "plan" : "other";

function humanize(action: string): string {
  // "payment.refund" → "Payment refund"; free text (spaces, an email) keeps its dots and "=".
  const t = (/\s|@/.test(action) ? action : action.replace(/[._=]+/g, " ")).trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : uiText("activity.account", "Account activity");
}

/** Device names are free text (up to 80 characters at sign-in): drop control and bidi characters before showing one. */
/** True when a name carries a control or bidi/zero-width character: invisible, so the person cannot see what to remove. */
export const hasHiddenChars = (name: string) => /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(name);
export const cleanName = (name: string) => name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim().slice(0, 80);

const METHOD: Record<string, string> = { password: "password", password_signup: "password", magic_link: "magic_link", google: "google", sso_oidc: "sso", sso_saml: "sso" };
const METHOD_EN: Record<string, string> = { password: "with your password", magic_link: "with an emailed code", google: "with Google", sso: "with your work account" };

type Described = { area: ActivityArea; text: string; sub?: string[]; flag?: "this" | "new"; checkDevices?: boolean };

/** Rows whose subject is a device: named when control resolved it, the anonymous sentence otherwise (never an id). */
function describeDeviceRow(r: AuditRow): Described | null {
  const dev = r.device && cleanName(r.device.name) ? r.device : null;
  const device = dev ? cleanName(dev.name) : "";
  const meta = r.meta && typeof r.meta === "object" ? r.meta : {};
  const signIn = (area: ActivityArea, text: string): Described => {
    const sub: string[] = [];
    const m = typeof meta.method === "string" ? METHOD[meta.method] : undefined;
    if (m) sub.push(uiText(`activity.method.${m}`, METHOD_EN[m]!));
    if (dev?.signedOut) sub.push(uiText("activity.deviceGone", "Signed out since"));
    const flag = dev?.current ? "this" : meta.newDevice === true ? "new" : undefined;
    return { area, text, sub, ...(flag ? { flag } : {}), ...(flag === "new" && dev && !dev.signedOut ? { checkDevices: true } : {}) };
  };
  switch (r.action) {
    case "auth.login":
      return signIn("signins", dev ? uiText("activity.loginOn", "Signed in on {device}", { device }) : uiText("activity.login", "Signed in"));
    case "user.signup":
      return signIn("signins", uiText("activity.signup", "Created your account"));
    case "auth.logout":
      return { area: "signins", text: dev ? uiText("activity.logoutOn", "Signed out on {device}", { device }) : uiText("activity.logout", "Signed out") };
    case "device.revoke": {
      const safety = meta.reason === "refresh_token_reuse";
      const text = safety
        ? dev ? uiText("activity.deviceRevokeSafety", "Signed out {device} to keep your account safe", { device }) : uiText("activity.deviceRevokeSafetyAnon", "Signed out a device to keep your account safe")
        : dev ? uiText("activity.deviceRevokeNamed", "Signed out {device}", { device }) : uiText("activity.deviceRevoke", "Signed out a device");
      const by = r.by && cleanName(r.by.name) ? r.by : null;
      const sub = by ? [by.current ? uiText("activity.byThis", "from this device") : uiText("activity.byDevice", "from {device}", { device: cleanName(by.name) })] : [];
      return { area: "devices", text, sub };
    }
    case "device.rename": {
      const name = typeof meta.name === "string" ? cleanName(meta.name) : "";
      return { area: "devices", text: name ? uiText("activity.deviceRename", "Renamed a device to {name}", { name }) : uiText("activity.deviceRenameAnon", "Renamed a device") };
    }
    case "node.pair":
    case "browser.pair": {
      // meta: { name, os, requesterIp } (services/control routes/account.ts): name the device and where the code came from.
      const browser = r.action === "browser.pair";
      const name = dev ? device : typeof meta.name === "string" ? cleanName(meta.name) : "";
      const text = browser
        ? name ? uiText("activity.browserPairNamed", "Connected the browser {name}", { name }) : uiText("activity.browserPair", "Paired a browser")
        : name ? uiText("activity.nodePairNamed", "Connected the computer {name}", { name }) : uiText("activity.nodePair", "Connected a computer");
      const ip = typeof meta.requesterIp === "string" && meta.requesterIp ? meta.requesterIp.slice(0, 64) : "";
      return { area: "devices", text, sub: ip ? [uiText("activity.requestedFrom", "requested from {ip}", { ip })] : [] };
    }
    case "runner.device": {
      // Vixi now runs on one of your computers (services/control orchestrator: actor = that device).
      const name = dev ? device : r.by && cleanName(r.by.name) ? cleanName(r.by.name) : "";
      return { area: "vixi", text: name ? uiText("activity.runnerDevice", "Vixi moved to {device}", { device: name }) : uiText("activity.runnerDeviceAnon", "Vixi moved to your computer") };
    }
    case "runner.cloud":
      return { area: "vixi", text: uiText("activity.runnerCloud", "Vixi moved back to the cloud") };
    case "settings.update":
      return { area: "other", text: uiText("activity.settingsUpdate", "Changed settings") };
    case "device.push_token":
      return { area: "devices", text: dev ? uiText("activity.devicePushNamed", "{device} can now get notifications", { device }) : uiText("activity.devicePush", "A phone registered for notifications") };
    default:
      return null;
  }
}

export function describeAudit(r: AuditRow): Described {
  const named = describeDeviceRow(r);
  if (named) return named;
  // Raw ids are never shown: a uuid-looking target reads as the anonymous sentence.
  const target = r.target && !/^[0-9a-f-]{16,}$/i.test(r.target) ? r.target : null;
  for (const [re, area, key, tpl] of KNOWN) {
    if (re.test(r.action)) {
      // Targets are spliced into a whole translated sentence (never concatenated): the "-For"/"-Anon" variants carry them.
      if (tpl.includes("{for}")) return { area, text: target ? uiText(`activity.${key}For`, tpl.replace("{for}", " for {target}"), { target }) : uiText(`activity.${key}`, tpl.replace("{for}", "")) };
      if (tpl.includes("{t}")) return { area, text: target ? uiText(`activity.${key}`, tpl.replace("{t}", "{target}"), { target }) : uiText(`activity.${key}Anon`, tpl.replace("{t}", "an app")) };
      return { area, text: uiText(`activity.${key}`, tpl) };
    }
  }
  return { area: areaOfPrefix(r.action), text: humanize(r.action) };
}

/** Start of the local day containing `now`. */
export const startOfDay = (now: number) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** Every entry the trail returned from `from` on, newest first. Rows with a bad date or no action are dropped. */
export function activityTrail(rows: unknown, now = Date.now(), from = 0): ActivityItem[] {
  if (!Array.isArray(rows)) return [];
  const out: ActivityItem[] = [];
  rows.forEach((raw, i) => {
    const r = raw as Partial<AuditRow> | null;
    if (!r || typeof r.action !== "string" || typeof r.at !== "string") return;
    const at = Date.parse(r.at);
    if (!Number.isFinite(at) || at < from || at > now + 60_000) return;
    const d = describeAudit(r as AuditRow);
    const churn = /^runner\./.test(r.action) ? "runner" as const : /^instance\b|(^|\W)(wake|sleep)/i.test(r.action) && d.area === "vixi" ? (/sleep|stopp|idle|paus/i.test(r.action) ? "sleep" as const : /wake|running|awake|ready/i.test(r.action) ? "wake" as const : "runner" as const) : undefined;
    out.push({ ...d, key: r.id != null ? String(r.id) : `${r.at}-${i}`, at, byTuti: typeof r.actor === "string" && /agent|hermes|tuti|instance/i.test(r.actor), ...(churn ? { churn } : {}) });
  });
  return collapseChurn(out.sort((a, b) => b.at - a.at));
}

/**
 * Wake, sleep and runner moves come in floods (every idle timeout): a run of two or more in a row on the same day is one
 * row, "Woke and slept N times" (N = the wakes or sleeps in it, whichever is more), at the newest one's time (QA #34).
 */
export function collapseChurn(items: ActivityItem[]): ActivityItem[] {
  const out: ActivityItem[] = [];
  for (let i = 0; i < items.length;) {
    const first = items[i]!;
    let j = i + 1;
    if (first.churn) while (j < items.length && items[j]!.churn && startOfDay(items[j]!.at) === startOfDay(first.at)) j++;
    if (j - i < 2) { out.push(first); i = j; continue; }
    const run = items.slice(i, j);
    const wakes = run.filter((x) => x.churn === "wake").length, sleeps = run.filter((x) => x.churn === "sleep").length;
    // Runner moves alone are not "woke and slept": they keep their own rows.
    if (!wakes && !sleeps) { out.push(...run); i = j; continue; }
    const count = Math.max(wakes, sleeps);
    out.push({ key: `churn-${first.key}`, at: first.at, area: "vixi", byTuti: false, churn: "runner", collapsed: run.length,
      text: uiText("activity.wokeAndSlept", "Woke and slept {count, plural, one {# time} other {# times}}", { count }) });
    i = j;
  }
  return out;
}

/** Today's entries (local day), newest first. */
export function activityToday(rows: unknown, now = Date.now()): ActivityItem[] {
  return activityTrail(rows, now, startOfDay(now));
}

/** Entries bucketed by local day (key = that day's midnight), newest day first; order inside a day is kept. */
export function groupByDay<T extends { at: number }>(items: T[]): Array<{ day: number; items: T[] }> {
  const days = new Map<number, T[]>();
  for (const i of items) { const d = startOfDay(i.at); days.set(d, [...(days.get(d) ?? []), i]); }
  return [...days.entries()].sort((a, b) => b[0] - a[0]).map(([day, list]) => ({ day, items: list }));
}

export function groupByArea(items: ActivityItem[]): Array<{ area: ActivityArea; label: string; items: ActivityItem[] }> {
  return AREA_ORDER.map((area) => ({ area, label: uiText(`activity.areas.${area}`, AREA_LABEL[area]), items: items.filter((i) => i.area === area) })).filter((g) => g.items.length);
}
