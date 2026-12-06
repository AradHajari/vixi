// Status panel shared by the popup and the welcome/options page. No framework: a tiny h() helper.
import type { Request, Status } from "./types";
import { STATUS_KEY } from "./types";
import { STRINGS, type Tone, connectionView } from "./view";

const onLine = () => (typeof navigator === "undefined" ? true : navigator.onLine);

type Child = Node | string | null | undefined | false | Child[];

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k in el && typeof v !== "string") (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  const add = (c: Child) => {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c);
  };
  children.forEach(add);
  return el;
}

export async function send(req: Request): Promise<Status> {
  const r = (await chrome.runtime.sendMessage(req)) as Status | { error: string };
  if (r && "error" in r && !("phase" in r)) throw new Error(r.error);
  return r as Status;
}

export function host(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

// A tool call lasts a fraction of a second and the next one comes seconds later. The panel keeps saying "working", with Stop
// in the same place, until HOLD_MS after the last call (the in-page bar goes quiet after about the same time).
export const HOLD_MS = 8000;
let held: { activity: NonNullable<Status["activity"]>; until: number } | null = null;

/** The status as the panel shows it: the last activity stays for HOLD_MS unless Vixi was paused or the line dropped. */
export function withHeldActivity(s: Status, now = Date.now()): Status {
  if (s.activity) held = { activity: s.activity, until: now + HOLD_MS };
  else if (held && (s.paused || s.phase !== "online" || now >= held.until)) held = null;
  return !s.activity && held ? { ...s, activity: held.activity } : s;
}

/** Calls `render` with the current status and again whenever it changes. */
export function watchStatus(render: (s: Status) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const show = (s: Status) => {
    clearTimeout(timer);
    const shown = withHeldActivity(s);
    // Held past its end: draw again when the hold runs out.
    if (shown !== s && held) timer = setTimeout(() => show(s), held.until - Date.now() + 20);
    render(shown);
  };
  chrome.runtime.onMessage.addListener((m: { type?: string; status?: Status }) => {
    if (m?.type === "statusChanged" && m.status) show(m.status);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes[STATUS_KEY]?.newValue) show(changes[STATUS_KEY].newValue as Status);
  });
  void send({ type: "status" }).then(show, () => undefined);
}

const dot = (tone: Tone, live = false) => h("span", { class: `${tone === "neutral" ? "dot" : `dot dot-${tone}`}${live ? " dot-live" : ""}`, "aria-hidden": "true" });

// Static, trusted SVG paths only (never page or server text).
const ICONS: Record<string, string> = {
  check: '<path d="M3.5 8.5 6.5 11.5 12.5 4.5"/>',
  browser: '<rect x="2" y="3" width="12" height="10" rx="2"/><path d="M2 6h12"/>',
  key: '<circle cx="5.5" cy="10.5" r="2.5"/><path d="M7.3 8.7 13 3M11 5l1.5 1.5"/>',
  phone: '<rect x="4.5" y="1.5" width="7" height="13" rx="1.8"/><path d="M7.3 12.3h1.4"/>',
  pause: '<path d="M6 4v8M10 4v8"/>',
  cursor: '<path d="M4 2.5 12 8l-3.6.7L10.5 13l-1.6.8-2.1-4.3L4 12z"/>',
};

export function icon(name: string, cls = ""): HTMLElement {
  const el = document.createElement("span");
  el.className = cls;
  el.setAttribute("aria-hidden", "true");
  el.innerHTML = `<svg viewBox="0 0 16 16" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="${name === "check" ? 2 : 1.5}" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] ?? ICONS.browser}</svg>`;
  return el;
}

/** Vixi the mascot, the whole figure (never cropped, never used as the logo). Decorative. */
export function vixi(pose: string, size: number, float = false): HTMLImageElement {
  return h("img", { class: `vixi${float ? " vixi-float" : ""}`, src: `assets/vixi-${pose}.webp`, alt: "", "aria-hidden": "true", width: size, height: size, draggable: "false" });
}

