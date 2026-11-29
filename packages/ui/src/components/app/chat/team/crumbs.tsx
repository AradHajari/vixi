"use client";
// Where a helper's chat sits in the tree: Vixi › Research flights › Check prices (docs/handoffs/subagent-tree/ui.md
// §7.4). Every segment but the current one is a button that opens that chat; with more than 3 segments the middle ones
// fold into a menu. Separators mirror in RTL.
import { memo, useRef, useState } from "react";
import type { MemberKey, TreeNode } from "@hermes/client";
import { useT } from "../../../i18n/provider";
import { MenuItem, MenuPopover } from "../permission-menu";
import { UiGlyph } from "../tool-icons";
import "./member.css";

function Sep() {
  return <li className="mc-crumb-sep" aria-hidden><UiGlyph name="chevron" className="size-3" strokeWidth={2} /></li>;
}

function Segment({ n, onOpen }: { n: TreeNode; onOpen: (key: MemberKey, el: Element | null) => void }) {
  return (
    <li className="mc-crumb-item">
      <button type="button" className="mc-crumb" title={n.goal || n.name} onClick={(e) => onOpen(n.key, e.currentTarget)} data-testid="crumb" data-key={n.key}>
        <bdi dir="auto" className="mc-trunc">{n.name}</bdi>
      </button>
    </li>
  );
}

/**
 * `path`: root first … the open helper last (treePath). `onOpen(key, el)`: open that chat (ROOT_KEY = the main chat).
 * `here`: the open chat's name when the tree doesn't know it (a helper that is gone): every node of `path` is then a step
 * before it ("Vixi › Helper's chat").
 */
export const TeamCrumbs = memo(function TeamCrumbs({ path, onOpen, className, here }: { path: TreeNode[]; onOpen: (key: MemberKey, el: Element | null) => void; className?: string; here?: string }) {
  const t = useT("app.chat.swarm");
  const [menu, setMenu] = useState(false);
  const anchor = useRef<HTMLLIElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!path.length) return null;
  const last = path[path.length - 1]!;
  const cur = here === undefined ? { name: last.name, title: last.goal || last.name } : { name: here, title: here };
  const before = here === undefined ? path.slice(0, -1) : path;
  const fold = before.length > 2;           // more than 3 segments: root › … › parent › current
  const middle = fold ? before.slice(1, -1) : [];
  const shown = fold ? [before[0]!, before[before.length - 1]!] : before;
  const whole = [...before.map((n) => n.name), cur.name].join(" › ");
  return (
    <nav className={className ? `mc-crumbs ${className}` : "mc-crumbs"} aria-label={t("team.label")} data-testid="team-crumbs">
      <ol>
        {shown.map((n, i) => (
          <FragmentRow key={n.key} first={i === 0}>
            {i === 1 && fold && (
              <>
                <li className="mc-crumb-item relative" ref={anchor}>
                  <button
                    ref={trigger} type="button" className="mc-crumb mc-crumb-more" aria-label={whole} title={whole} aria-haspopup="menu" aria-expanded={menu}
                    onClick={() => setMenu(!menu)} data-testid="crumb-more"
                  >
                    <UiGlyph name="more" className="size-4" />
                  </button>
                  <MenuPopover open={menu} onClose={(o) => { setMenu(false); if (o?.refocus) trigger.current?.focus(); }} anchor={anchor} label={whole} align="start">
                    {middle.map((m) => (
                      <MenuItem key={m.key} onSelect={() => { setMenu(false); onOpen(m.key, trigger.current); }} testid="crumb-menu-item">
                        <bdi dir="auto" className="mc-trunc" title={m.goal || m.name}>{m.name}</bdi>
                      </MenuItem>
                    ))}
                  </MenuPopover>
                </li>
                <Sep />
              </>
            )}
            <Segment n={n} onOpen={onOpen} />
          </FragmentRow>
        ))}
        {before.length > 0 && <Sep />}
        <li className="mc-crumb-item" aria-current="page">
          <span className="mc-crumb-here" title={cur.title} data-testid="crumb-current"><bdi dir="auto" className="mc-trunc">{cur.name}</bdi></span>
        </li>
      </ol>
    </nav>
  );
});

/** A separator before every segment but the first. */
function FragmentRow({ first, children }: { first: boolean; children: React.ReactNode }) {
  return <>{!first && <Sep />}{children}</>;
}
