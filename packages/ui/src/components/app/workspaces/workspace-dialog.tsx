"use client";
// New workspace / Edit workspace: name, emoji, colour, kind and goal. Creating can move chats in (`sessionIds`).
import { useEffect, useId, useState, type FormEvent } from "react";
import { HermesApiError, type WorkspaceDetail, type WorkspaceSummary } from "@hermes/client";
import { errorMessage } from "../../../lib/hermes";
import {
  EMOJI_CHOICES, GOAL_MAX, NAME_MAX, WORKSPACE_COLORS, WORKSPACE_KINDS, blankDraft, draftValid, withKind, type WorkspaceDraft,
} from "../../../lib/workspaces-ui";
import { useT } from "../../i18n/provider";
import { ErrorBox, Modal, Spinner } from "../../ui";
import { useWorkspaces } from "./use-workspaces";
import "./ws.css";

export function WorkspaceDialog({ open, onClose, edit, sessionIds, initialName, onDone }: {
  open: boolean; onClose: () => void;
  /** Edit this workspace instead of creating one. */
  edit?: WorkspaceSummary | null;
  /** Chats to move into the new workspace. */
  sessionIds?: string[];
  initialName?: string;
  onDone?: (w: WorkspaceDetail) => void;
}) {
  const t = useT("app.workspaces");
  const { store } = useWorkspaces();
  const id = useId();
  const [d, setD] = useState<WorkspaceDraft>(() => blankDraft(initialName));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setErr(null); setBusy(false);
    setD(edit ? { name: edit.name, emoji: edit.emoji, color: edit.color, kind: edit.kind, goal: edit.goal } : blankDraft(initialName));
  }, [open, edit, initialName]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!draftValid(d) || busy) return;
    setBusy(true); setErr(null);
    const body = { name: d.name.trim(), emoji: d.emoji, color: d.color, kind: d.kind, goal: d.goal.trim() };
    try {
      const w = edit ? await store.update(edit.id, body) : await store.create({ ...body, ...(sessionIds?.length ? { sessionIds } : {}) });
      onDone?.(w);
      onClose();
    } catch (x) {
      setErr(x instanceof HermesApiError && x.code === "limit" ? t("dialog.limit") : errorMessage(x));
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open} onClose={onClose} title={edit ? t("dialog.editTitle") : t("dialog.newTitle")}
      description={edit ? undefined : sessionIds?.length ? t("dialog.newWithChats", { count: sessionIds.length }) : t("dialog.newDescription")}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>{t("cancel")}</button>
          <button type="submit" form={`${id}-f`} className="btn btn-primary" disabled={!draftValid(d) || busy} data-testid="ws-dialog-submit">
            {busy && <Spinner />}{edit ? t("dialog.save") : t("dialog.create")}
          </button>
        </>
      }
    >
      <form id={`${id}-f`} onSubmit={submit} className="grid gap-5" data-testid="ws-dialog">
        <div>
          <label className="label" htmlFor={`${id}-name`}>{t("dialog.name")}</label>
          <input
            id={`${id}-name`} className="input" autoFocus maxLength={NAME_MAX} value={d.name} placeholder={t("dialog.namePlaceholder")}
            onChange={(e) => setD({ ...d, name: e.target.value })} data-testid="ws-name"
          />
        </div>
        <fieldset>
          <legend className="label">{t("dialog.kind")}</legend>
          <div className="wks-kinds" role="radiogroup" aria-label={t("dialog.kind")}>
            {WORKSPACE_KINDS.map((k) => (
              <button key={k} type="button" role="radio" className="chip chip-filter" aria-checked={d.kind === k} onClick={() => setD(withKind(d, k))}>{t(`kind.${k}`)}</button>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="label">{t("dialog.emoji")}</legend>
          <div className="wks-emojis" role="radiogroup" aria-label={t("dialog.emoji")}>
            {EMOJI_CHOICES.map((em) => (
              <button key={em} type="button" role="radio" aria-checked={d.emoji === em} aria-label={em} onClick={() => setD({ ...d, emoji: em })}>{em}</button>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="label">{t("dialog.color")}</legend>
          <div className="wks-swatches" role="radiogroup" aria-label={t("dialog.color")}>
            {WORKSPACE_COLORS.map((c, i) => (
              <button key={c} type="button" role="radio" aria-checked={d.color === c} aria-label={t("dialog.colorN", { n: i + 1 })}
                style={{ ["--ws-c" as string]: c }} onClick={() => setD({ ...d, color: c })} />
            ))}
          </div>
        </fieldset>
        <div>
          <label className="label" htmlFor={`${id}-goal`}>{t("dialog.goal")}</label>
          <textarea
            id={`${id}-goal`} className="textarea" maxLength={GOAL_MAX} rows={2} value={d.goal} placeholder={t("dialog.goalPlaceholder")}
            onChange={(e) => setD({ ...d, goal: e.target.value })}
          />
        </div>
        {err && <ErrorBox>{err}</ErrorBox>}
      </form>
    </Modal>
  );
}