/** One row of a grouped list: icon tile, title + optional detail, then whatever sits at the end. */
function row(glyph: string, title: Child, detail: Child, tail: Child, attrs: Record<string, unknown> = {}): HTMLElement {
  return h("div", { class: "group-row", ...attrs }, h("span", { class: "tile" }, icon(glyph)),
    h("span", { class: "group-text" }, h("span", { class: "group-title truncate" }, title), detail ? h("span", { class: "group-detail" }, detail) : null), tail);
}

/** The state beside the logo: a dot and a few words; the one-line next step is its tooltip. */
export function statusLine(s: Status): HTMLElement {
  const v = connectionView(s, onLine());
  // `id="state"` once the browser is paired (the e2e tests read it); the signed-out and pairing lines have none.
  const paired = v.state !== "signedout" && v.state !== "pairing";
  return h("p", { class: "status-line", id: paired ? "state" : undefined, title: v.next || undefined }, dot(v.tone, v.state === "working"), v.line);
}

/** The popup header: the logo stays, the state beside it follows the connection. */
export function renderHeader(root: HTMLElement, s: Status) {
  root.querySelector(".status-line")?.replaceWith(statusLine(s));
}

// Until the first key press the keyboard's place is not drawn: the popup opens with its main action ready for Enter,
// without a focus ring nobody asked for.
let quiet = true;
if (typeof document !== "undefined") {
  document.addEventListener("keydown", () => {
    quiet = false;
    document.querySelector(".focus-quiet")?.classList.remove("focus-quiet");
  }, { once: true });
}

// Panels that are asking "Disconnect this browser?": the question has to outlive the rebuild every status change causes.
const asking = new WeakSet<HTMLElement>();
let countdown: ReturnType<typeof setInterval> | undefined;
const mmss = (ms: number) => {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
};

/**
 * Renders the status panel into `root`. Element ids are what the e2e tests and the options page rely on.
 * `compact` is the options page: no mascot, and the state badge sits in the row (the popup shows it in its header).
 * `focus`: the id that takes the keyboard after this render.
 */
