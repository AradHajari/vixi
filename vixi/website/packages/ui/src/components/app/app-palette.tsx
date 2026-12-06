"use client";
// Cmd/Ctrl+K anywhere in the app: start a new chat, or jump to a page, a project or a recent chat. Inside a project the
// workbench owns the shortcut (it adds git and file actions), so this one stays out of /app/code.
import { useEffect, useMemo, useState } from "react";
import type { Session } from "@hermes/client";
import { useT } from "../i18n/provider";
import { shortcutLabel } from "../../lib/shortcut-label";
import { usePathname, useRouter } from "../../platform/router";
import { useApp } from "./app-root";
import { CommandPalette, SHORTCUTS, matchShortcut, type PaletteItem } from "./code/command-palette";
import { useFactory } from "./code/factory";

export interface PalettePage { id: string; href: string; label: string; icon: string }

export function AppPalette({ pages, onNew, mac }: { pages: PalettePage[]; onNew: () => void; mac: boolean }) {
  const t = useT("app.nav");
  const common = useT("app.common");
  const f = useFactory();
  const { client } = useApp();
  const router = useRouter();
  const inWorkbench = usePathname().startsWith("/app/code");
  const [open, setOpen] = useState(false);
  const [chats, setChats] = useState<Session[]>([]);
  useEffect(() => {
    if (inWorkbench) { setOpen(false); return; }
    const k = (e: KeyboardEvent) => { if (matchShortcut(e, SHORTCUTS.palette)) { e.preventDefault(); setOpen((o) => !o); } };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [inWorkbench]);
  // Recent chats are read when it opens (a failed read leaves them out; pages and projects still work).
  useEffect(() => {
    if (!open) return;
    let live = true;
    client.controlSessions(30).then((l) => { if (live) setChats(l); }, () => undefined);
    return () => { live = false; };
  }, [open, client]);
  const items = useMemo<PaletteItem[]>(() => [
    { id: "new-chat", group: "action", label: t("sidebar.newChat"), icon: "edit", shortcut: shortcutLabel("o", { shift: true, mac }), run: onNew },
    ...pages.map((p) => ({ id: `go-${p.id}`, group: "page" as const, label: p.label, icon: p.icon, run: () => router.push(p.href) })),
    ...(f.projects ?? []).map((p) => ({ id: `p-${p.id}`, group: "project" as const, label: p.name, icon: "folder", run: () => router.push(`/app/code?project=${p.id}`) })),
    ...chats.filter((c) => c.title).map((c) => ({ id: `c-${c.id}`, group: "chat" as const, label: c.title!, icon: "chat", run: () => router.push(`/app?s=${encodeURIComponent(c.id)}`) })),
  ], [t, mac, onNew, pages, f.projects, chats, router]);
  return <CommandPalette open={open} onClose={() => setOpen(false)} items={items} heads={{ page: t("open") }} placeholder={common("search")} />;
}
