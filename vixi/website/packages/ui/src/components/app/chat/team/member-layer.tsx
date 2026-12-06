"use client";
// The layer that holds a helper's chat over the main thread (docs/handoffs/subagent-tree/ui.md §7.4, §8). The page keeps
// it mounted with the focused member (ROOT_KEY = closed): it plays the open and close motion itself (zoom from the tree
// row wider than 640 px, push from the trailing edge on phones), then renders nothing. While a helper is open the main
// thread (`rootRef`) is faded away, inert and hidden, but stays mounted, so its scroll position is kept. Back from the
// layer: browser Back (the URL), the Android Back button (back-stack), Esc while focus is in the layer (not in a field
// or a menu), the phone's edge swipe and the header's back chevron. All of them call `onClose` (the page: one level up).
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { ROOT_KEY, treePath, type MemberKey } from "@hermes/client";
import { useBackClose } from "../../../../lib/back-stack";
import { useSwarm } from "../swarm/context";
import { MemberChat } from "./member-chat";
import {
  flashRow, hideRoot, isPhoneWidth, PHONE_MAX, prefersReducedMotion, pushClose, pushOpen, resetRoot, rowOf, showRoot, swapIn, useEdgeSwipeBack,
  zoomClose, zoomOpen, type LayerMode,
} from "./motion";
import "./member.css";

export interface MemberLayerProps {
  /** The chat on screen: a helper's key opens the layer, ROOT_KEY closes it (after the close motion). */
  memberKey: MemberKey;
  /** The tree row's rect at open time (focus.origin): the zoom grows out of it. Null: a soft rise instead. */
  origin: DOMRect | null;
  /** Back from the layer (Esc inside it, Android Back, the edge swipe, the back chevron). The page: focus.up. */
  onClose: () => void;
  /** The main thread element (the chat's .ct-scroller): put away (fade/scale or slide) and made inert while a helper is open. */
  rootRef?: RefObject<HTMLElement | null>;
  /**
   * The page's own header (the chat title bar). On phones (≤ 640 px) the pushed layer covers it too, so a helper's chat
   * has one header (back, its name, its parent), not two stacked. Absent: the layer stays inside the thread area.
   */
  coverRef?: RefObject<HTMLElement | null>;
  /** A finished helper's "Send to Vixi instead" (MemberChat): the page goes back and prefills its composer with `text`. */
  onSendToMain?: (text: string) => void;
  /** What the layer shows (default: `<MemberChat memberKey onSendToMain />`): a function of the shown key, or nodes. */
  children?: ReactNode | ((key: MemberKey) => ReactNode);
}

const PHONE_Q = `(max-width: ${PHONE_MAX}px)`;
const subscribePhone = (cb: () => void) => { const m = window.matchMedia(PHONE_Q); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); };
function usePhoneWidth(): boolean {
  return useSyncExternalStore(subscribePhone, isPhoneWidth, () => false);
}
/** Where focus goes back to: the tree row's own focus target (the treeitem around it, or a control in it). */
function focusable(row: HTMLElement | null): HTMLElement | null {
  if (!row) return null;
  return row.closest<HTMLElement>('[role="treeitem"], [tabindex]') ?? row.querySelector<HTMLElement>('[role="treeitem"], [tabindex], button') ?? null;
}
const FIELD = 'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="menu"], [role="dialog"], dialog';

