"use client";
// Class invites: a teacher's invite never enrolls an existing account by itself (control: GET /v1/edu/invites,
// POST /v1/edu/classes/:id/invite/accept|decline). An app-wide notice lists them; the person answers in a sheet.
import { useCallback, useEffect, useState } from "react";
import type { ClassInvite } from "@hermes/protocol";
import { errorMessage } from "../../lib/hermes";
import { useAppToast } from "../app/app-root";
import { Icon } from "../app/icons";
import { useT } from "../i18n/provider";
import { Modal, Spinner } from "../ui";
import { useEdu } from "./ui/hooks";
import { afterAnswer, inviteNotice } from "./invites-logic";

export function ClassInvitesBanner() {
  const t = useT("app.learn.invites");
  const edu = useEdu();
  const [invites, setInvites] = useState<ClassInvite[]>([]);
  const [open, setOpen] = useState<ClassInvite | null>(null);
  // Opens its own height on the next frame, so the page below slides down instead of jumping.
  const [shown, setShown] = useState(false);
  const load = useCallback(() => edu.invites().then(setInvites, () => { /* not a student account, or offline: nothing to show */ }), [edu]);
  useEffect(() => {
    void load();
    const onFocus = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onFocus);
    return () => document.removeEventListener("visibilitychange", onFocus);
  }, [load]);
  const notice = inviteNotice(invites);
  useEffect(() => {
    if (!notice) { setShown(false); return; }
    const r = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(r);
  }, [notice]);
  const first = invites[0];
  return (
    <>
      {notice && first && (
        <div className="vx-collapse flex-none" data-open={shown}><div>
          <div role="status" data-testid="class-invite-banner" className="banner mx-3 mt-2">
            <Icon name="learn" className="size-4" />
            <span className="banner-text">
              {notice === "one"
                ? (first.teacher ? t("oneFrom", { teacher: first.teacher, name: first.name }) : t("one", { name: first.name }))
                : t("many", { count: invites.length })}
            </span>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen(first)} data-testid="class-invite-review">{t("review")}</button>
          </div>
        </div></div>
      )}
      <InviteSheet invite={open} more={invites.length - 1} onClose={() => setOpen(null)}
        onAnswered={(classId) => { const { rest, next } = afterAnswer(invites, classId); setInvites(rest); setOpen(next); }} />
    </>
  );
}

function InviteSheet({ invite, more, onClose, onAnswered }: { invite: ClassInvite | null; more: number; onClose: () => void; onAnswered: (classId: string) => void }) {
  const t = useT("app.learn.invites");
  const edu = useEdu();
  const { toast } = useAppToast();
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  async function answer(a: "accept" | "decline") {
    if (!invite) return;
    setBusy(a);
    try {
      await edu.answerInvite(invite.classId, a);
      toast(a === "accept" ? t("joined", { name: invite.name }) : t("declined", { name: invite.name }), a === "accept" ? "success" : "info");
      onAnswered(invite.classId);
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }
  const ta = invite?.role === "ta";
  return (
    <Modal open={!!invite} onClose={onClose} size="sm" title={invite ? t("title", { name: invite.name }) : ""}
      description={invite ? (invite.teacher ? t(ta ? "descTaFrom" : "descStudentFrom", { teacher: invite.teacher }) : t(ta ? "descTa" : "descStudent")) : undefined}
      footer={<>
        <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={() => void answer("decline")} data-testid="class-invite-decline">
          {busy === "decline" && <Spinner className="size-3.5" />}{t("decline")}
        </button>
        <button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => void answer("accept")} data-testid="class-invite-accept" data-autofocus>
          {busy === "accept" && <Spinner className="size-3.5" />}{t("accept")}
        </button>
      </>}>
      {invite && (
        <div className="space-y-3 text-sm" data-testid="class-invite-sheet">
          {invite.subject && <p className="text-muted">{invite.subject}</p>}
          <ul className="space-y-2">
            <li className="flex gap-2.5"><Icon name="people" className="mt-0.5 size-4 shrink-0 text-muted" />{t("seeWork")}</li>
            <li className="flex gap-2.5"><Icon name="learn" className="mt-0.5 size-4 shrink-0 text-muted" />{t("rules")}</li>
            <li className="flex gap-2.5"><Icon name="lock" className="mt-0.5 size-4 shrink-0 text-muted" />{t("private")}</li>
          </ul>
          <p className="field-help">{t("declineHelp")}</p>
          {more > 0 && <p className="field-help">{t("more", { count: more })}</p>}
        </div>
      )}
    </Modal>
  );
}
