"use client";
// Renders askConfirm() requests as the styled Modal. One dialog at a time; concurrent requests queue.
import { useCallback, useEffect, useRef, useState } from "react";
import { registerConfirmHost, type ConfirmOptions } from "../../lib/confirm";
import { uiText } from "../../lib/ui-text";
import { Modal } from "../ui";

interface Pending { o: ConfirmOptions; resolve: (v: boolean) => void }

export function ConfirmHost() {
  const [cur, setCur] = useState<Pending | null>(null);
  const queue = useRef<Pending[]>([]);
  const curRef = useRef<Pending | null>(null);
  curRef.current = cur;
  const [open, setOpen] = useState(false);
  const show = useCallback((p: Pending | null) => { setCur(p); setOpen(!!p); }, []);

  useEffect(() => {
    registerConfirmHost((o) => new Promise<boolean>((resolve) => {
      const p = { o, resolve };
      if (curRef.current) queue.current.push(p); else show(p);
    }));
    return () => { registerConfirmHost(null); queue.current.splice(0).forEach((p) => p.resolve(false)); curRef.current?.resolve(false); };
  }, [show]);

  const answer = (v: boolean) => {
    const p = curRef.current;
    if (!p) return;
    p.resolve(v);
    setOpen(false);
    // Let the exit fade finish before the next question opens.
    setTimeout(() => show(queue.current.shift() ?? null), 240);
  };

  return (
    <Modal
      open={open && !!cur} size="sm" onClose={() => answer(false)}
      title={cur?.o.title ?? ""} description={cur?.o.body}
      footer={<>
        {/* Where the keyboard starts: on the answer for an ordinary question (Enter says yes), on Cancel when the answer
            deletes or cannot be undone (Enter never destroys by accident). Before, focus sat on the close button. */}
        <button type="button" className="btn btn-ghost" data-autofocus={cur?.o.danger ? "" : undefined} data-testid="confirm-cancel" onClick={() => answer(false)}>{uiText("confirm.cancel", "Cancel")}</button>
        <button type="button" className={cur?.o.danger ? "btn btn-danger" : "btn btn-primary"} data-autofocus={cur?.o.danger ? undefined : ""} data-testid="confirm-ok" onClick={() => answer(true)}>{cur?.o.confirmLabel ?? uiText("confirm.ok", "Continue")}</button>
      </>}
    />
  );
}
