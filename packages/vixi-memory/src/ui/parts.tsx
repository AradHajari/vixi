import { useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";

import { clamp01 } from "./format.ts";
import { Icon } from "./icons.tsx";

export function WeightBar({ weight }: { readonly weight: number }) {
  return (
    <span aria-hidden className="vm-weight">
      <span className="vm-weight-fill" style={{ width: `${Math.round(clamp01(weight) * 100)}%` }} />
    </span>
  );
}

export function Sparkline({
  series,
  label,
}: {
  readonly series: ReadonlyArray<{ readonly at: number; readonly weight: number }>;
  readonly label: string;
}) {
  const gradientId = useId();
  const weights = series.map((point) => point.weight);
  if (series.length < 2 || Math.max(...weights) - Math.min(...weights) < 0.02) return null;
  const first = series[0]!.at;
  const span = Math.max(1, series.at(-1)!.at - first);
  const points = series
    .map((point) => `${((point.at - first) / span) * 100},${(1 - clamp01(point.weight)) * 36 + 2}`)
    .join(" ");
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox="0 0 100 40"
      preserveAspectRatio="none"
      className="vm-sparkline"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.28" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,40 ${points} 100,40`} fill={`url(#${gradientId})`} />
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** The checkbox inside keeps the keyboard and the label. */
export function Switch({
  checked,
  onChange,
}: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <span className="vm-switch">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span />
    </span>
  );
}

export function Range({
  value,
  min,
  max,
  step,
  label,
  valueText,
  className,
  onChange,
}: {
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  /** Leave out inside a `<label>`. */
  readonly label?: string | undefined;
  readonly valueText?: string | undefined;
  readonly className?: string | undefined;
  readonly onChange: (value: number) => void;
}) {
  const progress = max > min ? clamp01((value - min) / (max - min)) : 0;
  return (
    <input
      type="range"
      className={className ? `vm-range ${className}` : "vm-range"}
      style={{ "--vm-progress": progress } as CSSProperties}
      min={min}
      max={max}
      step={step}
      value={value}
      aria-label={label}
      aria-valuetext={valueText}
      onChange={(event) => onChange(Number(event.currentTarget.value))}
    />
  );
}

/** A native select drawn as a capsule. */
export function Select({
  value,
  label,
  onChange,
  children,
}: {
  readonly value: string;
  /** Leave out inside a `<label>`. */
  readonly label?: string | undefined;
  readonly onChange: (value: string) => void;
  readonly children: ReactNode;
}) {
  return (
    <span className="vm-select">
      <select
        value={value}
        aria-label={label}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {children}
      </select>
      <Icon name="chevron" />
    </span>
  );
}

export function Key({ children }: { readonly children: string }) {
  return (
    <kbd aria-hidden className="vm-key">
      {children}
    </kbd>
  );
}

export function PageHeading({
  title,
  children,
}: {
  readonly title: string;
  readonly children?: ReactNode;
}) {
  return (
    <header className="vm-page-heading">
      <h2 className="vm-page-title">{title}</h2>
      {children}
    </header>
  );
}

const ARMED_MS = 8000;

/** The first press of a destructive button only arms it; it disarms by itself. */
export function useArmed(): readonly [boolean, (armed: boolean) => void] {
  const [armed, setArmed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer that disarms a destructive button left alone
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARMED_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  return [armed, setArmed];
}
