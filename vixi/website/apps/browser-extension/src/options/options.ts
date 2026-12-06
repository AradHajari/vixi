import { discoverServer, parseServerAddress, ServerError, type DiscoveredServer } from "../../../../packages/client/src/server";
import { DEFAULT_SETTINGS, SERVER_ERRORS, SERVERS, type ServerChoice, type Settings, defaultDeviceName, serverChoices } from "../background/config";
import { SETTINGS_KEY, type Status } from "../shared/types";
import { host, renderStatus, send, watchStatus } from "../shared/ui";
import { connectionView } from "../shared/view";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const welcome = new URLSearchParams(location.search).has("welcome");
if (welcome) document.body.classList.add("welcome");
$("prod-host").textContent = host(SERVERS.production);
$("staging-host").textContent = host(SERVERS.staging);

const statusRoot = $("status");
// The welcome card follows the connection: what to do, then what happened and where to go next.
function greet(s: Status) {
  const v = connectionView(s);
  const [title, text] = v.state === "signedout" ? ["Welcome", "Connect this browser, approve it in Vixi AI, then ask Vixi to use it."]
    : v.state === "pairing" ? ["Almost there", "Approve this browser in the Vixi AI tab that opened."]
    : v.state === "connected" || v.state === "working" ? ["You're connected", "Ask Vixi to do something in your browser."]
    : [v.title, v.next];
  $("welcome-title").textContent = title;
  $("welcome-text").textContent = text;
  const open = $<HTMLAnchorElement>("welcome-open");
  open.hidden = v.state === "signedout" || v.state === "pairing" || !s.appUrl;
  if (s.appUrl) open.href = s.appUrl;
}

// First install: Connect has the keyboard, so Enter is all it takes.
let greeted = false;
watchStatus((s) => {
  if (welcome) greet(s);
  renderStatus(statusRoot, s, { compact: true, focus: welcome && !greeted ? "connect" : undefined });
  greeted = true;
});

const custom = $<HTMLInputElement>("custom-origin");
const name = $<HTMLInputElement>("device-name");
const evalToggle = $<HTMLInputElement>("allow-evaluate");
const saved = $("saved");
const confirmBox = $("server-confirm");
const customConnect = $<HTMLButtonElement>("custom-connect");
const customRow = custom.closest<HTMLElement>(".group-row");
/** The address field is there only while "Self-hosted server" is picked. */
function showCustom(on: boolean) {
  if (customRow) customRow.hidden = !on;
  custom.disabled = !on;
}
const note = $("server-note");
const trust = $<HTMLInputElement>("server-trust");
const connectButton = $<HTMLButtonElement>("server-trust-connect");

// The Chrome Web Store build offers production only (config.ts STORE_BUILD): drop the other choices, and the whole
// section when one is left (the connection card above already names the server).
const choices = serverChoices();
for (const r of document.querySelectorAll<HTMLInputElement>('input[name="server"]')) {
  if (!choices.includes(r.value as ServerChoice)) r.closest(".group-row")?.remove();
}
if (!choices.includes("custom")) custom.closest(".group-row")?.remove();
if (choices.length < 2) $("server-section").remove();
const radios = [...document.querySelectorAll<HTMLInputElement>('input[name="server"]')];

async function load(): Promise<Settings> {
  const r = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...((r[SETTINGS_KEY] as Partial<Settings>) ?? {}) };
}

function fill(s: Settings) {
  for (const r of radios) r.checked = r.value === s.server;
  custom.value = s.customOrigin;
  showCustom(s.server === "custom");
  name.value = s.deviceName || defaultDeviceName(navigator.userAgent);
  evalToggle.checked = s.allowEvaluate;
}

