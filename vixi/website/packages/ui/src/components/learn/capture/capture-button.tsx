"use client";
// A button that opens the phone-camera QR sheet (capture-sheet.tsx) for a submission or a bulk scan. The photos come
// back in capture order; their blob keys stay valid for `POST /edu/assignments/:id/submissions` and bulk drafts.
import { useState } from "react";
import type { CaptureItem, CaptureTarget } from "@hermes/protocol";
import { cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { LearnGlyph } from "../ui/glyphs";
import { CaptureSheet } from "./capture-sheet";

export interface CaptureButtonProps {
  target: Extract<CaptureTarget, { kind: "submission" | "bulk" | "study_set" }>;
  /** The photos the user added, in the order they were taken. */
  onItems: (items: CaptureItem[]) => void | Promise<void>;
  label?: string;
  title?: string;
  description?: string;
  doneLabel?: string;
  className?: string;
}

export function CaptureButton({ target, onItems, label, title, description, doneLabel, className }: CaptureButtonProps) {
  const t = useT("app.learn.capture.button");
  const cm = useT("app.common");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={cx("btn btn-secondary", className)} onClick={() => setOpen(true)} data-testid="capture-open">
        <LearnGlyph name="camera" className="size-4" />{label ?? t("label")}
      </button>
      <CaptureSheet open={open} onClose={() => setOpen(false)} target={target} title={title} doneLabel={doneLabel ?? cm("add")}
        description={description ?? (target.kind === "bulk" ? t("descriptionBulk") : t("description"))}
        onDone={(items) => onItems([...items].sort((a, b) => a.ord - b.ord))} />
    </>
  );
}
