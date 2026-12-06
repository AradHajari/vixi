// Pure helpers for the chat composer (attachments + approval mode). No React, no DOM globals.
import type { ModelChoiceState, ModelTier, ReviewMode, SessionApprovalMode, SessionModelTier } from "@hermes/protocol";
import { uiText } from "./ui-text";

/** Most files one message can carry. */
export const MAX_ATTACHMENTS = 20;
/** Images the assistant sees per message (docs/FILES.md §3); the rest are listed and opened on request. */
export const MODEL_IMAGES = 12;
/** Per-file limit (docs/FILES.md: HERMES_FILES_MAX_BYTES default). */
export const MAX_FILE_BYTES = 512 * 1024 * 1024;

/**
 * "a-very-long-quarterly-report-final.pdf" → "a-very-lon…final.pdf". Keeps the extension and the end of the stem,
 * which is usually what tells files apart (v2, final, dates).
 */
export function truncateMiddle(name: string, max = 28): string {
  const chars = Array.from(name);
  if (chars.length <= max) return name;
  if (max <= 1) return "…";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 8 ? Array.from(name.slice(dot)) : [];
  const budget = max - 1; // the ellipsis
  const tail = Math.max(ext.length + Math.min(4, Math.floor((budget - ext.length) / 3)), Math.floor(budget / 3));
  const head = budget - tail;
  if (head < 1) return chars.slice(0, budget).join("") + "…";
  return chars.slice(0, head).join("") + "…" + chars.slice(chars.length - tail).join("");
}

export interface FileLike { name: string; size: number; type?: string }
export interface Rejection { name: string; reason: "limit" | "too_big" | "empty" }

/** Splits picked/dropped/pasted files into the ones we upload and the ones we refuse, given what is already attached. */
export function acceptFiles<T extends FileLike>(files: readonly T[], existing: number, opts: { max?: number; maxBytes?: number } = {}): { accepted: T[]; rejected: Rejection[] } {
  const max = opts.max ?? MAX_ATTACHMENTS;
  const maxBytes = opts.maxBytes ?? MAX_FILE_BYTES;
  const accepted: T[] = [];
  const rejected: Rejection[] = [];
  for (const f of files) {
    if (f.size > maxBytes) rejected.push({ name: f.name, reason: "too_big" });
    else if (f.size === 0) rejected.push({ name: f.name, reason: "empty" });
    else if (existing + accepted.length >= max) rejected.push({ name: f.name, reason: "limit" });
    else accepted.push(f);
  }
  return { accepted, rejected };
}

/** One calm toast line for refused files, or null. */
export function rejectionMessage(rejected: readonly Rejection[], opts: { max?: number; maxBytes?: string } = {}): string | null {
  if (!rejected.length) return null;
  const max = opts.max ?? MAX_ATTACHMENTS;
  const big = rejected.filter((r) => r.reason === "too_big");
  const empty = rejected.filter((r) => r.reason === "empty");
  const over = rejected.filter((r) => r.reason === "limit").length;
  const parts: string[] = [];
  const size = opts.maxBytes ?? "512 MB";
  if (big.length === 1) parts.push(uiText("chatUi.reject.big", "“{name}” is larger than {size}.", { name: truncateMiddle(big[0]!.name, 32), size }));
  else if (big.length > 1) parts.push(uiText("chatUi.reject.manyBig", "{count} files are larger than {size}.", { count: big.length, size }));
  if (empty.length === 1) parts.push(emptyFileMessage(empty[0]!.name));
  else if (empty.length > 1) parts.push(uiText("chatUi.reject.manyEmpty", "{count} files are empty and were left out.", { count: empty.length }));
  if (over > 0) parts.push(uiText("chatUi.reject.over", "You can attach up to {max} files to one message; {count, plural, one {1 file was left out.} other {# files were left out.}}", { max, count: over }));
  return parts.join(" ");
}

/** "“qa-empty.txt” is empty, so there's nothing to send." (also for the instance's `empty_file` refusal). */
export function emptyFileMessage(name: string): string {
  return uiText("chatUi.reject.empty", "“{name}” is empty, so there’s nothing to send.", { name: truncateMiddle(name, 32) });
}

/** Clipboard images arrive as "image.png": give them a readable, unique-ish name. */
export function pastedName(name: string, mime: string, now = new Date()): string {
  if (name && !/^image\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.test(name)) return name;
  const ext = /^image\/(png|jpeg|gif|webp|bmp|tiff)$/i.exec(mime)?.[1]?.replace("jpeg", "jpg") ?? (name.split(".").pop() || "png");
  const p = (n: number) => String(n).padStart(2, "0");
  return `Pasted image ${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} at ${p(now.getHours())}.${p(now.getMinutes())}.${p(now.getSeconds())}.${ext.toLowerCase()}`;
}

export type UploadStatus = "uploading" | "done" | "error";
/** Send is allowed with text or finished files, and never while a file is still uploading or has failed. */
export function canSend(text: string, items: ReadonlyArray<{ status: UploadStatus }>): boolean {
  if (items.some((i) => i.status !== "done")) return false;
  return text.trim().length > 0 || items.length > 0;
}

// ---------------------------------------------------------------- approval mode

/** The mode in effect: a per-chat override wins over the default. */
export function effectiveMode(defaultMode: ReviewMode, sessionMode: SessionApprovalMode | undefined): ReviewMode {
  return sessionMode ?? defaultMode;
}

