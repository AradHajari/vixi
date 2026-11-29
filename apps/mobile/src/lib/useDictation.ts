// Hold-to-talk dictation for the composer (and voice-memo import). The logic lives in @hermes/voice (dictation.ts);
// this hook wires it to React: permission flow, press-and-hold vs. screen-reader toggle, and the composer text.
import { ensureVoicePermission, errorHint, isTap, listen, memoProblem, mergeDictation, micHint, micReady, permissionHint, voicePermission, voiceReady, type DictationHint, type ListenSession } from "@hermes/voice";
import * as DocumentPicker from "expo-document-picker";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState, Linking, Platform } from "react-native";
import { dt } from "./dictationStrings";
import { useScreenReader } from "./a11y";
import { haptic, tap } from "@/components/ui";

export type DictationMode = "idle" | "starting" | "listening" | "importing";

/** Localised text of a hint (the English `message` stays the fallback for raw recognizer messages). */
export const hintText = (h: DictationHint): string => (h.key === "raw" ? h.message : dt(h.key));

type Mic = "unknown" | "ok" | "none";

export function useDictation(getText: () => string, setText: (t: string) => void) {
  const [mode, setMode] = useState<DictationMode>("idle");
  const [hint, setHint] = useState<DictationHint | null>(null);
  const session = useRef<ListenSession | null>(null);
  const base = useRef("");
  const held = useRef(false);
  const pressedAt = useRef(0);
  const alive = useRef(true);
  // Whether a microphone can be used at all; checked on mount and whenever the app returns to the foreground
  // (a headset plugged in, a call ended). The mic button stays hidden until the preflight says ok.
  const [mic, setMic] = useState<Mic>("unknown");
  const memoSupported = Platform.OS !== "web";
  const supported = memoSupported && mic === "ok";
  const screenReader = useScreenReader();

  useEffect(() => {
    alive.current = true;
    const check = () => { if (memoSupported) void micReady().then((v) => { if (alive.current) setMic(v.ok ? "ok" : "none"); }); };
    check();
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") check(); });
    return () => { alive.current = false; sub.remove(); session.current?.abort(); };
  }, [memoSupported]);

  const finish = useCallback(() => { session.current = null; setMode("idle"); }, []);

  const begin = useCallback(async (opts: { audioUri?: string } = {}) => {
    setHint(null);
    // Recogniser present and (for the microphone) an input route exists. Must come before anything that opens the
    // audio engine: with no input the iOS process aborts and no try/catch can stop it. Safe before the permission
    // prompt because the probe never touches the engine.
    const ready = await voiceReady({ audioUri: opts.audioUri });
    if (!alive.current) return false;
    if (!ready.ok) {
      if (ready.reason === "unavailable") setHint({ key: "unavailable", message: "Voice isn't available right now. Tap to type instead." });
      else { setMic("none"); setHint(micHint(ready.reason)); }
      return false;
    }
    let perm = await voicePermission();
    if (perm === "ask") {
      const ok = await ensureVoicePermission();
      perm = await voicePermission();
      // The system prompt just took the touch; tell them it is ready instead of listening to nothing.
      if (ok && !opts.audioUri) { setHint({ key: "micOnHoldToTalk", message: "Microphone is on. Hold the mic and speak." }); return false; }
    }
    const blocked = permissionHint(perm);
    if (blocked) { setHint(blocked); return false; }
    if (perm !== "granted") { setHint(errorHint("not-allowed")); return false; }
    // The permission prompt can take a while: probe again so listen() sees a fresh result.
    if (!opts.audioUri) {
      const again = await micReady();
      if (!again.ok) { if (alive.current) { setMic("none"); setHint(micHint(again.reason)); } return false; }
    }
    base.current = getText();
    try {
      session.current = listen({
        onPartial: (t) => setText(mergeDictation(base.current, t)),
        onFinal: (t) => setText(mergeDictation(base.current, t)),
        onError: (code, message) => setHint(errorHint(code, message)),
        onEnd: finish,
      }, { continuous: true, audioUri: opts.audioUri });
      return true;
    } catch {
      setHint(micHint("probe-failed"));
      return false;
    }
  }, [getText, setText, finish]);

  const stop = useCallback(() => { session.current?.stop(); }, []);

  const startHold = useCallback(async () => {
    if (!supported || mode !== "idle" || screenReader) return;
    held.current = true; pressedAt.current = Date.now();
    setMode("starting");
    const ok = await begin();
    if (!ok) { setMode("idle"); return; }
    if (!held.current) { stop(); return; } // released while the permission/availability checks ran
    setMode("listening"); tap();
  }, [supported, mode, screenReader, begin, stop]);

  const endHold = useCallback(() => {
    if (screenReader) return;
    held.current = false;
    if (mode === "idle") return;
    if (isTap(Date.now() - pressedAt.current)) {
      session.current?.abort(); finish();
      setText(base.current);
      setHint({ key: "holdToTalk", message: "Hold the mic while you speak, then let go." });
      return;
    }
    haptic.success(); stop();
  }, [screenReader, mode, stop, finish, setText]);

  /** VoiceOver / TalkBack / Switch Control cannot hold: double-tap starts, double-tap again stops. */
  const toggle = useCallback(async () => {
    if (!supported) return;
    if (mode === "listening") { stop(); return; }
    if (mode !== "idle") return;
    setMode("starting");
    if (await begin()) { setMode("listening"); AccessibilityInfo.announceForAccessibility(dt("listeningNow")); } else setMode("idle");
  }, [supported, mode, begin, stop]);

  /** Voice memo import: pick an audio file, transcribe it on the phone, append to the composer. */
  const importMemo = useCallback(async () => {
    if (!memoSupported || mode !== "idle") return;
    setHint(null);
    const r = await DocumentPicker.getDocumentAsync({ type: "audio/*", copyToCacheDirectory: true });
    if (r.canceled || !r.assets[0]) return;
    const a = r.assets[0];
    const problem = memoProblem({ name: a.name, mime: a.mimeType, size: a.size });
    if (problem) { setHint({ key: "raw", message: problem }); return; }
    setMode("importing");
    if (!(await begin({ audioUri: a.uri }))) setMode("idle");
  }, [memoSupported, mode, begin]);

  const openSettings = useCallback(() => { void Linking.openSettings().catch(() => undefined); }, []);
  return { mode, hint, dismissHint: () => setHint(null), supported, memoSupported, screenReader, startHold, endHold, toggle, importMemo, openSettings, listening: mode === "listening" };
}
