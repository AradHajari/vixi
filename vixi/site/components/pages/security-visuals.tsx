import { Mascot } from "@/components/brand/mascot";
import { Glyph } from "./glyphs";
import { Sheet, Stage } from "./feature-row";
import { cx } from "@/lib/cx";

/** The approval card: what Vixi wants to do, and the two choices. Illustrative, not interactive. */
export function ApprovalCard({ s }: { s: { title: string; status: string; command: string; reason: string; deny: string; allow: string } }) {
  return (
    <Stage>
      <Sheet>
        <div className="flex items-center gap-3">
          <Mascot pose="approve" size={52} className="size-[52px]" />
          <div className="min-w-0">
            <p className="text-[16px] font-semibold leading-tight text-ink">{s.title}</p>
            <p className="mt-1 flex items-center gap-1.5 text-[13.5px] text-muted">
              <span aria-hidden className="size-1.5 rounded-full bg-warn" />
              {s.status}
            </p>
          </div>
        </div>
        <div className="mt-5 rounded-[16px] bg-mist p-4">
          <p className="break-all font-mono text-[13.5px] leading-relaxed text-ink">{s.command}</p>
          <p className="mt-2 text-[13.5px] text-muted">{s.reason}</p>
        </div>
        <div aria-hidden className="mt-5 grid grid-cols-2 gap-2.5">
          <span className="flex h-11 items-center justify-center rounded-full bg-mist text-[15px] font-medium text-ink">{s.deny}</span>
          <span className="flex h-11 items-center justify-center rounded-full bg-success text-[15px] font-medium text-white">{s.allow}</span>
        </div>
      </Sheet>
    </Stage>
  );
}

type DialStrings = {
  label: string; allowed: string; asks: string; blocked: string;
  allowedItems: string[]; asksItems: string[]; blockedItems: string[];
};

/** The approval mode panel, shown with Smart picked. */
export function ModeDial({ modes, s }: { modes: string[]; s: DialStrings }) {
  const rows: Array<{ title: string; items: string[]; tone: "success" | "iris" | "danger" }> = [
    { title: s.allowed, items: s.allowedItems, tone: "success" },
    { title: s.asks, items: s.asksItems, tone: "iris" },
    { title: s.blocked, items: s.blockedItems, tone: "danger" },
  ];
  return (
      <Sheet className="mx-auto max-w-[480px]">
        <p className="text-[14px] font-medium text-muted">{s.label}</p>
        <div aria-hidden className="mt-3 grid grid-cols-3 gap-1 rounded-full bg-mist p-1">
          {modes.map((m, i) => (
            <span key={m} className={cx("flex h-9 items-center justify-center rounded-full text-[14px] font-medium", i === 1 ? "bg-paper text-ink shadow-sm ring-1 ring-line" : "text-muted")}>{m}</span>
          ))}
        </div>
        <div className="mt-5 space-y-4">
          {rows.map((r) => (
            <div key={r.title}>
              <p className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                <span aria-hidden className={cx("size-2 rounded-full", r.tone === "success" ? "bg-success" : r.tone === "iris" ? "bg-iris" : "bg-danger")} />
                {r.title}
              </p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {r.items.map((it) => (
                  <li key={it} className="inline-flex items-center gap-1.5 rounded-full bg-mist px-3 py-1.5 text-[13px] text-ink">
                    {r.tone === "danger" && <Glyph name="lock" className="size-3.5 text-muted" />}
                    {it}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Sheet>
  );
}

/** Your own Vixi: its address, owner and storage. */
export function PrivateVisual({ s }: { s: { host: string; secure: string; owner: string; ownerValue: string; storage: string; storageValue: string; others: string; othersValue: string } }) {
  const rows = [
    { k: s.owner, v: s.ownerValue, icon: "user" as const },
    { k: s.storage, v: s.storageValue, icon: "server" as const },
    { k: s.others, v: s.othersValue, icon: "lock" as const },
  ];
  return (
    <Stage>
      <Sheet>
        <div className="flex items-center gap-2.5 rounded-full bg-mist px-4 py-2.5">
          <Glyph name="lock" className="size-4 text-success-text" />
          <span className="min-w-0 truncate font-mono text-[13.5px] text-ink">{s.host}</span>
          <span className="ms-auto rounded-full bg-success-soft px-2 py-0.5 text-[12px] font-medium text-success-text">{s.secure}</span>
        </div>
        <dl className="mt-5 divide-y divide-line">
          {rows.map((r) => (
            <div key={r.k} className="flex items-center gap-3 py-3.5">
              <Glyph name={r.icon} className="size-5 text-muted" />
              <dt className="text-[14.5px] text-muted">{r.k}</dt>
              <dd className="ms-auto text-[14.5px] font-medium text-ink">{r.v}</dd>
            </div>
          ))}
        </dl>
        <Mascot pose="point" size={88} className="absolute -bottom-8 -end-6 size-[88px] sm:-end-10" />
      </Sheet>
    </Stage>
  );
}

/** Saved logins: names and identifiers shown, passwords hidden. */
export function VaultVisual({ s }: { s: { title: string; items: Array<{ name: string; user: string }>; hidden: string } }) {
  return (
    <Stage>
      <Sheet>
        <div className="flex items-center justify-between">
          <p className="text-[16px] font-semibold text-ink">{s.title}</p>
          <Glyph name="key" className="size-5 text-muted" />
        </div>
        <ul className="mt-4 space-y-2.5">
          {s.items.map((it) => (
            <li key={it.name} className="flex items-center gap-3 rounded-[16px] bg-mist px-4 py-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-paper text-ink ring-1 ring-line"><Glyph name="globe" className="size-[18px]" /></span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14.5px] font-medium text-ink">{it.name}</p>
                <p className="truncate text-[13px] text-muted">{it.user}</p>
              </div>
              <span aria-hidden className="font-mono text-[13px] tracking-[0.2em] text-muted">••••••</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 flex items-center gap-2 text-[13.5px] text-muted">
          <Glyph name="eye" className="size-4" />
          {s.hidden}
        </p>
      </Sheet>
    </Stage>
  );
}

/** Memory notes with Edit and Forget. */
export function MemoryList({ s }: { s: { items: string[]; edit: string; forget: string } }) {
  return (
    <ul className="divide-y divide-line rounded-[20px] bg-mist">
      {s.items.map((it) => (
        <li key={it} className="flex items-center gap-3 px-4 py-3">
          <span className="min-w-0 flex-1 truncate text-[14.5px] text-ink">{it}</span>
          <span aria-hidden className="rounded-full bg-paper px-3 py-1 text-[12.5px] font-medium text-ink ring-1 ring-line">{s.edit}</span>
          <span aria-hidden className="rounded-full bg-paper px-3 py-1 text-[12.5px] font-medium text-danger-text ring-1 ring-line">{s.forget}</span>
        </li>
      ))}
    </ul>
  );
}
