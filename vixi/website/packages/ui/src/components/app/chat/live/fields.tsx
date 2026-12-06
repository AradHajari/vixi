"use client";
// form: the card's fields, every one a system control (.input, .select, .textarea, Toggle, .seg, .chip-filter) with
// the system's label and help line. Values live in the card (useCard) until an action sends them.
import { useId, type CSSProperties, type ReactNode } from "react";
import type { UiField } from "@hermes/protocol";
import { useT } from "../../../i18n/provider";
import { Toggle, cx } from "../../../ui";
import { useCard } from "./card-context";
import { LcIcon } from "./icons";
import { Seg } from "./nodes";

export function Form({ fields }: { fields: UiField[] }) {
  return <div className="lc-form">{fields.map((f) => <Field key={f.id} f={f} />)}</div>;
}

const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

function Field({ f }: { f: UiField }) {
  const t = useT("app.chat.live");
  const c = useCard();
  const id = useId();
  const v = c.values[f.id];
  const err = c.errors[f.id];
  const off = !c.editable;
  const desc = err || f.help ? `${id}-d` : undefined;
  const set = (x: unknown) => c.setValue(f.id, x);
  const common = { id, disabled: off, "aria-invalid": err ? true : undefined, "aria-describedby": desc, "aria-required": f.required || undefined };
  const str = v === undefined || v === null ? "" : String(v);
  const help = desc && (
    <p id={desc} className={cx("field-help", err && "lc-field-error")} data-testid={err ? "live-field-error" : undefined} role={err ? "alert" : undefined}>
      {err ? t(`err.${err}`, { min: f.kind === "rating" ? 1 : f.min ?? 0, max: f.kind === "rating" ? f.max ?? 5 : f.max ?? 0 }) : f.help}
    </p>
  );
  const wrap = (control: ReactNode, opts: { labelFor?: boolean; side?: ReactNode; group?: boolean } = {}) => (
    <div className="lc-field" data-testid="live-field" data-field-id={f.id} data-kind={f.kind} data-required={f.required || undefined} data-invalid={!!err || undefined}
      role={opts.group ? "group" : undefined} aria-labelledby={opts.group ? `${id}-l` : undefined}>
      <div className="lc-field-head">
        {opts.labelFor === false
          ? <span id={`${id}-l`} className="label">{f.label}{f.required && <span aria-hidden className="lc-req"> *</span>}</span>
          : <label id={`${id}-l`} htmlFor={id} className="label">{f.label}{f.required && <span aria-hidden className="lc-req"> *</span>}</label>}
        {opts.side}
      </div>
      {control}
      {help}
    </div>
  );

  switch (f.kind) {
    case "toggle":
      return (
        <div className="lc-field lc-field-row" data-testid="live-field" data-field-id={f.id} data-kind={f.kind}>
          <span className="min-w-0 flex-1">
            <label htmlFor={id} className="lc-item-title">{f.label}</label>
            {f.help && <span className="lc-item-detail">{f.help}</span>}
          </span>
          <Toggle id={id} checked={v === true} onChange={set} label={f.label} disabled={off} />
        </div>
      );
    case "longtext":
      return wrap(<textarea {...common} className="textarea lc-textarea" value={str} rows={Math.min(10, Math.max(3, str.split("\n").length))} maxLength={f.maxLength} placeholder={f.placeholder} onChange={(e) => set(e.target.value)} />);
    case "select":
      return wrap(
        <select {...common} className="select" value={str} onChange={(e) => set(e.target.value || undefined)}>
          {!f.required || !str ? <option value="">{f.placeholder ?? t("pick")}</option> : null}
          {f.options?.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>,
      );
    case "number":
      return wrap(
        <input {...common} className="input" type="number" inputMode="decimal" value={str} min={f.min} max={f.max} placeholder={f.placeholder}
          onChange={(e) => { const x = e.target.value; set(x === "" ? undefined : Number.isFinite(Number(x)) ? Number(x) : x); }} />,
      );
    case "segmented":
      return wrap(<Seg options={f.options ?? []} value={str || undefined} onPick={set} disabled={off} labelledBy={`${id}-l`} testid="live-seg-option" />, { labelFor: false });
    case "multiselect": {
      const on = new Set(Array.isArray(v) ? v.map(String) : []);
      const flip = (o: string) => { const next = new Set(on); if (next.has(o)) next.delete(o); else next.add(o); set((f.options ?? []).map((x) => x.id).filter((x) => next.has(x))); };
      return wrap(
        <div className="lc-chips">
          {f.options?.map((o) => <button key={o.id} type="button" className="chip chip-filter" data-testid="live-chip" aria-pressed={on.has(o.id)} disabled={off} onClick={() => flip(o.id)}>{o.label}</button>)}
        </div>,
        { labelFor: false, group: true },
      );
    }
    case "rating": {
      const max = f.max ?? 5;
      const cur = num(v, 0);
      return wrap(
        <div className="lc-stars" role="radiogroup" aria-labelledby={`${id}-l`} aria-describedby={desc}>
          {Array.from({ length: max }, (_, i) => i + 1).map((n) => (
            <button key={n} type="button" role="radio" className="lc-star" data-testid="live-star" data-on={n <= cur || undefined} aria-checked={n === cur} aria-label={t("stars", { n, max })} disabled={off}
              onClick={() => set(n === cur ? undefined : n)}>
              <LcIcon name="star" className="size-6" strokeWidth={1.5} />
            </button>
          ))}
        </div>,
        { labelFor: false, side: cur ? <span key={cur} className="lc-field-value vx-fade">{t("starsShort", { n: cur, max })}</span> : undefined },
      );
    }
    case "slider": {
      const min = f.min ?? 0, max = f.max ?? 100;
      const cur = Math.min(max, Math.max(min, num(v, min)));
      return wrap(
        <input {...common} className="lc-range" type="range" min={min} max={max} step={f.step ?? 1} value={cur} data-testid="live-slider"
          style={{ "--p": `${((cur - min) / (max - min)) * 100}%` } as CSSProperties} onChange={(e) => set(Number(e.target.value))} />,
        { side: <output htmlFor={id} className="lc-field-value">{cur}</output> },
      );
    }
    case "stepper": {
      const min = f.min ?? 0, max = f.max ?? Number.MAX_SAFE_INTEGER, step = f.step ?? 1;
      const cur = num(v, min);
      const move = (d: number) => set(Math.min(max, Math.max(min, Math.round((cur + d * step) * 1e6) / 1e6)));
      return (
        <div className="lc-field lc-field-row" data-testid="live-field" data-field-id={f.id} data-kind={f.kind} data-invalid={!!err || undefined} role="group" aria-labelledby={`${id}-l`}>
          <span className="min-w-0 flex-1">
            <span id={`${id}-l`} className="lc-item-title">{f.label}</span>
            {(err || f.help) && <span className={cx("lc-item-detail", err && "lc-field-error")}>{err ? t(`err.${err}`, { min: f.min ?? 0, max: f.max ?? 0 }) : f.help}</span>}
          </span>
          <span className="lc-stepper">
            <button type="button" className="icon-btn" aria-label={t("less")} data-testid="live-step-down" disabled={off || cur <= min} onClick={() => move(-1)}><LcIcon name="minus" strokeWidth={2} /></button>
            <output key={cur} className="lc-stepper-value vx-fade" aria-live="polite">{cur}</output>
            <button type="button" className="icon-btn" aria-label={t("more")} data-testid="live-step-up" disabled={off || cur >= max} onClick={() => move(1)}><LcIcon name="plus" strokeWidth={2} /></button>
          </span>
        </div>
      );
    }
    default:
      return wrap(
        <input {...common} className="input" type={f.kind === "datetime" ? "datetime-local" : f.kind === "date" || f.kind === "time" ? f.kind : "text"} value={str}
          maxLength={f.kind === "text" ? f.maxLength : undefined} placeholder={f.placeholder} onChange={(e) => set(e.target.value === "" ? undefined : e.target.value)} />,
      );
  }
}
