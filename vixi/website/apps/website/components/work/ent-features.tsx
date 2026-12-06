import { Reveal } from "@/components/marketing";
import { Glyph, type GLYPH } from "@/components/work/visuals";
import { cx } from "@vixi/ui/lib/cx";

export type Feature = { title: string; body: string };
export type Status = "live" | "coming" | "ask";

/** A plain grid of features: an icon, a short name and one sentence. Server component. */
export function FeatureGrid({ items, glyphs, cols = 3, className }: { items: Feature[]; glyphs: Array<keyof typeof GLYPH>; cols?: 2 | 3; className?: string }) {
  return (
    <ul className={cx("grid gap-3 sm:grid-cols-2 lg:gap-4", cols === 3 && "lg:grid-cols-3", className)}>
      {items.map((f, i) => (
        <Reveal as="li" key={f.title} index={i % 3} inner className="flex flex-col rounded-[22px] bg-paper p-5 ring-1 ring-line sm:p-6">
          <span aria-hidden className="inline-flex size-10 items-center justify-center rounded-xl bg-mist text-ink"><Glyph name={glyphs[i] ?? "check"} className="size-5" /></span>
          <h3 className="mt-4 font-display text-[19px] font-semibold leading-tight tracking-[-0.018em] text-ink">{f.title}</h3>
          <p className="mt-1.5 text-[15.5px] leading-snug text-muted">{f.body}</p>
        </Reveal>
      ))}
    </ul>
  );
}

/** Compliance items with an honest status: Included (works today), Coming, or Enterprise (on that plan). */
export function StatusGrid({ items, labels }: { items: Array<Feature & { status: Status }>; labels: Record<Status, string> }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 lg:gap-4">
      {items.map((f, i) => (
        <Reveal as="li" key={f.title} index={i % 3} inner className="flex flex-col rounded-[22px] bg-paper p-5 ring-1 ring-line sm:p-6">
          <span className={cx("w-fit rounded-full px-2.5 py-1 text-[12.5px] font-semibold", f.status === "live" ? "bg-[var(--accent-soft)] text-success-text" : "bg-mist text-muted")}>{labels[f.status]}</span>
          <h3 className="mt-3 font-display text-[19px] font-semibold leading-tight tracking-[-0.018em] text-ink">{f.title}</h3>
          <p className="mt-1.5 text-[15.5px] leading-snug text-muted">{f.body}</p>
        </Reveal>
      ))}
    </ul>
  );
}
