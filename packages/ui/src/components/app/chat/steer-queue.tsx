"use client";
// Messages you sent while Vixi was working (@hermes/client chat-edit.ts), above the composer until the turn has them.
// Codex-style queue: by default Vixi reads a message before its next action (upstream steer: the call already running
// finishes, nothing planned after it starts). "Send now" ends the current turn at once (nothing more it planned runs, no
// background turn) and sends the message as the next turn, first. Each row shows when you sent it.
// Sending: going to Vixi now. Delivered: Vixi reads it before its next action. Queued: the turn could not take it, so it
// goes when Vixi is done (or at the next step, or now) and can still be edited or removed. Interrupting: Send now was
// pressed and the turn is ending. Held: you pressed Stop while it waited, so it was not sent
// ("Not sent"); it goes only on Send now, or is discarded.
import type { HeldSteerState, SteerItem } from "@hermes/client";
import { useT } from "../../i18n/provider";
import { UiGlyph } from "./tool-icons";

export function SteerQueue({ items, streaming, waitingOk = false, onEdit, onRemove, onSendNow, onNextStep }: {
  items: SteerItem<HeldSteerState>[]; streaming: boolean;
  /** Vixi is waiting on your approval: a message sent now is read only after you answer that card. */
  waitingOk?: boolean;
  onEdit: (id: string) => void; onRemove: (id: string) => void; onSendNow: (id: string) => void; onNextStep: (id: string) => void;
}) {
  const t = useT("app.chat.edit");
  if (!items.length) return null;
  return (
    <ul className="ct-rail" aria-label={t("queueLabel")} data-testid="steer-queue">
      {items.map((x) => (
        <li key={x.id} className="ct-rail-row vx-fade" data-state={x.state} data-now={x.now || undefined} data-testid="steer-item">
          <span aria-hidden className={x.state === "queued" && !x.now ? "dot text-faint" : "dot text-accent"} data-live={x.state === "sending" || x.state === "interrupting" || undefined} />
          <span className="ct-rail-text" title={x.text}>{x.text}</span>
          {x.sentAt ? <time className="ct-rail-meta tabular-nums max-[480px]:hidden" dateTime={new Date(x.sentAt).toISOString()} data-testid="steer-sent-at">{new Date(x.sentAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time> : null}
          <span className="ct-rail-meta max-[480px]:hidden" role="status">
            {x.state === "sending" ? t("steerSending")
              : (x.state === "delivered" || x.state === "queued") && waitingOk && !x.now ? t("steerWaitingOk")
              : x.state === "delivered" ? t("steerDelivered")
              : x.state === "interrupting" ? t("steerInterrupting")
              : x.state === "held" ? t("steerHeld")
              : x.now ? t("steerNext") : t("steerQueued")}
          </span>
          <span className="flex shrink-0 items-center">
            {streaming && (x.state === "delivered" || x.state === "queued") && !x.now && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onSendNow(x.id)}
                title={t("sendNowTitle")} aria-label={`${t("sendNow")}: ${t("sendNowTitle")}`} data-testid="steer-send-now">
                {t("sendNow")}
              </button>
            )}
            {x.state === "held" && (
              <>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onSendNow(x.id)} title={t("heldSendTitle")} data-testid="steer-held-send">{t("sendNow")}</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onRemove(x.id)} data-testid="steer-held-discard">{t("discard")}</button>
              </>
            )}
            {x.state === "queued" && (
              <>
                {streaming && !x.now && (
                  <button type="button" className="btn btn-ghost btn-sm max-[480px]:hidden" onClick={() => onNextStep(x.id)} title={t("nextStepTitle")} data-testid="steer-next-step">{t("nextStep")}</button>
                )}
                <button type="button" className="icon-btn icon-btn-sm" onClick={() => onEdit(x.id)} aria-label={t("edit")} title={t("edit")} data-testid="steer-edit">
                  <UiGlyph name="edit" />
                </button>
                <button type="button" className="icon-btn icon-btn-sm" onClick={() => onRemove(x.id)} aria-label={t("remove")} title={t("remove")} data-testid="steer-remove">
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
