"use client";
// Cmd/Ctrl+K from anywhere in the app (chat, files, settings): jump to a project. Inside a project the workbench owns the shortcut
// (it adds git and chat actions), so this one stays out of /app/code.
import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter } from "../../../platform/router";
import { CommandPalette, SHORTCUTS, matchShortcut, type PaletteItem } from "./command-palette";
import { useFactory } from "./factory";

export function GlobalPalette() {
  const f = useFactory();
  const router = useRouter();
  const inWorkbench = usePathname().startsWith("/app/code");
  const [open, setOpen] = useState(false);
  // Only for people who have projects: everyone else keeps Cmd/Ctrl+K for the composer (chat.tsx) and sees no empty palette.
  const hasProjects = !!f.projects?.length;
  useEffect(() => {
    if (inWorkbench || !hasProjects) { setOpen(false); return; }
    const k = (e: KeyboardEvent) => { if (matchShortcut(e, SHORTCUTS.palette)) { e.preventDefault(); setOpen((o) => !o); } };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [inWorkbench, hasProjects]);
  const items: PaletteItem[] = useMemo(() => (f.projects ?? []).map((p) => ({ id: `p-${p.id}`, group: "project" as const, label: p.name, icon: "folder", run: () => router.push(`/app/code?project=${p.id}`) })), [f.projects, router]);
  if (!hasProjects) return null;
  return <CommandPalette open={open} onClose={() => setOpen(false)} items={items} />;
}
