"use client";
// Messages you sent while Vixi was working (@hermes/client chat-edit.ts), above the composer, oldest first. Each waits
// here and goes as the next message when Vixi is done (one per turn); until then it can be edited in place, removed, or
// sent now: Send now steers it into the running turn (upstream steer: the call already running finishes, nothing planned
// after it starts, and Vixi answers it first). Held: you pressed Stop while it waited, so it was not sent ("Not sent");
// it goes only on Send now, or is discarded.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { HeldSteerState, SteerItem } from "@hermes/client";
import { useT } from "../../i18n/provider";
import { UiGlyph } from "./tool-icons";

export function SteerQueue({ items, streaming, waitingOk = false, editing, onEdit, onSave, onCancelEdit, onRemove, onSendNow }: {
  items: SteerItem<HeldSteerState>[]; streaming: boolean;
  /** Vixi is waiting on your approval: a queued message goes only after you answer that card. */
  waitingOk?: boolean;
  /** The id of the item being edited in place (the queue waits for it). */
  editing: string | null;
  onEdit: (id: string) => void; onSave: (id: string, text: string) => void; onCancelEdit: () => void;
  onRemove: (id: string) => void; onSendNow: (id: string) => void;
}) {
  const t = useT("app.chat.edit");
  if (!items.length) return null;
  return (
    <ul className="ct-rail" aria-label={t("queueLabel")} data-testid="steer-queue">
      {items.map((x) => x.id === editing && x.state === "queued"
        ? <EditRow key={x.id} item={x} onSave={onSave} onCancel={onCancelEdit} />
        : (
        <li key={x.id} className="ct-rail-row vx-fade" data-state={x.state} data-now={x.now || undefined} data-testid="steer-item">
          <span aria-hidden className={x.state === "queued" && !x.now ? "dot text-faint" : "dot text-accent"} data-live={x.state === "sending" || x.state === "interrupting" || undefined} />
          <span className="ct-rail-text" title={x.text}>{x.text}</span>
          {x.sentAt ? <time className="ct-rail-meta tabular-nums max-[480px]:hidden" dateTime={new Date(x.sentAt).toISOString()} data-testid="steer-sent-at">{new Date(x.sentAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time> : null}
          <span className="ct-rail-meta max-[640px]:hidden" role="status">
            {x.state === "sending" ? t("steerSending")
              : x.state === "queued" && waitingOk && !x.now ? t("steerWaitingOk")
              : x.state === "delivered" ? t("steerDelivered")
              : x.state === "interrupting" ? t("steerInterrupting")
              : x.state === "held" ? t("steerHeld")
              : x.now ? t("steerNext") : t("steerQueued")}
          </span>
          <span className="flex shrink-0 items-center">
            {x.state === "held" && (
              <>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onSendNow(x.id)} title={t("heldSendTitle")} data-testid="steer-held-send">{t("sendNow")}</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onRemove(x.id)} data-testid="steer-held-discard">{t("discard")}</button>
              </>
            )}
            {x.state === "queued" && (
              <>
                {streaming && !x.now && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => onSendNow(x.id)}
                    title={t("sendNowTitle")} aria-label={`${t("sendNow")}: ${x.text}`} data-testid="steer-send-now">
                    {t("sendNow")}
                  </button>
                )}
                <button type="button" className="icon-btn icon-btn-sm" onClick={() => onEdit(x.id)} aria-label={`${t("edit")}: ${x.text}`} title={t("edit")} data-testid="steer-edit">
                  <UiGlyph name="edit" />
                </button>
                <button type="button" className="icon-btn icon-btn-sm" onClick={() => onRemove(x.id)} aria-label={`${t("remove")}: ${x.text}`} title={t("remove")} data-testid="steer-remove">
                  <UiGlyph name="x" />
                </button>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A queued message edited in place: Enter saves, Shift+Enter is a new line, Esc cancels. It keeps its place in line. */
function EditRow({ item, onSave, onCancel }: { item: SteerItem<HeldSteerState>; onSave: (id: string, text: string) => void; onCancel: () => void }) {
  const t = useT("app.chat.edit");
  const [text, setText] = useState(item.text);
  const ta = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, []);
  // Grows with what is typed (a long line wraps on a phone), up to the CSS max-height.
  useLayoutEffect(() => { const el = ta.current; if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }, [text]);
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onSave(item.id, text); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onCancel(); }
  };
  return (
    <li className="ct-rail-row ct-rail-edit vx-fade" data-state="editing" data-testid="steer-editing">
      <textarea ref={ta} className="ct-rail-input" value={text} rows={1} onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
        aria-label={t("editQueued")} data-testid="steer-edit-input" />
      <span className="flex shrink-0 items-center gap-1 self-end">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel} data-testid="steer-edit-cancel">{t("cancel")}</button>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => onSave(item.id, text)} disabled={!text.trim()} data-testid="steer-edit-save">{t("save")}</button>
      </span>
    </li>
  );
}
