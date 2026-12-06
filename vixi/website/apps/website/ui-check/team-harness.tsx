// Fixture harness for the helper tree, helper chats and helper asks (docs/handoffs/subagent-tree/ui.md §10.2): every state
// in seconds, no instance, no backend. Served by team-vite.mjs (the shell's Vite) at
//   /team.html?scene=<id>&theme=light|dark&dir=ltr|rtl&lang=en|ar&focus=<runId:memberId>&t=<ms>&play=1
// It mounts the chat column the way chat.tsx does (I18nProvider, a fake AppContext + client, TeamFocusContext,
// SwarmProvider over the thread and the composer) and feeds the real SwarmStore and the root turn's reducer with the
// scene's wire events (team/fixtures.ts). `play=1` replays them with real timers (recordings); otherwise the scene renders
// at `t` (default: its last event). `window.__team` exposes the calls the UI made, the toasts, and `emit()` for tests.
// Never shipped: nothing in the app imports this file.
import "../../shell/src/shell.css";
import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import { isTeamSceneId, type TeamScene } from "@vixi/ui/components/app/chat/team/fixtures";
import en from "../messages/app/en.json";
import { TeamWorldView, makeWorld, sceneFor, type TeamHandle } from "./team-world";

/* ---------------- page options ---------------- */

const q = new URLSearchParams(location.search);
const sceneId = isTeamSceneId(q.get("scene")) ? q.get("scene")! : "needs-you";
const theme = q.get("theme") === "dark" ? "dark" : "light";
const lang = q.get("lang") === "ar" ? "ar" : "en";
const dir = q.get("dir") === "rtl" || lang === "ar" ? "rtl" : "ltr";
const play = q.get("play") === "1";
const atParam = q.get("t");
const html = document.documentElement;
html.dataset.theme = theme;
html.dir = dir;
html.lang = lang;
html.dataset.script = lang === "ar" ? "arabic" : "latin";
html.classList.add("js");
html.style.colorScheme = theme;
document.body.style.background = "var(--bg)";
document.body.style.margin = "0";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
/** `over` on top of `base` (missing translations fall back to English, like the app's merge step). */
function deepMerge(base: Json, over: Json): Json {
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObj(v) && isObj(base[k]) ? deepMerge(base[k] as Json, v) : v;
  return out;
}
async function loadMessages(): Promise<Messages> {
  if (lang !== "ar") return en as unknown as Messages;
  const ar = (await import("../messages/app/ar.json")).default as Json;
  return deepMerge(en as Json, ar) as unknown as Messages;
}

function Harness() {
  const opts = { play, at: atParam !== null ? Number(atParam) : null, t0: T0, channel: `team-harness:${sceneId}` };
  const [scene] = useState(() => sceneFor(sceneId as TeamScene["id"], opts));
  const [world] = useState(() => makeWorld(scene, opts));
  const onReady = useCallback((h: TeamHandle) => { (window as unknown as { __team?: TeamHandle }).__team = h; }, []);
  return <TeamWorldView scene={scene} world={world} mirror onReady={onReady} />;
}

const T0 = Date.now();
void loadMessages().then((messages) => {
  createRoot(document.getElementById("root")!).render(
    <I18nProvider locale={lang} messages={messages}><Harness /></I18nProvider>,
  );
});