let timer: ReturnType<typeof setTimeout> | undefined;
async function save(pickedServer = false) {
  const cur = await load();
  const server = (radios.find((r) => r.checked)?.value ?? (choices.includes(cur.server) ? cur.server : "production")) as ServerChoice;
  showCustom(server === "custom");
  // A self-hosted server is saved only by useServer() below, after it was looked up and confirmed.
  const waiting = server === "custom" && cur.server !== "custom";
  const picked = waiting ? cur.server : server;
  saved.dataset.kind = "ok";
  const next: Settings = { ...cur, server: picked, deviceName: name.value.trim().slice(0, 80), allowEvaluate: evalToggle.checked };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  await send({ type: "settingsChanged" });
  // Picking "Self-hosted server" has saved nothing yet (its address still has to be confirmed): do not say it did.
  if (pickedServer && waiting) return;
  saved.textContent = "Saved";
  clearTimeout(timer);
  timer = setTimeout(() => (saved.textContent = ""), 1500);
}

void load().then(fill);
let found: DiscoveredServer | null = null;

function resetServer() {
  found = null;
  confirmBox.hidden = true;
  trust.checked = false;
  note.textContent = "";
  delete note.dataset.kind;
  custom.setAttribute("aria-invalid", "false");
}
function failServer(text: string) {
  resetServer();
  note.textContent = text;
  note.dataset.kind = "error";
  custom.setAttribute("aria-invalid", "true");
}

/** Continue (or Enter in the field): the button spins while the server is looked up; a problem is said under the field, which keeps its text and the keyboard. */
async function lookUp() {
  if (customConnect.disabled) return;
  customConnect.disabled = true;
  customConnect.setAttribute("aria-busy", "true");
  try {
    await find();
  } finally {
    customConnect.disabled = false;
    customConnect.removeAttribute("aria-busy");
    if (confirmBox.hidden && note.textContent) custom.focus();
  }
}

async function find() {
  resetServer();
  let origin: string;
  try { origin = parseServerAddress(custom.value).origin; } catch (e) { return failServer(SERVER_ERRORS[(e as ServerError).code]); }
  // Asked from this click, for this one origin (Chrome's patterns have no port). It is already granted unless site access was limited.
  const u = new URL(origin);
  if (!(await chrome.permissions.request({ origins: [`${u.protocol}//${u.hostname}/*`] }).catch(() => false))) return failServer("Chrome needs your permission to reach this server.");
  const typed = custom.value;
  try {
    const answer = await discoverServer(origin);
    if (custom.value !== typed || !radios.find((r) => r.value === "custom")?.checked) return; // changed meanwhile
    found = answer;
  } catch (e) { return failServer(e instanceof ServerError ? SERVER_ERRORS[e.code] : SERVER_ERRORS.unreachable); }
  $("server-host").textContent = u.host;
  $("server-insecure").hidden = !found.insecure;
  $("server-others").hidden = !found.otherHosts.length;
  $("server-other-hosts").textContent = found.otherHosts.join(", ");
  connectButton.disabled = found.otherHosts.length > 0;
  confirmBox.hidden = false;
  // The question takes the keyboard at its first step (the tick when other addresses need one, else the button), and the
  // whole block is brought on screen: on a short window it opens below the fold.
  (found.otherHosts.length ? trust : connectButton).focus({ preventScroll: true });
  confirmBox.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

async function useServer() {
  if (!found || (found.otherHosts.length && !trust.checked)) return;
  const { origin, apiUrl, edgeUrl, webUrl } = found;
  await chrome.storage.local.set({ [SETTINGS_KEY]: { ...(await load()), server: "custom", customOrigin: origin, customServer: { origin, apiUrl, edgeUrl, webUrl } } satisfies Settings });
  await send({ type: "settingsChanged" });
  resetServer();
  custom.value = origin;
  note.textContent = `Using ${new URL(origin).host}.`;
}

for (const r of radios) r.addEventListener("change", () => {
  resetServer();
  // Picked "Self-hosted server": its address field appears with the keyboard in it.
  if (r.value === "custom" && r.checked) { showCustom(true); custom.focus(); }
  void save(true);
});
custom.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) void lookUp(); });
custom.addEventListener("input", resetServer);
trust.addEventListener("change", () => { connectButton.disabled = !!found?.otherHosts.length && !trust.checked; });
customConnect.addEventListener("click", () => void lookUp());
connectButton.addEventListener("click", () => void useServer());
name.addEventListener("change", () => void save());
evalToggle.addEventListener("change", () => void save());
