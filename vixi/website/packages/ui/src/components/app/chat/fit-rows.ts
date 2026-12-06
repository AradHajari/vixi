"use client";
// Empty chat: the starter grid shows only the rows that fit above the composer, so a card is never sliced by it
// at any window size (phones 320x568 to 390x844, desktop 720x520). Rows that do not fit are hidden whole.
import { useLayoutEffect, type RefObject } from "react";

/** How many whole rows fit in `free` px. rowH = one row, gap = row gap, lead = the grid's top margin. */
export function rowsThatFit(free: number, rowH: number, gap: number, lead: number, total: number): number {
  if (rowH <= 0 || total <= 0) return total;
  const room = free - lead;
  if (room < rowH) return 0;
  return Math.min(total, Math.floor((room + gap) / (rowH + gap)));
}

const outer = (el: HTMLElement) => {
  const cs = getComputedStyle(el);
  return el.offsetHeight + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
};

/** Measure synchronously (show all, read, hide the overflow) so nothing flickers between frames. */
function fit(grid: HTMLElement) {
  const center = grid.closest<HTMLElement>(".ct-center");
  const tiles = Array.from(grid.children) as HTMLElement[];
  grid.style.display = "";
  for (const t of tiles) t.style.display = "";
  delete grid.dataset.fit;
  if (!center || tiles.length === 0) return;
  const cs = getComputedStyle(grid);
  const cols = Math.max(1, cs.gridTemplateColumns.split(" ").filter(Boolean).length);
  const total = Math.ceil(tiles.length / cols);
  const gap = parseFloat(cs.rowGap) || 0;
  const lead = parseFloat(cs.marginTop) || 0;
  const rowH = (grid.offsetHeight - gap * (total - 1)) / total;
  const ccs = getComputedStyle(center);
  let used = (parseFloat(ccs.paddingTop) || 0) + (parseFloat(ccs.paddingBottom) || 0);
  for (const child of Array.from(center.children) as HTMLElement[]) used += outer(child);
  const free = center.clientHeight - (used - grid.offsetHeight - lead);
  // One px of slack for sub-pixel rounding.
  const rows = rowsThatFit(free - 1, rowH, gap, lead, total);
  if (rows >= total) return;
  grid.dataset.fit = String(rows);
  if (rows === 0) { grid.style.display = "none"; return; }
  tiles.forEach((t, i) => { if (i >= rows * cols) t.style.display = "none"; });
}

export function useFitRows(ref: RefObject<HTMLElement | null>, deps: unknown[]) {
  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid) return;
    const center = grid.closest<HTMLElement>(".ct-center");
    fit(grid);
    if (!center || typeof ResizeObserver === "undefined") return;
    let busy = false;
    const ro = new ResizeObserver(() => {
      if (busy) return;
      busy = true;
      try { fit(grid); } finally { busy = false; }
    });
    ro.observe(center);
    // The composer grows while typing and the hero settles after fonts load.
    for (const child of Array.from(center.children)) if (!child.contains(grid)) ro.observe(child);
    const host = grid.parentElement;
    if (host) ro.observe(host);
    return () => ro.disconnect();
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}