/** What a tap on a chat's mode control sends: the mode, unless it already is the chat's OWN mode. A pick equal to the
 * default still sends (it sticks to the chat); null ("Use default") sends only when the chat has its own mode. */
export function chatModePick(pick: SessionApprovalMode, sessionMode: SessionApprovalMode): SessionApprovalMode | undefined {
  return pick === sessionMode ? undefined : pick;
}

/** Compact label for the composer pill. */
export function modePillLabel(mode: ReviewMode): string {
  return mode === "manual" ? "Ask" : mode === "smart" ? "Smart" : "Auto";
}

/** The composer pill hides its word only for the default "Ask"; Smart and Auto always show it (a looser mode is never hidden). */
export function pillShowsWord(mode: ReviewMode, quiet: boolean): boolean {
  return !quiet || mode === "smart" || mode === "auto";
}

/** Menu label of a default mode. */
export function modeLabel(mode: ReviewMode): string {
  return mode === "manual" ? "Ask every time" : mode === "smart" ? "Smart" : "Auto";
}

/** Protocol copy says "Hermes"; the UI says "Vixi". */
export function tutiCopy(s: string): string {
  return s.replace(/Hermes['’]s?(?=\s)/g, "Vixi’s").replace(/\bHermes\b/g, "Vixi");
}

export interface AttachSuggestion { id: string; label: string; prompt: string }
/**
 * Quick prompts for what was just attached (the web version of the phone's "scan to action"). They only fill the
 * composer: nothing is sent or done until you press Send. Photos get image prompts, PDFs and documents get reading
 * prompts, and a mix gets the generic ones.
 */
export function attachSuggestions(files: ReadonlyArray<{ name: string; mime: string }>): AttachSuggestion[] {
  if (!files.length) return [];
  const image = (f: { name: string; mime: string }) => /^image\//i.test(f.mime) || /\.(png|jpe?g|gif|webp|heic|avif|bmp)$/i.test(f.name);
  const allImages = files.every(image);
  const pdf = files.some((f) => /pdf/i.test(f.mime) || /\.pdf$/i.test(f.name));
  if (allImages) return [
    { id: "describe", label: uiText("chatUi.attach.describe.label", "What is this?"), prompt: uiText("chatUi.attach.describe.prompt", "What is in this photo?") },
    { id: "text", label: uiText("chatUi.attach.text.label", "Copy the text"), prompt: uiText("chatUi.attach.text.prompt", "Read all the text in this and give it to me as plain text.") },
    { id: "event", label: uiText("chatUi.attach.event.label", "Add to my calendar"), prompt: uiText("chatUi.attach.event.prompt", "If this has a date, time and place, add it to my calendar and tell me what you added.") },
    { id: "receipt", label: uiText("chatUi.attach.receipt.label", "Pull out the amounts"), prompt: uiText("chatUi.attach.receipt.prompt", "List the items and amounts on this, with the total.") },
  ];
  return [
    { id: "summary", label: uiText("chatUi.attach.summary.label", "Summarize"), prompt: pdf ? uiText("chatUi.attach.summary.prompt", "Summarize this document in a few bullet points.") : uiText("chatUi.attach.summary.promptFiles", "Summarize these files.") },
    { id: "actions", label: uiText("chatUi.attach.actions.label", "Find what I need to do"), prompt: uiText("chatUi.attach.actions.prompt", "List anything in here that I need to do or reply to, with dates.") },
    { id: "extract", label: uiText("chatUi.attach.extract.label", "Extract key details"), prompt: uiText("chatUi.attach.extract.prompt", "Pull out the key names, dates and amounts.") },
  ];
}

/** The thinking toggle (this browser): off = low effort, on = medium, for every model and plan. Sent as `metadata.thinking`. */
const THINKING_KEY = "vixi.thinking";
export function getThinking(): boolean { try { return localStorage.getItem(THINKING_KEY) === "on"; } catch { return false; } }
export function setThinking(on: boolean): void { try { localStorage.setItem(THINKING_KEY, on ? "on" : "off"); } catch { /* blocked storage */ } }
export const thinkingLevel = (): "low" | "medium" => (getThinking() ? "medium" : "low");

/** The composer's model menu: this chat's pick (or the local pick before the chat exists; null = Default) and what the
 *  next message runs on. null when the instance offers no named option (older image, or none on the plan): no pill. */
export interface ModelView { state: ModelChoiceState; choice: SessionModelTier; effective: ModelTier | null }
export function modelView(state: ModelChoiceState, pending: SessionModelTier | undefined, hasSession: boolean): ModelView | null {
  if (!state.tiers.some((x) => x.available)) return null;
  const choice = hasSession ? state.choice : pending ?? null;
  return { state, choice, effective: choice ?? state.default };
}

/** Whether the chat's Thinking switch does anything: not when the model in effect fixes its own level (top plan: Fast thinks low,
 *  Best thinks high; the picker is the only control). */
export function thinkingSwitchApplies(view: ModelView | null): boolean {
  return !(view?.effective && view.state.levels?.[view.effective]);
}

/**
 * An upload chip while the instance is not running (asleep, waking or in line): the edge holds the upload until Vixi is
 * up, so its bar stalls. The chip says why instead of sitting at 67% with no word (QA #40). True only for a chip still
 * uploading whose bytes are not all acknowledged.
 */
export function uploadWaitsForVixi(instanceStatus: string | null | undefined, chip: { status: string; progress?: number }): boolean {
  return chip.status === "uploading" && !!instanceStatus && instanceStatus !== "running" && (chip.progress ?? 0) < 1;
}
