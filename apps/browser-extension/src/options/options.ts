import { discoverServer, parseServerAddress, ServerError, type DiscoveredServer } from "../../../../packages/client/src/server";
import { DEFAULT_SETTINGS, SERVER_ERRORS, SERVERS, type ServerChoice, type Settings, defaultDeviceName, serverChoices } from "../background/config";
import { SETTINGS_KEY } from "../shared/types";
import { host, renderStatus, send, watchStatus } from "../shared/ui";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

if (new URLSearchParams(location.search).has("welcome")) document.body.classList.add("welcome");
$("prod-host").textContent = host(SERVERS.production);
$("staging-host").textContent = host(SERVERS.staging);

const statusRoot = $("status");
watchStatus((s) => renderStatus(statusRoot, s, { compact: true }));

const custom = $<HTMLInputElement>("custom-origin");
const name = $<HTMLInputElement>("device-name");
const evalToggle = $<HTMLInputElement>("allow-evaluate");
const saved = $("saved");
const confirmBox = $("server-confirm");
const customConnect = $("custom-connect");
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
  custom.disabled = s.server !== "custom";
  name.value = s.deviceName || defaultDeviceName(navigator.userAgent);
  evalToggle.checked = s.allowEvaluate;
}

let timer: ReturnType<typeof setTimeout> | undefined;
async function save() {
  const cur = await load();
  const server = (radios.find((r) => r.checked)?.value ?? (choices.includes(cur.server) ? cur.server : "production")) as ServerChoice;
  custom.disabled = server !== "custom";
  // A self-hosted server is saved only by useServer() below, after it was looked up and confirmed.
  const picked = server === "custom" && cur.server !== "custom" ? cur.server : server;
  saved.dataset.kind = "ok";
  const next: Settings = { ...cur, server: picked, deviceName: name.value.trim().slice(0, 80), allowEvaluate: evalToggle.checked };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  await send({ type: "settingsChanged" });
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
  custom.setAttribute("aria-invalid", "false");
}
function failServer(text: string) {
  resetServer();
  note.textContent = text;
  custom.setAttribute("aria-invalid", "true");
}

async function lookUp() {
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
  connectButton.focus();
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

for (const r of radios) r.addEventListener("change", () => { resetServer(); void save(); });
custom.addEventListener("input", resetServer);
trust.addEventListener("change", () => { connectButton.disabled = !!found?.otherHosts.length && !trust.checked; });
customConnect.addEventListener("click", () => void lookUp());
connectButton.addEventListener("click", () => void useServer());
name.addEventListener("change", () => void save());
evalToggle.addEventListener("change", () => void save());
