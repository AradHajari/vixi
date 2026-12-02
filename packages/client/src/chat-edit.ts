// Edit an earlier message, branch from it, and talk to Vixi while it works (unit tested in chat-edit.test.ts). Shared by
// the web app (packages/ui) and the phone app. The instance does the transcript work (rewind / branch, upstream's /rewind);
// this is the app's side: which stored message a bubble is, and the queue of messages typed while a turn runs (each waits
// there, editable, and goes when the turn is done; Send now steers one into the running turn).

/** The fields of a chat bubble these helpers read (web UiMessage, phone Turn). */
export interface EditableMessage { id: string; role: string; content: string }

/** A user bubble's stored message id: history bubbles carry it; a bubble sent in this tab has a local id, so it is
 *  matched to the stored history by position among your messages (counted from the newest) and its text. */
export function storedUserId(local: EditableMessage[], stored: EditableMessage[], id: string): number | null {
  const direct = /^\d+$/.test(id) ? Number(id) : null;
  if (direct !== null) return direct;
  const mine = local.filter((m) => m.role === "user");
  const at = mine.findIndex((m) => m.id === id);
  if (at < 0) return null;
  const fromEnd = mine.length - 1 - at;
  const theirs = stored.filter((m) => m.role === "user");
  const hit = theirs[theirs.length - 1 - fromEnd];
  return hit && hit.content === mine[at]!.content && /^\d+$/.test(hit.id) ? Number(hit.id) : null;
}

/** The thread up to (not including) message `id`: what the chat shows right after an edit cut it there. */
export function messagesBefore<M extends { id: string }>(messages: M[], id: string): M[] {
  const i = messages.findIndex((m) => m.id === id);
  return i < 0 ? messages : messages.slice(0, i);
}

/** Why an edit / branch was refused, as a message key (web: app.chat.edit.*); null = show the server's own text. */
export function editRefusal(code: string | undefined): "busy" | "helpersBusy" | "cantEdit" | null {
  if (code === "run_active") return "busy";
  if (code === "helpers_running") return "helpersBusy";
  if (code === "not_rewindable") return "cantEdit";
  return null;
}

/* ---------------- messages typed while Vixi works ---------------- */

/**
 * `queued`: typed while Vixi works: it goes as the next message when Vixi is done, and can be edited, removed or sent now
 * until then. `sending`: Send now, going to the running turn. `delivered`: the turn took it: Vixi reads it before its next
 * action (the call already running finishes, nothing planned after it starts), and it can no longer be changed (a turn that
 * could not take it, e.g. waiting on your OK, leaves it queued). `interrupting`: you picked "Send now": the turn ends at once (no planned step runs; there
 * is no background turn), and this goes next, first.
 */
export type SteerState = "sending" | "delivered" | "queued" | "interrupting";
/** Plus `held` (the web chat): you pressed Stop while it waited; it is not sent until you say so (Send now) or discard it. */
export type HeldSteerState = SteerState | "held";
/** `S`: the states a client uses (the web chat's items can be `held`; the default is what every client knows). */
export interface SteerItem<S extends HeldSteerState = SteerState> {
  id: string; sessionId: string; text: string; state: S;
  /** When you sent it (ms since the epoch): the queue shows it, so you can tell what went out and when. */
  sentAt?: number;
  /** "Send now": goes as the very next message, ahead of anything else queued. */
  now?: boolean;
  /** The running turn already took this text as a steer (it is stored as a user message): never send it a second time. */
  taken?: boolean;
}

let seq = 0;
export function steerItem(sessionId: string, text: string, state: SteerState = "sending"): SteerItem {
  return { id: `st${Date.now().toString(36)}${(seq++).toString(36)}`, sessionId, text: text.trim(), state, sentAt: Date.now() };
}

type AnyItem = SteerItem<HeldSteerState>;

export function setSteerState<I extends AnyItem>(list: I[], id: string, state: SteerState): I[] {
  return list.map((x) => (x.id === id ? { ...x, state } as I : x));
}

export function removeSteer<I extends AnyItem>(list: I[], id: string): I[] {
  return list.filter((x) => x.id !== id);
}

