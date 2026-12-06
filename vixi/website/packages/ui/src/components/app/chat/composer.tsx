"use client";
// The chat composer: auto-growing textarea, attachments (pick / paste / drop, uploaded right away), approval-mode
// pill, send ↔ stop. Mounted by components/app/chat.tsx.
import { pasteBecomesChip } from "../code/logic";
import { Suspense, forwardRef, lazy, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { useRouter } from "../../../platform/router";
import { useT } from "../../i18n/provider";
import { getHost } from "../../../platform/host";
import type { SessionApprovalMode, SessionModelTier } from "@hermes/protocol";
import { errorMessage } from "../../../lib/hermes";
// The camera sheet and the LMS picker load on first open (QA #99: /app's first load carried them for everyone).
const CaptureSheet = lazy(async () => ({ default: (await import("../../learn/capture/capture-sheet")).CaptureSheet }));
const LmsImportPicker = lazy(async () => ({ default: (await import("../../learn/teach/lms-picker")).LmsImportPicker }));
import { LearnGlyph } from "../../learn/ui/glyphs";
import { useChatHref } from "../../learn/overlay/link";
import { useApp } from "../app-root";
import { MODEL_IMAGES, attachSuggestions, canSend, getThinking, setThinking, thinkingSwitchApplies, uploadWaitsForVixi } from "../../../lib/composer";
import { appendSpoken, dictationError, speechRecognitionCtor, type RecognitionLike } from "../../../lib/dictation";
import { enqueue, nextFor, readOutbox, remove, requeue, sessionKey, type KV, type Queued } from "../../../lib/outbox";
import { wakeRetryMs } from "../../../lib/chat-core";
import { cx } from "../../ui";
import { fileKindOf } from "@hermes/client";
import { filesOf } from "./attachments";
import { useDraft } from "./draft-store";
import { FileChip } from "./file-chip";
import { MenuItem, MenuPopover, PermissionMenu, usePermission } from "./permission-menu";
import { ModelMenu, useModelChoice } from "./model-menu";
import { ContextRing } from "./context-ring";
import { AnswerTimerSetting } from "./answer-timer";
import { isApplePlatform } from "../../../lib/shortcut-label";
import { createStopHold, showStopButton, STOP_HOLD_MS, type StopHold } from "./stop-hold";
import { HelpersGlyph } from "./swarm/device-chip";
import "./composer.css";

export interface ComposerHandle { focus(): void; setText(t: string): void; getText(): string; addFiles(files: File[]): void;
  /** A send that found the instance waking (or in line): keep the text in the outbox and send it again by itself (QA-028). */
  park(text: string, state: "queued" | "waking", sessionId?: string | null): void }
export interface OutgoingAttachment { id: string; name: string; mime: string; size: number; local?: string }
/** Picks made before the chat existed, applied by the chat right after it creates the session (before the first message). */
export interface SendOptions {
  approvalMode?: SessionApprovalMode; modelTier?: SessionModelTier;
  /** ⌘/Ctrl+Enter while Vixi works: Send now (steered into the turn) instead of the queue. */
  now?: boolean;
}
export interface ComposerProps {
  /** A turn is running: Send queues the text for when it is done (text only), Stop shows while the input is empty. */
  streaming: boolean; sessionId: string | null;
  onSend: (text: string, attachments: OutgoingAttachment[], opts: SendOptions) => void;
  onStop: () => void;
  /** A quiet row above the input (the due-cards chip). */
  above?: ReactNode;
  /**
   * From a starter tile: open the grading file picker, the Classroom / Canvas picker, or the plain file picker ("attach":
   * the prefilled text then sends with the files through the normal send button). Each new `n` once.
   */
  action?: { kind: "grade-files" | "grade-lms" | "attach"; n: number } | null;
  /** Text to put in the input ("Turn into…" / a prefill chip); each new `n` once. */
  prefill?: { text: string; n: number } | null;
  /** Your last message: ↑ in an empty input brings it back to edit and send again. */
  lastUserText?: string;
  /** Suggested next follow-up prompt: shown as placeholder until Tab accepts it into the input (editable before sending). */
  followUp?: string | null;
  /** The approval mode in effect for this chat (the permission pill), whenever it changes. */
  onMode?: (mode: string) => void;
  /** The device pill (live/device-picker.tsx), after the model pill in the footer. */
  devicePill?: ReactNode;
  /**
   * Who this composer talks to (docs/handoffs/subagent-tree/ui.md §5): null = Vixi (the main chat, as before); a helper =
   * text goes to that helper only (the page steers it), Stop stops it, Esc goes back. `active`: it is still working;
   * `finished`: it is done (send is off: go back to Vixi to continue).
   */
  target?: ComposerTarget | null;
  /** Under the input, above the hint: the helper tree (team/team-tree.tsx). */
  below?: ReactNode;
  /** ↓ in an empty input: the page moves focus into the tree; true when it took it. */
  onArrowDown?: () => boolean;
  /** Esc in an empty input while talking to a helper: one level up. */
  onBack?: () => void;
  /** The target chip's × ("Back to Vixi"): straight to the main chat from any depth (default: onBack). */
  onExit?: () => void;
  /** A short status for the hint line ("Delivered"), shown instead of the default hint while set. */
  note?: string | null;
  /** The running turn waits on an approval card: the hint line says so (phones too) instead of the keys. */
  waitingOk?: boolean;
}
export interface ComposerTarget {
  key: string; name: string; active: boolean; finished: boolean;
  /** It ended because it was stopped (by the person, its parent or a restart), not because it was done. */
  stopped?: boolean;
  /**
   * Not in this chat's tree (an old link, a run that is gone): the input stays shut and says so. `name` is then what is
   * known about it (from the run's rows), or "" (the chip hides; Esc and the chat's own button still go back).
   */
  unavailable?: boolean;
  /** Its run is still being read (a cold link or push): shut, with no placeholder, until it is known or gone. */
  loading?: boolean;
}
import {
  BulbGlyph, CameraGlyph, ClipGlyph, ImageGlyph, MIN_H, NAME_MARK, NameIn, NameInline,
  cutName, cutToFit, fittedChoice, isolateName, shortName, useFittedPlaceholder, useToastClearance, useTouchFirst,
} from "./composer-fit";
export { cutToFit, fittedChoice, isolateName };

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer({ streaming: rootStreaming, sessionId, onSend, onStop, above, action, prefill, lastUserText, followUp, onMode, devicePill, target = null, below, onArrowDown, onBack, onExit, note, waitingOk }, ref) {
  const { client, toast, user, instance } = useApp();
  const t = useT("app.chat.composer");
  const ts = useT("app.chat.swarm");
  // Talking to a helper: the root turn's streaming state is not this composer's (steering, Stop and Esc are the helper's).
  const helper = target !== null;
  /** A helper chat that can't be reached: nothing can be typed, dictated or sent (Esc and × still go back). */
  const shut = !!target?.unavailable || !!target?.loading;
  const streaming = helper ? false : rootStreaming;
  const targetName = target ? shortName(target.name) : "";
  // In a sentence ("Message {name}…", "Talking to {name}.") the whole name goes in; CSS clips it (the placeholder fades out
  // on one line, the hint clips only the name, so "Esc goes back." always shows).
  const targetFull = target ? target.name.replace(/\s+/g, " ").trim() : "";
  const te = useT("app.chat.edit");
  const tm = useT("app.chat.message");
  const tc = useT("app.common");
  const router = useRouter();
  const chatHref = useChatHref();
  const tAttach = useT("app.chat.attachments");
  // The draft (text + attachments) belongs to the chat, not to this component (./draft-store.ts): Back, a chat switch or a
  // remount shows the chat's own draft again. Drafts and the offline outbox (lib/outbox.ts) guard every storage access.
  // Each target keeps its own draft: the main chat's text is still there when you come back from a helper.
  const key = sessionKey(user.id, sessionId) + (target ? `#${target.key}` : "");
  const kv = useCallback((): KV | null => { try { return localStorage; } catch { return null; } }, []);
  const draft = useDraft(key, { client, toast, t: tAttach });
  const { text, setText } = draft;
  const att = draft;
  const [camera, setCamera] = useState(false);
  // Kept mounted once opened, so they can animate closed.
  const cameraLoaded = useRef(false);
  if (camera) cameraLoaded.current = true;
  const [lmsPicker, setLmsPicker] = useState(false);
  const lmsLoaded = useRef(false);
  if (lmsPicker) lmsLoaded.current = true;
  // "Grade student work": the files picked next get the grading prompt in the composer.
  const gradeNext = useRef(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useToastClearance(form);
  const fileInput = useRef<HTMLInputElement>(null);
  /** The starter text an "attach" starter put in the input, until a file is picked or the picker is cancelled. */
  const starterText = useRef<string | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const perm = usePermission(sessionId);
  const model = useModelChoice(sessionId);
  useEffect(() => { onMode?.(perm.state.effective); }, [onMode, perm.state.effective]);
  const touch = useTouchFirst();
  const [attachOpen, setAttachOpen] = useState(false);
  const [thinking, setThinkingState] = useState(false);
  useEffect(() => setThinkingState(getThinking()), []);
  const attachWrap = useRef<HTMLDivElement>(null);
  const attachBtn = useRef<HTMLButtonElement>(null);

  const [online, setOnline] = useState(true);
  // What waits in this chat's outbox, oldest first: shown above the input so a parked message is never out of sight.
  const [outbox, setOutbox] = useState<Queued[]>([]);
  const queued = outbox.length;
  const readQueued = useCallback((store: KV) => setOutbox(readOutbox(store).filter((q) => q.sessionKey === key)), [key]);
  useEffect(() => {
    setOnline(navigator.onLine);
    const up = () => setOnline(true), down = () => setOnline(false);
    addEventListener("online", up); addEventListener("offline", down);
    return () => { removeEventListener("online", up); removeEventListener("offline", down); };
  }, []);
  useEffect(() => {
    const store = kv(); if (!store) return;
    readQueued(store);
  }, [readQueued, kv]);
  // Back online and idle: send the oldest parked message for this chat; the next one goes when that run ends. A message
  // parked because the instance was waking (`wake`) waits for the next retry slot first, then goes the same way: if the
  // instance is still not ready the chat parks it again and the delay grows.
  const [wake, setWake] = useState<{ state: "queued" | "waking"; at: number; attempt: number } | null>(null);
  const wakeRef = useRef(wake);
  wakeRef.current = wake;
  useEffect(() => { if (queued === 0 && wake) setWake(null); }, [queued, wake]);
  useEffect(() => {
    if (!online || streaming) return;
    const store = kv(); if (!store) return;
    const q = nextFor(store, key);
    if (!q) return;
    const go = () => {
      remove(store, q.id);
      readQueued(store);
      onSend(q.text, [], {});
    };
    const wait = wake ? Math.max(0, wake.at + wakeRetryMs(wake.attempt) - Date.now()) : 0;
    if (!wait) { go(); return; }
    const timer = setTimeout(go, wait);
    return () => clearTimeout(timer);
  }, [online, streaming, key, kv, onSend, queued, wake, readQueued]);

  // Dictation (Web Speech API; button hidden where the browser has none).
  const [canDictate, setCanDictate] = useState(false);
  const [listening, setListening] = useState(false);
  const rec = useRef<RecognitionLike | null>(null);
  useEffect(() => { setCanDictate(!!speechRecognitionCtor() || !!getHost().dictate); return () => { rec.current?.abort(); nativeDictation.current?.abort(); }; }, []);
  const nativeDictation = useRef<AbortController | null>(null);
  const stopDictation = useCallback(() => { rec.current?.stop(); nativeDictation.current?.abort(); }, []);
  const toggleDictation = () => {
    if (listening) { stopDictation(); return; }
    const native = getHost().dictate;
    if (native) {
      const ac = new AbortController(); nativeDictation.current = ac;
      const base = text;
      setListening(true); ta.current?.focus();
      native((partial) => setText(appendSpoken(base, partial)), ac.signal)
        .then((final) => setText(appendSpoken(base, final)))
        .catch((e) => {
          if (ac.signal.aborted) return; // the user stopped it: no message
          const code = (e as { code?: unknown } | null)?.code;
          const m = typeof code === "string" ? dictationError(code, "app") : errorMessage(e);
          if (m) toast(m, "error");
        })
        .finally(() => { setListening(false); if (nativeDictation.current === ac) nativeDictation.current = null; });
      return;
    }
    const Ctor = speechRecognitionCtor(); if (!Ctor) return;
    const r = new Ctor();
    const base = text;
    r.lang = document.documentElement.lang || navigator.language || "en-US";
    r.continuous = true; r.interimResults = true;
    r.onresult = (e) => {
      let spoken = "";
      for (let i = 0; i < e.results.length; i++) spoken += e.results[i][0].transcript;
      setText(appendSpoken(base, spoken));
    };
    r.onerror = (e) => { const m = dictationError(e.error); if (m) toast(m, "error"); };
    r.onend = () => { setListening(false); if (rec.current === r) rec.current = null; };
    rec.current = r;
    try { r.start(); setListening(true); ta.current?.focus(); } catch { rec.current = null; }
  };

  useImperativeHandle(ref, () => ({
    focus: () => ta.current?.focus(),
    setText: (t: string) => { setText(t); requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(t.length, t.length); } }); },
    getText: () => ta.current?.value ?? text,
    addFiles: (files: File[]) => { if (helper) toast(ts("team.filesToVixi"), "info"); else att.add(files); },
    park: (msg: string, state: "queued" | "waking", sessionId?: string | null) => {
      const store = kv();
      // A first message creates its chat before it is sent: the chat passes the new id, because this handle may still be
      // the one rendered for the draft ("new") key, whose outbox nobody reads once the chat is open (QA-028).
      const parkKey = sessionId ? sessionKey(user.id, sessionId) : key;
      if (!store || !requeue(store, { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, sessionKey: parkKey, text: msg })) { setText(msg); toast(t("queueFailed"), "error"); return; }
      readQueued(store);
      setWake({ state, at: Date.now(), attempt: (wakeRef.current?.attempt ?? -1) + 1 });
    },
  }), [att, text, kv, key, toast, t, ts, user.id, helper, readQueued]);

  useEffect(() => {
    if (!action) return;
    if (action.kind === "grade-lms") { setLmsPicker(true); return; }
    gradeNext.current = action.kind === "grade-files";
    // "Summarize a file": the prefilled text only makes sense with a file. Cancelling the picker takes it back out.
    starterText.current = action.kind === "attach" ? prefill?.text ?? null : null;
    fileInput.current?.click();
  }, [action?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = fileInput.current;
    if (!el) return;
    const onCancel = () => {
      const want = starterText.current;
      starterText.current = null;
      if (want && att.visible.length === 0) setText((cur) => (cur === want ? "" : cur));
    };
    el.addEventListener("cancel", onCancel);
    return () => el.removeEventListener("cancel", onCancel);
  }, [att.visible.length]);
  // Each prefill once, and only into Vixi's input: one that comes while a helper's chat is open waits for the main chat.
  const prefilled = useRef<number | null>(null);
  useEffect(() => {
    if (!prefill || target || prefilled.current === prefill.n) return;
    prefilled.current = prefill.n;
    setText(prefill.text);
    requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  }, [prefill?.n, !target]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-grow with a smooth height transition: measure at auto, restore the old height, then set the new one.
  const lastH = useRef(MIN_H);
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    const max = Math.min(Math.round(window.innerHeight * 0.4), 360); // a long paste scrolls inside the box instead of growing the page
    el.style.transition = "none";
    el.style.height = "auto";
    const want = Math.max(MIN_H, Math.min(el.scrollHeight, max));
    el.style.height = `${lastH.current}px`;
    void el.offsetHeight;
    el.style.transition = "";
    el.style.height = `${want}px`;
    el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
    lastH.current = want;
  }, [text]);

  // ⌘K / Ctrl+K focuses the composer from anywhere.
  useEffect(() => {
    const on = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); ta.current?.focus(); }
    };
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, []);

  // While Vixi works, what you type is queued for when it is done (text only: files wait until it is done).
  const steering = streaming && text.trim() !== "";
  // A helper takes text only, and nothing once it is done.
  const ready = helper ? text.trim() !== "" && !target!.finished : canSend(text, att.visible) && !(streaming && att.visible.length > 0);
  // S6 (owner PDF p7): sending a message while Vixi works clears the text, which turns this same button into Stop under
  // the pointer; a second click (double-click, an impatient re-click) then stopped the long command. The button keeps
  // its send face, inert, for a moment after any send (a new turn starts streaming and turns it into Stop the same way).
  const [justSent, setJustSent] = useState(false);
  const stopGate = useRef<StopHold | null>(null);
  useEffect(() => { const g = createStopHold(STOP_HOLD_MS, setJustSent); stopGate.current = g; return () => { g.dispose(); stopGate.current = null; }; }, []);
  const holdStop = () => stopGate.current?.hold();
  const showStop = showStopButton({ held: justSent, helper: !!helper, helperActive: !!target?.active, streaming, steering, typed: text.trim() !== "" });
  const uploading = att.visible.some((x) => x.status === "uploading");
  const failed = att.visible.some((x) => x.status === "error");

  // A phone's keyboard covers half the screen: once the message is on its way the input lets go, so the answer shows.
  const letGo = () => { if (touch) ta.current?.blur(); };
  const submit = (e?: FormEvent, now = false) => {
    e?.preventDefault();
    if (helper) {
      if (att.visible.length) toast(ts("team.filesToVixi"), "info");
      if (!ready) return;
      stopDictation();
      onSend(text.trim(), [], {});
      setText("");
      holdStop();
      letGo();
      return;
    }
    if (streaming && att.visible.length) { toast(te("steerFiles"), "info"); return; }
    if (!ready) return;
    if (!navigator.onLine) {
      const store = kv();
      if (att.visible.length) { toast(t("offlineAttachments"), "error"); return; }
      if (!store || !enqueue(store, { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, sessionKey: key, text })) { toast(t("queueFailed"), "error"); return; }
      readQueued(store);
      setText("");
      letGo();
      return;
    }
    stopDictation();
    const files: OutgoingAttachment[] = att.visible.map((x) => ({ id: x.id!, name: x.name, mime: x.mime, size: x.size, ...(x.thumb ? { local: x.thumb } : {}) }));
    const approvalMode = perm.takePending();
    const modelTier = model.takePending();
    onSend(text.trim(), files, { ...(approvalMode !== undefined ? { approvalMode } : {}), ...(modelTier !== undefined ? { modelTier } : {}), ...(now && streaming ? { now: true } : {}) });
    draft.clear();
    holdStop(); // a new turn turns the button into Stop just the same
    letGo();
  };

  const activeFollowUp = !helper && !streaming && !shut && !text && followUp ? followUp : null;
  const acceptFollowUp = () => {
    if (!activeFollowUp) return;
    setText(activeFollowUp);
    requestAnimationFrame(() => {
      const el = ta.current;
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const composing = e.nativeEvent.isComposing || e.keyCode === 229;
    if (e.key === "Tab" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !composing && activeFollowUp) {
      e.preventDefault();
      acceptFollowUp();
    } else if (e.key === "Enter" && !e.shiftKey && !composing) {
      e.preventDefault();
      submit(undefined, e.metaKey || e.ctrlKey);
    } else if (e.key === "Escape" && helper && !text && !composing) { e.preventDefault(); onBack?.(); }   // never stops a helper
    else if (e.key === "Escape" && streaming && !composing) { e.preventDefault(); onStop(); }
    else if (e.key === "ArrowDown" && !text && onArrowDown && !composing && !e.shiftKey && !e.metaKey && !e.altKey && !e.ctrlKey) {
      if (onArrowDown()) e.preventDefault();
    }
    else if (e.key === "ArrowUp" && !text && lastUserText && !helper && !composing && !e.shiftKey && !e.metaKey && !e.altKey && !e.ctrlKey) {
      e.preventDefault();
      setText(lastUserText);
      requestAnimationFrame(() => { const t = ta.current; if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); } });
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    // A huge paste (a log, a trace, a file) is saved by the instance as an attachment; the message carries a short stub
    // with its size, first and last lines and where to read it.
    const big = e.clipboardData.getData("text/plain");
    if (big && pasteBecomesChip(big)) {
      e.preventDefault();
      void client.factory.coding.paste(big).then((r) => setText((cur) => (cur ? `${cur}\n${r.text}` : r.text)), () => setText((cur) => cur + big));
      return;
    }
    const files = filesOf(e.clipboardData);
    if (!files.length) return;
    // Rich copies (Word, Excel) carry text and a picture of it: keep the text then.
    if (e.clipboardData.getData("text/plain")) return;
    e.preventDefault();
    if (helper) { toast(ts("team.filesToVixi"), "info"); return; }
    att.add(files, { pasted: true });
  };

  // Picked files (any path: file inputs, the OS picker, camera, scanner) go into the draft; "Grade student work" adds its prompt.
  const afterPick = (files: File[]) => {
    if (files.length) { starterText.current = null; att.add(files); }
    if (gradeNext.current && files.length) setText((cur) => (cur.trim() ? cur : t("gradePrompt")));
    gradeNext.current = false;
    requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  };
  // Installed apps hand picking to the OS (Host.pickFiles / camera / document scanner); a browser uses the hidden inputs.
  const nativePick = async (kind: "files" | "images" | "camera" | "scan"): Promise<boolean> => {
    const h = getHost();
    try {
      const got = kind === "camera" ? (h.camera ? [await h.camera()] : null)
        : kind === "scan" ? (h.scan ? await h.scan() : null)
        : h.pickFiles ? await h.pickFiles({ accept: kind === "images" ? ["image/*"] : undefined, multiple: true }) : null;
      if (!got) return false;
      const files = got.filter((x): x is NonNullable<typeof x> => !!x).map((x) => new File([x.blob], x.name, { type: x.type }));
      if (files.length) afterPick(files); // nothing picked (cancelled): nothing happens
      return true;
    } catch (e) { toast(errorMessage(e), "error"); return true; }
  };
  const pickFrom = (input: React.RefObject<HTMLInputElement | null>) => {
    setAttachOpen(false);
    const kind = input === cameraInput ? "camera" : input === imageInput ? "images" : "files";
    const h = getHost();
    if ((kind === "camera" ? h.camera : h.pickFiles)) { void nativePick(kind); return; }
    input.current?.click();
  };
  const onPicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    afterPick(files);
  };
  const closeAttach = useCallback((o?: { refocus?: boolean }) => { setAttachOpen(false); if (o?.refocus) attachBtn.current?.focus(); }, []);

  const hasChips = att.items.length > 0;
  const toggleThinking = () => {
    setThinking(!thinking); setThinkingState(!thinking);
    // On a narrow phone the chip is the bulb alone (while Vixi wakes): a word says what the tap changed.
    if (!model.view && window.matchMedia?.("(max-width: 440px)").matches) toast(thinking ? t("thinkingOffLabel") : t("thinkingOnLabel"), "info", { key: "thinking", ms: 1600 });
  };
  const suggestions = !text.trim() && !streaming ? attachSuggestions(att.visible.filter((x) => x.status === "done")) : [];
  const imageCount = att.visible.filter((x) => fileKindOf(x.name, x.mime) === "image").length;
  const hint = note ? note : waitingOk && streaming ? tm("waiting") : uploading ? (att.visible.some((x) => uploadWaitsForVixi(instance.status, x)) ? t("uploadWaitingForVixi") : t("uploading")) : failed ? t("uploadFailed") : null;
  // Ended: "<name> is done." / "<name> was stopped." with the name cut to fit; too narrow for even a few letters of it
  // (phones), the same words without the name (the chip shows it).
  const ended = !target || target.unavailable || !target.finished ? null : target.stopped ? "stopped" : "done";
  const makePlaceholder = useMemo(() => (!target ? null
    // The chat above already says it is gone: the input says what to do instead.
    : target.unavailable ? () => ts("team.placeholderGone")
    : ended === "stopped" ? (name: string) => ts("team.placeholderStopped", { name: isolateName(name) })
    : ended === "done" ? (name: string) => ts("team.placeholderDone", { name: isolateName(name) })
    : (name: string) => ts("team.placeholder", { name: isolateName(name) })), [ended, target?.unavailable, !target, ts]); // eslint-disable-line react-hooks/exhaustive-deps
  const fitted = useFittedPlaceholder(ta, makePlaceholder, shut ? "" : targetFull, ended === "stopped" ? ts("team.stopped") : ended === "done" ? ts("team.finished") : undefined);
  // A helper chat whose run is still loading (a cold link): shut, with nothing to read yet.
  const placeholder = helper ? (target!.loading ? "" : fitted) : streaming ? te("steerPlaceholder") : (activeFollowUp ?? t("placeholder"));

  return (
    <form ref={form} onSubmit={submit} className="cmp relative isolate z-20 shrink-0 px-[var(--gutter)] pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1" data-testid="composer-form">
      <div className="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-t from-bg to-transparent" aria-hidden />
      {above}
      {suggestions.length > 0 && (
        <div className="mx-auto mb-1.5 flex max-w-[var(--col)] flex-wrap gap-1.5" role="group" aria-label={t("attachSuggestions")} data-testid="attach-suggestions">
          {suggestions.map((sg) => (
            <button key={sg.id} type="button" className="chip chip-filter" onClick={() => { setText(sg.prompt); requestAnimationFrame(() => ta.current?.focus()); }}>{sg.label}</button>
          ))}
        </div>
      )}
      {imageCount > MODEL_IMAGES && (
        <p className="mx-auto mb-1.5 max-w-[var(--col)] rounded-xl bg-mist px-3 py-1.5 text-fs-13 text-muted" role="status" data-testid="image-limit-notice">
          {t("imageLimit", { count: MODEL_IMAGES })}
        </p>
      )}
      {(!online || queued > 0) && (
        <div className="mx-auto mb-1.5 max-w-[var(--col)] rounded-[14px] bg-warn-soft px-3 py-1.5 text-fs-13 text-text" role="status" data-testid="outbox-status">
          <p className="flex items-center gap-2">
            <span>
              {!online
                ? (queued > 0 ? t("offlineQueued", { count: queued }) : t("offlineDraft"))
                : wake ? t(wake.state === "queued" ? "queuedParked" : "wakingParked") : t("sendingQueued", { count: queued })}
            </span>
            {queued > 1 && (
              <button type="button" className="ms-auto shrink-0 underline underline-offset-2" onClick={() => { const st = kv(); if (!st) return; let q; while ((q = nextFor(st, key))) remove(st, q.id); setOutbox([]); }}>{t("discard")}</button>
            )}
          </p>
          {queued > 0 && (
            <ul className="cmp-outbox">
              {outbox.map((q) => (
                <li key={q.id} data-testid="outbox-item">
                  <span className="min-w-0 flex-1 truncate" title={q.text}>{q.text}</span>
                  <button type="button" className="icon-btn icon-btn-sm shrink-0" aria-label={`${te("remove")}: ${q.text}`} title={te("remove")} data-testid="outbox-remove"
                    onClick={() => { const st = kv(); if (!st) return; remove(st, q.id); readQueued(st); }}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M7 7l10 10M17 7 7 17" /></svg>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {/* One calm card: the text, then one bar (add · options on the left, dictate · send on the right). */}
      <div className="cmp-card relative mx-auto w-full max-w-[var(--col)]" data-filled={text.length > 0 || hasChips || undefined} data-busy={streaming || undefined}
        onClick={(e) => { if (e.target === e.currentTarget) ta.current?.focus(); }}>
        <div className="vx-collapse" data-open={hasChips}>
          <div>
            <ul className="flex gap-2 overflow-x-auto px-3 pb-0.5 pt-3 [scrollbar-width:none]" aria-label={t("attachments")}>
              {att.items.map((x) => (
                <li key={x.key} className="cmp-chip" data-leaving={!!x.leaving}>
                  <div className="cmp-chip-in pe-0 pt-1.5">
                    <FileChip
                      name={x.name} mime={x.mime} size={x.size} thumbUrl={x.thumb}
                      warning={x.warning}
                      progress={x.status === "uploading" ? x.progress : undefined} inFlight={x.status === "uploading" ? x.inFlight : undefined}
                      waiting={uploadWaitsForVixi(instance.status, x) ? t("uploadWaitingForVixi") : undefined}
                      error={x.status === "error" ? x.error || true : undefined}
                      onRemove={() => att.remove(x.key)} onRetry={() => att.retry(x.key)}
                      className="me-0.5"
                    />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <label htmlFor="composer" className="sr-only">{helper && targetFull ? ts("messageTo", { goal: targetFull }) : t("messageLabel")}</label>
        <div className="cmp-ta-wrap">
          <textarea
            id="composer" ref={ta} rows={1} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onPaste={onPaste}
            placeholder={placeholder} enterKeyHint="send" autoComplete="off" aria-describedby={helper && targetFull ? "composer-target" : undefined}
            readOnly={shut || undefined} aria-disabled={shut || undefined} data-shut={shut || undefined} data-followup={activeFollowUp ? "true" : undefined}
            style={{ height: MIN_H }}
            className={cx("cmp-ta block w-full resize-none bg-transparent px-4 pb-1.5 pt-3.5 text-fs-16 leading-6 text-text outline-none placeholder:text-faint-text", (helper || activeFollowUp) && "cmp-ta-one", activeFollowUp && "cmp-ta-has-tab")}
          />
          {activeFollowUp && (
            <button
              type="button"
              tabIndex={-1}
              className="cmp-tab-hint"
              data-testid="followup-tab-hint"
              onMouseDown={(e) => { e.preventDefault(); acceptFollowUp(); }}
              onClick={acceptFollowUp}
              aria-label="Tab"
              title="Tab"
            >
              <kbd>Tab</kbd>
            </button>
          )}
        </div>
        <div className="cmp-bar">
          {/* Who you're talking to: the options cross-fade to one "To {helper}" chip in the same place (no reflow). */}
          <div className="ct-stack cmp-optstack">
          <div className={cx("cmp-opts", helper && "is-off")} inert={helper || undefined}>
            <div ref={attachWrap} className="flex shrink-0 items-center sm:relative">
              <button
                ref={attachBtn} type="button" aria-label={t("attach")} aria-haspopup="menu" aria-expanded={attachOpen} title={t("attachTitle")} data-testid="composer-plus"
                onClick={() => setAttachOpen((v) => !v)}
                onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); setAttachOpen(true); } }}
                className="icon-btn cmp-plus"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M12 5v14M5 12h14" /></svg>
              </button>
              <MenuPopover fit open={attachOpen} onClose={closeAttach} anchor={attachWrap} label={t("attach")} className="w-64 max-sm:inset-x-0 max-sm:w-auto">
                {/* One picker on desktop (the Mac app's open panel takes images too); phones keep Files and Photos apart. */}
                <MenuItem icon={<ClipGlyph />} testid="attach-files" onSelect={() => pickFrom(fileInput)}>{touch ? t("filesOnly") : t("filesAndPhotos")}</MenuItem>
                {touch && <MenuItem icon={<ImageGlyph />} testid="attach-photos" onSelect={() => pickFrom(imageInput)}>{t("photos")}</MenuItem>}
                {touch && <MenuItem icon={<CameraGlyph />} testid="attach-camera" onSelect={() => pickFrom(cameraInput)}>{t("takePhoto")}</MenuItem>}
                {/* The phone's own document scanner (Capacitor); the QR hand-off to a phone camera only makes sense on a computer. */}
                {getHost().scan && <MenuItem icon={<LearnGlyph name="doc" className="size-[18px]" />} testid="attach-scan"
                  onSelect={() => { setAttachOpen(false); void nativePick("scan"); }}>{t("scanPages")}</MenuItem>}
                {!touch && getHost().kind !== "mobile" && <MenuItem icon={<LearnGlyph name="camera" className="size-[18px]" />} testid="use-phone-camera" hint={t("phoneCameraHint")}
                  onSelect={() => { setAttachOpen(false); setCamera(true); }}>{t("phoneCamera")}</MenuItem>}
                {!touch && <p className="menu-note">{t("pasteHint")}</p>}
              </MenuPopover>
            </div>
            <PermissionMenu state={perm.state} busy={perm.busy} onChatMode={(m) => void perm.setChatMode(m)} align="start"
              extra={<AnswerTimerSetting client={client} sessionId={sessionId} />} />
            {model.view
              ? <ModelMenu view={model.view} busy={model.busy} onChoice={(tier) => void model.setChoice(tier)}
                  thinking={thinkingSwitchApplies(model.view) ? thinking : undefined} onThinking={thinkingSwitchApplies(model.view) ? toggleThinking : undefined} />
              : (
                <button type="button" aria-pressed={thinking} aria-label={thinking ? t("thinkingOnLabel") : t("thinkingOffLabel")} data-testid="toggle-thinking"
                  title={thinking ? t("thinkingOnTitle") : t("thinkingOffTitle")} onClick={toggleThinking} className="chip">
                  <BulbGlyph on={thinking} /><span className="max-[440px]:sr-only">{thinking ? t("thinkingOn") : t("thinkingOff")}</span>
                </button>
              )}
            {devicePill}
          </div>
          <div className={cx("cmp-target", !helper && "is-off")} inert={!helper || undefined}>
            {/* Only while it can take a message: a finished or unavailable helper's chat says so above. */}
            {helper && targetFull && !target!.finished && !shut && (
              <span className="chip cmp-target-chip" id="composer-target" data-testid="composer-target" title={target!.name}>
                <HelpersGlyph />
                <span className="truncate"><NameInline text={ts("team.to", { name: NAME_MARK })} name={targetName} /></span>
                <button type="button" className="cmp-target-x" aria-label={ts("team.backToVixi")} title={ts("team.backToVixi")} onClick={() => (onExit ?? onBack)?.()}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M7 7l10 10M17 7 7 17" /></svg>
                </button>
              </span>
            )}
          </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {!helper && <ContextRing sessionId={sessionId} modelKey={model.view?.effective ?? null} tier={model.view?.effective ?? null} draft={{ images: imageCount, chars: text.length }} />}
            {canDictate && !streaming && !shut && (
              <button
                type="button" onClick={toggleDictation} data-testid="dictate" aria-pressed={listening}
                aria-label={listening ? t("stopDictation") : t("dictate")} title={listening ? t("stopDictation") : t("dictate")}
                className={cx("icon-btn cmp-mic", listening && "is-rec")}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>
              </button>
            )}
            {/* One button, always in the same place: the arrow sends (or adds to the running turn), the square stops. */}
            <button
              type={showStop ? "button" : "submit"} data-testid="send" data-mode={showStop ? "stop" : "send"} data-ready={showStop || ready}
              aria-label={showStop ? t("stop") : t("send")} title={showStop ? (helper ? ts("team.stopTitle") : t("stopTitle")) : hint ?? (streaming ? te("queueTitle") : t("sendTitle"))}
              disabled={!showStop && !ready} onClick={showStop ? (e) => { e.preventDefault(); onStop(); } : undefined}
              className="cmp-send"
            >
              <svg viewBox="0 0 24 24" className="cmp-send-arrow" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></svg>
              <span className="cmp-send-stop" aria-hidden />
            </button>
          </div>
        </div>
      </div>
      {below && <div className="cmp-below">{below}</div>}
      <p className="cmp-hint mx-auto max-w-[var(--col)] text-center text-fs-12 text-faint-text" data-on={hint !== null || (streaming && !touch) || (helper && !touch) || undefined} data-wait={(waitingOk && streaming && !note) || undefined} aria-live="polite">
        {/* Only what is happening now (uploading, how to stop, who you're talking to). No permanent keyboard cheat sheet. */}
        {hint ?? (streaming && !touch ? te("queueHint", { now: isApplePlatform() ? "⌘↩" : "Ctrl+Enter" }) : helper && !touch && !shut ? <NameIn text={ts("team.hint", { name: NAME_MARK })} name={targetFull} /> : null)}
      </p>

      <input ref={fileInput} type="file" multiple hidden onChange={onPicked} data-testid="composer-file-input" tabIndex={-1} />
      <input ref={imageInput} type="file" accept="image/*" multiple hidden onChange={onPicked} data-testid="composer-image-input" tabIndex={-1} />
      <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={onPicked} tabIndex={-1} />
      {(lmsPicker || lmsLoaded.current) && (
        <Suspense fallback={null}>
          <LmsImportPicker open={lmsPicker} onClose={() => setLmsPicker(false)}
            onImported={(b) => router.push(chatHref(`/app?grade=${encodeURIComponent(b.id)}`))} />
        </Suspense>
      )}
      {(camera || cameraLoaded.current) && (
        <Suspense fallback={null}>
          <CaptureSheet
            open={camera} onClose={() => setCamera(false)} target={{ kind: "chat" }} doneLabel={tc("add")}
            description={t("captureDescription")}
            onDone={async (items) => {
              try { const { captureItemsToFiles } = await import("../../learn/capture/to-files"); att.add(await captureItemsToFiles(client, items)); }
              catch (e) { toast(errorMessage(e), "error"); }
            }}
          />
        </Suspense>
      )}
    </form>
  );
});

