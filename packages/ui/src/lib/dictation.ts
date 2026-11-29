// Dictation in the composer through the browser's Web Speech API (Chrome, Edge, Safari). Not available everywhere (Firefox),
// so the mic button only shows when `speechRecognitionCtor()` finds one. Pure helpers + a thin feature check; unit tested.
import { uiText } from "./ui-text";

interface RecognitionLike {
  lang: string; continuous: boolean; interimResults: boolean;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
export type RecognitionCtor = new () => RecognitionLike;
export type { RecognitionLike };

/** The constructor, or null when the browser has no speech recognition (or on the server). */
export function speechRecognitionCtor(w: unknown = typeof window === "undefined" ? undefined : window): RecognitionCtor | null {
  const g = w as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor } | undefined;
  return g?.SpeechRecognition ?? g?.webkitSpeechRecognition ?? null;
}

/** Appends spoken text to what was already typed, with one space between and no doubled spaces. */
export function appendSpoken(base: string, spoken: string): string {
  const s = spoken.trim();
  if (!s) return base;
  if (!base.trim()) return s;
  return /\s$/.test(base) ? base + s : `${base} ${s}`;
}

/**
 * Plain words for a recognition error code (the browser's codes are not user-facing). `where: "app"` is native
 * dictation in the mobile shell (Host.dictate rejects with the same codes): no "browser"/"site" wording there.
 */
export function dictationError(code: string, where: "browser" | "app" = "browser"): string | null {
  if (where === "app") {
    if (code === "not-allowed" || code === "service-not-allowed") return uiText("dictation.blockedApp", "Allow the microphone for Vixi AI on this device, then try again.");
    if (code === "network") return uiText("dictation.networkApp", "Dictation needs a connection. Try again when you’re online.");
  }
  switch (code) {
    case "not-allowed": case "service-not-allowed": return uiText("dictation.blocked", "Microphone access is blocked. Allow it for this site in your browser, then try again.");
    case "no-speech": return uiText("dictation.noSpeech", "Didn’t hear anything. Try again.");
    case "audio-capture": return uiText("dictation.noMic", "No microphone found.");
    case "network": return uiText("dictation.network", "Dictation needs a connection (your browser sends the audio to its speech service).");
    case "aborted": return null;
    default: return uiText("dictation.stopped", "Dictation stopped. Try again.");
  }
}