/** "Send now" on an item (delivered or queued): the turn is being ended for it; it goes first once the turn is over. */
export function markSendNow<I extends AnyItem>(list: I[], id: string): I[] {
  return list.map((x) => (x.id === id && x.state !== "sending" ? { ...x, state: "interrupting", now: true, ...(x.state === "delivered" ? { taken: true } : {}) } as I : x));
}

/** Can this item still be sent now? (Not while it is on its way to the turn, and not twice.) */
export function canSendNow(x: AnyItem): boolean {
  return x.state === "delivered" || x.state === "queued" || x.state === "held";
}

/**
 * You pressed Stop: nothing waiting in this chat goes out by itself afterwards. Queued items (and a "Send now" whose turn
 * was stopped before it could hand over) become `held`, shown as "Not sent" with Send now / Discard. Items still on their
 * way (`sending`) or with the turn (`delivered`) are left to the turn's end, which queues what it did not read; call this
 * again on that result. One the turn already stored as a steer (`taken`) is dropped: it is in the transcript.
 * `waiting`: only the texts that were waiting when Stop was pressed (a message typed after Stop still goes next). The
 * turn's `pending` text can join several of them, so an item whose text contains a waiting one counts too.
 */
export function holdSteers(list: AnyItem[], sessionId: string, waiting?: ReadonlySet<string>): AnyItem[] {
  return list.flatMap((x) => {
    if (x.sessionId !== sessionId || (waiting && ![...waiting].some((w) => x.text.includes(w)))) return [x];
    if (x.state === "queued") return [{ ...x, state: "held" as const, now: undefined }];
    if (x.state === "interrupting") return x.taken ? [] : [{ ...x, state: "held" as const, now: undefined }];
    return [x];
  });
}

/** Send now on a held item once the chat is idle: it goes as the next message, first in line. */
export function releaseHeld(list: AnyItem[], id: string): AnyItem[] {
  return list.map((x) => (x.id === id && x.state === "held" ? { ...x, state: "queued", now: true } : x));
}

/** Takes `text` out of `pending` when it is one of its newline-joined steers (a whole line, never a substring of another steer). */
function takeSteer(pending: string, text: string): string | null {
  if (!text) return null;
  for (let at = pending.indexOf(text); at >= 0; at = pending.indexOf(text, at + 1)) {
    const end = at + text.length;
    if ((at === 0 || pending[at - 1] === "\n") && (end === pending.length || pending[end] === "\n")) return (pending.slice(0, at) + pending.slice(end)).replace(/^\n|\n$/g, "").replace(/\n\n/g, "\n");
  }
  return null;
}

/**
 * The chat's turn ended. What it read is in the transcript now (delivered items go); text the turn took but never read
 * comes back on its terminal event (`pending`, the unread steers joined by newlines). Each item that stands in `pending` is
 * queued AS ITSELF (matched line by line, never as a substring of another steer), so two steers go out as two messages,
 * not as one merged "A\nB", and none is replaced by a guess. Items still `sending` when the turn ended had no run to go to:
 * queued too. "Send now" items go first.
 * `cancelled`: the turn ended `run.cancelled` by Send now (not by the person's Stop). A delivered steer the turn read but
 * never answered is queued again (`taken`: the queue checks the stored transcript for an answer to it before sending), where
 * it used to be dropped as "in the transcript": the person's message was then neither answered nor sent again.
 */
export function steersAfterTurn<I extends AnyItem>(list: I[], sessionId: string, pending: string | null, cancelled = false): I[] {
  // Only the tab that wrote the text may queue it again. Every tab following the run gets `pending` on the terminal event;
  // one that holds no item for it (another device's steer) must not send it, or the message goes out twice.
  let rest = pending;
  const inPending = new Map<string, boolean>();
  if (rest) {
    for (const x of list) {
      if (x.sessionId !== sessionId) continue;
      const left = takeSteer(rest, x.text);
      if (left !== null) { inPending.set(x.id, true); rest = left; }
    }
  }
  const out: I[] = [];
  for (const x of list) {
    const stands = inPending.get(x.id) === true;
    if (x.sessionId !== sessionId) out.push(x);
    else if (x.state === "queued" || x.state === "held") out.push(x);
    else if (x.state === "interrupting") out.push({ ...x, state: "queued" } as I);   // (the queue checks a `taken` one against the transcript before it sends it again)
    else if (x.state === "delivered") out.push({ ...x, state: "queued", taken: !stands || x.taken } as I);   // read but maybe never answered (a steer that cut a tool call, then the turn ended): the queue checks the transcript and drops it when it was answered
    else if (x.state === "sending") out.push({ ...x, state: "queued" } as I);
  }
  return [...out.filter((x) => x.now && x.sessionId === sessionId), ...out.filter((x) => !(x.now && x.sessionId === sessionId))];
}

