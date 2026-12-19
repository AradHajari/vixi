import { useEffect, useId, useRef } from "react";

import { clamp01 } from "./format.ts";

export function WeightBar({ weight }: { readonly weight: number }) {
  return (
    <span aria-hidden className="vm-weight">
      <span className="vm-weight-fill" style={{ width: `${Math.round(clamp01(weight) * 100)}%` }} />
    </span>
  );
}

export function PinIcon() {
  return (
    <svg aria-hidden className="vm-icon" viewBox="0 0 16 16" fill="currentColor">
      <path d="M9.8 1.5 14.5 6.2l-1.1 1.1-1-.3-2.5 2.5.3 2.8-1.1 1.1-2.6-2.6L3 14.3 1.7 13l3.5-3.5-2.6-2.6 1.1-1.1 2.8.3L9 3.6l-.3-1z" />
    </svg>
  );
}

export function Sparkline({
  series,
  label,
}: {
  readonly series: ReadonlyArray<{ readonly at: number; readonly weight: number }>;
  readonly label: string;
}) {
  const weights = series.map((point) => point.weight);
  if (series.length < 2 || Math.max(...weights) - Math.min(...weights) < 0.02) return null;
  const first = series[0]!.at;
  const span = Math.max(1, series.at(-1)!.at - first);
  const points = series
    .map((point) => `${((point.at - first) / span) * 100},${(1 - clamp01(point.weight)) * 24 + 2}`)
    .join(" ");
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox="0 0 100 28"
      preserveAspectRatio="none"
      className="vm-sparkline"
    >
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** Native modal dialog: focus trap and Escape come from the browser. */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  busy,
  onConfirm,
  onClose,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly busy: boolean;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens and closes the native <dialog> in the top layer
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="vm-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h2 id={titleId} className="vm-dialog-title">
        {title}
      </h2>
      <p className="vm-dialog-text">{description}</p>
      <div className="vm-dialog-actions">
        <button type="button" className="vm-button" disabled={busy} onClick={onClose}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className="vm-button vm-button-danger"
          disabled={busy}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
