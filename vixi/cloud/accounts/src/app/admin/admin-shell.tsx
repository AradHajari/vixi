import Link from "next/link";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/logo";
import { SignOutButton } from "@/components/sign-out-button";
import { ThemeToggle } from "@/components/theme-toggle";

const NAV = [
  { href: "/admin", label: "Health" },
  { href: "/admin/users", label: "Users" },
  { href: "/admin/instances", label: "Instances" },
  { href: "/admin/plans", label: "Plans" },
  { href: "/admin/spend", label: "Model spend" },
  { href: "/admin/diagnostics", label: "Diagnostics" },
  { href: "/admin/audit", label: "Audit" },
] as const;

export type AdminSection = (typeof NAV)[number]["href"];

/** The staff console's layout: the account shell's look, with the console's own sections. */
export function AdminShell({ active, admin, children }: { active: AdminSection; admin: string; children: ReactNode }) {
  return (
    <div className="min-h-dvh flex flex-col">
      <header className="sticky top-0 z-10 border-b border-line bg-paper/80 backdrop-blur-xl">
        <div className="mx-auto max-w-[1200px] flex items-center gap-2 px-4 sm:px-6 h-14">
          <Link href="/admin" aria-label="Vixi admin" className="mr-3 sm:mr-5 flex items-center gap-2">
            <Wordmark size={18} />
            <span className="text-[12px] font-medium uppercase tracking-wider muted">Admin</span>
          </Link>
          <nav aria-label="Admin sections" className="flex gap-0.5 overflow-x-auto">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active === item.href ? "page" : undefined}
                className={`px-3 py-1.5 rounded-full text-[14px] whitespace-nowrap ${
                  active === item.href ? "bg-mist font-medium" : "muted hover:text-ink"
                }`}
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-1">
            <span className="hidden md:inline muted text-[13px] mr-2">{admin}</span>
            <ThemeToggle />
            <SignOutButton />
          </div>
        </div>
      </header>
      <main className="flex-1 mx-auto w-full max-w-[1200px] px-4 sm:px-6 py-8 sm:py-10">{children}</main>
    </div>
  );
}

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="display text-[32px]">{title}</h1>
      {children ? <p className="muted text-[15px] mt-1">{children}</p> : null}
    </div>
  );
}

/** A plain data table: header cells, then rows. Empty shows `empty`. */
export function Table({ head, rows, empty }: { head: string[]; rows: ReactNode[][]; empty: string }) {
  // Rows are positional (server-rendered, never reordered in place), so position is their identity.
  const cols = head.map((h, n) => `${n}:${h}`);
  const rowKeys = rows.map((_, n) => `r${n}`);
  return (
    <div className="card p-0 overflow-x-auto">
      <table className="w-full text-[14px]">
        <thead>
          <tr className="text-left muted text-[12px] uppercase tracking-wide">
            {head.map((h, n) => (
              <th key={cols[n]} scope="col" className="px-4 py-3 font-medium whitespace-nowrap border-b border-line">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td className="px-4 py-6 muted" colSpan={head.length}>
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((cells, i) => (
              <tr key={rowKeys[i]} className="border-b border-line last:border-0 align-top">
                {cells.map((c, j) => (
                  <td key={cols[j]} className="px-4 py-2.5">
                    {c}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export function StatusPill({ status }: { status: string }) {
  const tone =
    status === "running" || status === "ok" || status === "uploaded"
      ? "bg-success/15"
      : status === "error" || status === "failed"
        ? "bg-danger/15"
        : "bg-mist";
  return <span className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-medium ${tone}`}>{status}</span>;
}

export function when(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  return Number.isNaN(date.getTime()) ? "—" : date.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function usd(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : `$${n.toFixed(4)}`;
}

export function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