export function MemberLayer({ memberKey, origin, onClose, rootRef, coverRef, onSendToMain, children }: MemberLayerProps) {
  const { tree } = useSwarm();
  const open = memberKey !== ROOT_KEY;
  // While it closes, the layer keeps showing the helper it is leaving.
  const [closing, setClosing] = useState<MemberKey | null>(null);
  const [last, setLast] = useState<MemberKey>(memberKey);
  if (last !== memberKey) {
    setLast(memberKey);
    setClosing(memberKey === ROOT_KEY && last !== ROOT_KEY ? last : null);
  }
  const shown = open ? memberKey : closing;

  const layer = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const mode = useRef<LayerMode>("zoom");
  const swiped = useRef(false);
  /** Where the parent's still copy was scrolled when the swipe committed (the real chat takes it over). */
  const underScroll = useRef<number | null>(null);
  const mounted = useRef(false);
  const epoch = useRef(0);
  const prevKey = useRef<MemberKey>(ROOT_KEY);
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const originRef = useRef(origin);
  originRef.current = origin;

  useLayoutEffect(() => {
    const prev = prevKey.current;
    prevKey.current = memberKey;
    // Opened by the page's own URL (a cold start from a link or a push tap): the chat is simply there, no motion over
    // the main chat's loading state.
    const first = !mounted.current;
    mounted.current = true;
    if (prev === memberKey) return;
    const p = panel.current, s = scrim.current, root = rootRef?.current ?? null, l = layer.current;
    const reduced = prefersReducedMotion();
    const run = ++epoch.current;
    for (const el of [p, s]) el?.getAnimations?.().forEach((a) => a.cancel());

    if (memberKey !== ROOT_KEY && prev === ROOT_KEY) {
      // Open: zoom out of the row (wider than 640 px) or push in (phones); the main thread goes away underneath.
      swiped.current = false;
      mode.current = isPhoneWidth() ? "push" : "zoom";
      if (l) l.dataset.mode = mode.current;
      if (first) {
        if (root) { root.inert = true; root.style.visibility = "hidden"; }
      } else {
        if (p) void (mode.current === "zoom" ? zoomOpen(p, originRef.current, reduced) : pushOpen(p, s, reduced));
        void hideRoot(root, mode.current, reduced);
      }
      const ae = document.activeElement;
      if (!ae || ae === document.body || (root && root.contains(ae))) l?.querySelector<HTMLElement>("[data-layer-focus]")?.focus({ preventScroll: true });
      return;
    }
    if (memberKey !== ROOT_KEY) {
      // Another helper inside the layer: deeper slides in from the trailing side, up from the leading side. Up by the
      // edge swipe: the parent's chat was already in place under the finger, so it just stays.
      const deeper = treePath(treeRef.current, memberKey).some((n) => n.key === prev);
      const c = content.current;
      if (c && swiped.current) {
        // The still copy was the frame under the finger: the real chat takes its place as it was (no entrance motion
        // replayed, the same scroll), then the copy goes.
        for (const a of c.getAnimations?.({ subtree: true }) ?? []) {
          const end = a.effect?.getComputedTiming().endTime;   // spinners run forever: leave them be
          if (typeof end === "number" && Number.isFinite(end)) try { a.finish(); } catch { /* already gone */ }
        }
        const sc = c.querySelector<HTMLElement>(".mc-scroller");
        if (sc && underScroll.current !== null) sc.scrollTop = underScroll.current;
      } else if (c) swapIn(c, deeper, reduced);
      swiped.current = false;
      underScroll.current = null;
      setUnder(null);
      return;
    }
    // Close: back into the row's current place (or a soft drop), the main thread returns.
    const row = rowOf(prev);
    // Focus that was in the layer goes back to the row (or the thread), once the thread is no longer inert.
    const hadFocus = !!l?.contains(document.activeElement);
    const refocus = () => { if (hadFocus) (focusable(row) ?? root)?.focus({ preventScroll: true }); };
    if (swiped.current || !p) {
      // The edge swipe already moved everything out.
      resetRoot(root);
      refocus();
      setClosing((c) => (c === prev ? null : c));
      return;
    }
    void showRoot(root, mode.current, reduced);
    refocus();
    void (mode.current === "zoom" ? zoomClose(p, row, reduced) : pushClose(p, s, reduced)).then(() => {
      if (epoch.current !== run) return;
      setClosing((c) => (c === prev ? null : c));
      flashRow(rowOf(prev), reduced);
    });
  }, [memberKey, rootRef]);

  // Leaving the page with a helper open: the main thread must not stay hidden.
  useEffect(() => () => resetRoot(rootRef?.current ?? null), [rootRef]);

  // One Back entry per helper shown: Back from a depth-2 helper goes to its parent, the next Back to the main chat.
  useBackClose(open, onClose, memberKey);
  const phone = usePhoneWidth();

  // Phones: reach up over the page header (from its top edge to the thread area's) and take over its top padding
  // (the safe area), so the helper's header stands where the chat's was.
  const covering = !!shown && phone;
  useLayoutEffect(() => {
    const l = layer.current, head = coverRef?.current;
    if (!l) return;
    if (!covering || !head) { delete l.dataset.cover; l.style.removeProperty("--mc-cover"); l.style.removeProperty("--mc-cover-pad"); return; }
    const place = () => {
      const top = l.parentElement?.getBoundingClientRect().top ?? 0;
      const h = Math.max(0, Math.round(top - head.getBoundingClientRect().top));
      l.style.setProperty("--mc-cover", `${h}px`);
      l.style.setProperty("--mc-cover-pad", getComputedStyle(head).paddingTop || "0px");
      l.dataset.cover = "";
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(place);
    ro.observe(head);
    if (l.parentElement) ro.observe(l.parentElement);
    return () => ro.disconnect();
  }, [covering, coverRef, shown]);
  // The edge swipe reveals what Back goes to: the main thread under a depth-1 helper; under a deeper one, its parent's
  // chat, mounted when the drag begins (a still copy: no live watch, no asks of its own) and gone once it settles.
  const parentKey: MemberKey = open ? tree.nodes[memberKey]?.parentKey ?? ROOT_KEY : ROOT_KEY;
  const parentIsRoot = parentKey === ROOT_KEY;
  const [under, setUnder] = useState<MemberKey | null>(null);
  const underShown = under !== null && under === parentKey && !parentIsRoot ? under : null;
  const underRef = useRef<HTMLDivElement>(null);
  const keyRef = useRef(memberKey);
  keyRef.current = memberKey;
  // Back by the swipe. If nothing moves (Back found no entry to go to), the chat is put back as it was rather than left
  // pushed off-screen over an inert main thread.
  const swipeBack = () => {
    const at = keyRef.current;
    onClose();
    window.setTimeout(() => {
      if (keyRef.current !== at || !swiped.current) return;
      swiped.current = false;
      underScroll.current = null;
      for (const el of [panel.current, scrim.current]) el?.getAnimations?.().forEach((a) => a.cancel());
      const root = rootRef?.current ?? null;
      resetRoot(root);
      if (root) { root.inert = true; root.style.visibility = "hidden"; }
      setUnder(null);
    }, 700);
  };
  useEdgeSwipeBack(panel, swipeBack, {
    enabled: open && phone, root: parentIsRoot ? rootRef : underRef, scrim,
    onStart: () => setUnder(parentIsRoot ? null : parentKey),
    onCancel: () => setUnder(null),
    onCommit: () => {
      swiped.current = true;
      underScroll.current = underRef.current?.querySelector<HTMLElement>(".mc-scroller")?.scrollTop ?? null;
    },
  });

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || !open) return;
    const el = e.target as HTMLElement;
    if (el.closest(FIELD) || layer.current?.querySelector('[role="menu"]')) return;
    e.preventDefault();
    onClose();
  };

  if (!shown) return null;
  const name = tree.nodes[shown]?.name;
  return (
    <div ref={layer} className="mc-layer" data-state={open ? "open" : "closing"} onKeyDown={onKey} aria-label={name} role="region" data-testid="member-layer">
      {underShown && (
        <div ref={underRef} className="mc-panel mc-under" inert aria-hidden data-testid="member-under">
          <div className="mc-content"><MemberChat key={underShown} memberKey={underShown} onSendToMain={onSendToMain} still /></div>
        </div>
      )}
      <div ref={scrim} className="mc-scrim" aria-hidden />
      <div ref={panel} className="mc-panel" inert={!open || undefined}>
        <div ref={content} className="mc-content">
          {typeof children === "function" ? children(shown) : children ?? <MemberChat key={shown} memberKey={shown} onSendToMain={onSendToMain} />}
        </div>
      </div>
    </div>
  );
}