/** What the queue above the composer lists for a chat: everything not yet with the turn. A `delivered` steer is in the
 *  transcript as the person's message (the turn accepted it), so it is no longer a queued message with Send now. */
export function queuedSteers<I extends AnyItem>(list: I[], sessionId: string | null): I[] {
  return sessionId ? list.filter((x) => x.sessionId === sessionId && x.state !== "delivered") : [];
}

/** The next message to send once the chat is idle: a "Send now" item first, else its oldest queued item. Nothing while
 *  you edit one of this chat's queued messages (`editing`: its id), so the line keeps its order. */
export function nextQueued<I extends AnyItem>(list: I[], sessionId: string | null, editing?: string | null): I | null {
  if (!sessionId) return null;
  const mine = list.filter((x) => x.sessionId === sessionId && x.state === "queued");
  if (editing && mine.some((x) => x.id === editing)) return null;
  return mine.find((x) => x.now) ?? mine[0] ?? null;
}

/** A queued message edited in place: it keeps its place in line; emptied, it leaves the queue. */
export function editSteer<I extends AnyItem>(list: I[], id: string, text: string): I[] {
  const t = text.trim();
  if (!t) return removeSteer(list, id);
  return list.map((x) => (x.id === id && (x.state === "queued" || x.state === "held") ? { ...x, text: t } : x));
}

/** What a reload keeps: the messages still waiting (queued, or held after a Stop). One on its way to the turn is not
 *  kept: the turn has it, or gives it back as `pending_steer`. */
export function steersToKeep(list: AnyItem[]): AnyItem[] {
  return list.filter((x) => x.state === "queued" || x.state === "held");
}

/** The kept queue read back (from storage: anything malformed is dropped). */
export function restoreSteers(raw: unknown): SteerItem<HeldSteerState>[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x) => {
    const o = x as Partial<SteerItem<HeldSteerState>> | null;
    if (!o || typeof o.id !== "string" || typeof o.sessionId !== "string" || typeof o.text !== "string" || !o.text.trim()) return [];
    if (o.state !== "queued" && o.state !== "held") return [];
    return [{ id: o.id, sessionId: o.sessionId, text: o.text, state: o.state, ...(typeof o.sentAt === "number" ? { sentAt: o.sentAt } : {}), ...(o.now ? { now: true } : {}), ...(o.taken ? { taken: true } : {}) }];
  });
}

/**
 * Was `text` (a steer the turn read before Send now ended it) already answered? True when the newest stored row with these words
 * is a user row followed by a non-empty assistant answer: the interrupted turn did answer it, so queueing it again would show the
 * message twice and answer it twice (staging check 2026-11-23). Rows are the chat's stored messages, oldest first.
 */
export function steerAnswered(rows: ReadonlyArray<{ role: string; content: unknown; display_kind?: string | null }>, text: string): boolean {
  const want = text.replace(/\s+/g, " ").trim();
  const str = (c: unknown) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (typeof p === "string" ? p : (p as { text?: string })?.text ?? "")).join("") : "");
  const isSteerRow = (r: { content: unknown; display_kind?: string | null }) => r.display_kind === "steer" || str(r.content).startsWith("[OUT-OF-BAND USER MESSAGE");
  let at = -1;
  rows.forEach((r, i) => { if (r.role === "user" && str(r.content).replace(/\s+/g, " ").includes(want)) at = i; });
  if (at < 0) return false;
  // Its answer is an assistant row after it and before the next message the person sent (another steer row still counts as the
  // same turn): an answer that comes after a LATER message belongs to that message, not to this steer.
  for (const r of rows.slice(at + 1)) {
    if (r.role === "user" && !isSteerRow(r)) return false;
    if (r.role === "assistant" && str(r.content).trim() !== "" && !/^\s*Operation interrupted:/.test(str(r.content))) return true;
  }
  return false;
}