export function renderStatus(root: HTMLElement, s: Status, opts: { compact?: boolean; focus?: string } = {}) {
  // Off with a spinner while its request runs, so every press shows at once.
  const busy = (btn: HTMLButtonElement, fn: () => Promise<unknown>) => async () => {
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    try {
      await fn();
    } finally {
      btn.disabled = false;
      btn.removeAttribute("aria-busy");
    }
  };
  const again = (focus: string) => renderStatus(root, s, { compact: opts.compact, focus });
  // A status change rebuilds the panel (every second step while Vixi works): remember where the keyboard was.
  const first = !root.hasChildNodes();
  const had = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement.id : "";
  clearInterval(countdown);
  const nodes: Node[] = [];
  if (s.phase === "unpaired" || s.phase === "revoked") {
    asking.delete(root);
    const v = connectionView(s, onLine());
    // Our own sentences (code expired, already used) are shown as they are; a failure of the network or the server is phrased here.
    const why = s.error && s.reason ? connectionView({ ...s, phase: "offline" }, onLine()).next : s.phase === "revoked" ? v.next : s.error;
    if (why) nodes.push(h("p", { class: `notice${s.phase === "revoked" ? "" : " notice-danger"} vx-rise`, id: "notice", role: "alert" }, why));
    const btn = h("button", { class: `btn btn-primary${opts.compact ? "" : " btn-lg btn-block"}`, id: "connect", type: "button", title: STRINGS.signedoutNext, "data-main": true }, "Connect");
    btn.addEventListener("click", busy(btn, () => send({ type: "connect" })));
    if (opts.compact) {
      nodes.push(h("div", { class: "group" }, row("browser", STRINGS.signedoutLine, `Server: ${host(s.server)}`, btn)));
    } else {
      nodes.push(h("div", { class: `hero${first ? " vx-rise" : ""}` }, vixi("devices", 96, true), h("h2", { class: "hero-title" }, "Let Vixi use this browser"),
        h("p", {}, "Vixi works in your Chrome tabs, with your logins.")));
      nodes.push(btn);
      nodes.push(h("p", { class: "caption center" }, `Server: ${host(s.server)}`));
    }
  } else if (s.phase === "pairing" && s.pairing) {
    asking.delete(root);
    const p = s.pairing;
    const copy = h("button", { class: "btn btn-ghost btn-sm", id: "copy-code", type: "button" }, "Copy");
    copy.addEventListener("click", () => void navigator.clipboard.writeText(p.code).then(() => { copy.textContent = "Copied"; }, () => undefined));
    nodes.push(h("div", {}, h("div", { class: "row label-row" }, h("p", { class: "label" }, "Your code"), copy), h("div", { class: `code${had ? "" : " vx-pop"}`, id: "pair-code" }, p.code)));
    // The code does not last: say for how long, counting down.
    const left = h("span", { id: "pair-expires" }, mmss(p.expiresAt - Date.now()));
    countdown = setInterval(() => { left.textContent = mmss(p.expiresAt - Date.now()); }, 1000);
    nodes.push(h("div", { class: "group" },
      row("browser", ["Opened ", h("a", { class: "link", href: p.url, target: "_blank", rel: "noopener" }, host(p.url))], null, icon("check", "check")),
      row("key", "Waiting for approval…", ["Code expires in ", left], h("span", { class: "spinner", role: "img", "aria-label": "Working" })),
      row("phone", "Or approve on your phone", "Vixi AI, then Connections, then Chrome", null)));
    const cancel = h("button", { class: "btn btn-secondary grow", id: "cancel", type: "button" }, "Cancel");
    cancel.addEventListener("click", busy(cancel, () => send({ type: "cancelPairing" })));
    const reopen = h("button", { class: "btn btn-primary grow", id: "reopen", type: "button", "data-main": true }, "Open again");
    reopen.addEventListener("click", () => void chrome.tabs.create({ url: p.url }));
    nodes.push(h("div", { class: "row" }, cancel, reopen));
  } else {
    const v = connectionView(s, onLine());
    const st = { text: v.line, tone: v.tone };
    const toggle = h("input", { type: "checkbox", id: "pause", checked: s.paused }) as HTMLInputElement;
    toggle.addEventListener("change", () => void send({ type: "setPaused", paused: toggle.checked }));
    // While Vixi works, Stop sits on the line that says what it is doing: one press pauses this browser (the switch below shows it).
    const stop = s.activity ? h("button", { class: "btn btn-danger btn-sm", id: "stop", type: "button" }, "Stop") : null;
    stop?.addEventListener("click", busy(stop, () => send({ type: "setPaused", paused: true })));
    const tab = s.activity ? s.activity.tabTitle || s.activity.tool.replace(/^browser\./, "") : "";
    nodes.push(h("div", { class: "group" },
      h("div", { class: "group-row" }, h("span", { class: "tile" }, icon("browser")),
        h("span", { class: "group-text" }, h("strong", { class: "group-title truncate", id: opts.compact ? undefined : "device-name", title: s.deviceName }, s.deviceName), h("span", { class: "group-detail truncate", title: s.server }, host(s.server))),
        opts.compact ? h("span", { class: `badge${st.tone === "neutral" ? "" : ` badge-${st.tone}`}`, id: "state" }, dot(st.tone, v.state === "working"), st.text) : null),
      s.activity ? row("cursor", ["Using ", h("strong", {}, tab)], null, stop, { id: "activity", title: `Vixi is using ${tab}` }) : null,
      h("div", { class: "group-row" }, h("span", { class: "tile" }, icon("pause")),
        h("label", { class: "group-text", for: "pause" }, h("span", { class: "group-title" }, "Pause Vixi"),
          h("span", { class: "group-detail" }, s.paused ? STRINGS.pausedNext : "Stops Vixi in this browser.")),
        h("label", { class: "switch" }, toggle, h("span", {})))));
    // Words under the block only when there is something to do: offline says why, asleep says how to wake it.
    if (v.state === "offline") nodes.push(h("p", { class: "notice", id: "next-step", role: "status" }, h("strong", {}, v.title), ". ", v.next));
    else if (v.state === "waiting") nodes.push(h("p", { class: "caption", id: "next-step" }, v.next));
    if (asking.has(root)) {
      // Asked in place (never a native browser dialog). Cancel has the keyboard, so Enter cannot disconnect by accident.
      const cancel = h("button", { class: "btn btn-secondary grow", id: "disconnect-cancel", type: "button" }, "Cancel");
      cancel.addEventListener("click", () => { asking.delete(root); again("disconnect"); });
      const yes = h("button", { class: "btn btn-danger grow", id: "disconnect-yes", type: "button" }, "Disconnect");
      yes.addEventListener("click", busy(yes, () => send({ type: "disconnect" })));
      const box = h("div", { class: `confirm${opts.focus === "disconnect-cancel" ? " vx-rise" : ""}`, id: "disconnect-confirm", role: "group", "aria-label": "Disconnect this browser?" },
        h("p", {}, h("strong", {}, "Disconnect this browser?"), " You can connect it again any time."), h("div", { class: "row" }, cancel, yes));
      box.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); cancel.click(); } });
      nodes.push(box);
    } else {
      // One main action, the one that helps now: Resume when paused, Reconnect when offline, otherwise the app. The rest are
      // small capsules under it (Disconnect apart, at the end).
      const sm = opts.compact ? "" : " btn-sm";
      const main = `btn btn-primary${opts.compact ? "" : " grow"}`;
      const side = `btn btn-secondary${sm}`;
      const resume = s.paused ? h("button", { class: main, id: "resume", type: "button", "data-main": true }, "Resume") : null;
      resume?.addEventListener("click", busy(resume, () => send({ type: "setPaused", paused: false })));
      // Offline: retries run by themselves with a growing pause; "Reconnect" tries right now.
      const fix = v.state === "offline";
      const reconnect = s.phase === "offline" ? h("button", { class: fix ? main : side, id: "reconnect", type: "button", "data-main": fix }, "Reconnect") : null;
      reconnect?.addEventListener("click", busy(reconnect, () => send({ type: "reconnect" })));
      const appUrl = s.appUrl;
      const lead = !resume && !fix;
      const open = appUrl && !opts.compact ? h("button", { class: lead ? main : side, id: "open-app", type: "button", "data-main": lead }, "Open Vixi AI") : null;
      open?.addEventListener("click", () => void chrome.tabs.create({ url: appUrl! }));
      // "Test connection": is the line to Vixi alive right now? (it reconnects first when it is not)
      const test = !opts.compact && !s.paused ? h("button", { class: side, id: "test", type: "button" }, "Test connection") : null;
      // The result comes back in the status (every render starts from it), shown for 15 s.
      if (test && s.lastTest && Date.now() - s.lastTest.at < 15_000) test.textContent = s.lastTest.ok ? STRINGS.testOk : STRINGS.testFailed;
      test?.addEventListener("click", busy(test, () => send({ type: "testConnection" })));
      const disc = h("button", { class: `btn btn-danger-outline${sm}`, id: "disconnect", type: "button" }, "Disconnect");
      disc.addEventListener("click", () => { asking.add(root); again("disconnect-cancel"); });
      nodes.push(h("div", { class: "row actions" }, resume, fix ? reconnect : null, open, fix ? null : reconnect, test, disc));
    }
  }
  root.replaceChildren(...nodes);
  // The keyboard goes where this render was told to put it, else stays where it was; when that control is gone (Stop became
  // Resume), and when the popup opens, it goes to the main action.
  const find = (id: string | undefined) => (id ? root.querySelector<HTMLElement>(`#${id}`) : null);
  const target = find(opts.focus) ?? find(had) ?? (had || (first && !opts.compact) ? root.querySelector<HTMLElement>("[data-main]") : null);
  if (quiet) target?.classList.add("focus-quiet");
  target?.focus();
}
