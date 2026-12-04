import { useLayoutEffect, useRef, useState } from "react";
import type { TurnoverPreviewRow } from "./api";

type ContextBoundary = { kind: string; top: number; height: number; label: string; groupStart?: number };
type StickyContext = { store?: string; groupStart?: number };
type BlockMeasurements = {
  rows: readonly TurnoverPreviewRow[]; showDays: boolean; width: number; heights: ReadonlyMap<number, number>;
};

function contextAt(boundaries: readonly ContextBoundary[], edge: number, kind: "store" | "group") {
  // The original is still the label until it starts passing below the pinned stack.
  let start = 0;
  let end = boundaries.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (boundaries[middle].top < edge) start = middle + 1;
    else end = middle;
  }
  const current = boundaries[start - 1];
  // Leave room for the next original boundary instead of covering it with a stale label.
  return current?.kind === kind && (boundaries[start]?.top ?? Infinity) >= edge + current.height ? current : undefined;
}

export function useTurnoverPreviewViewport({ open, rows, expanded, showDays, virtualized, totalsLayout }: {
  open: boolean; rows: readonly TurnoverPreviewRow[]; expanded: ReadonlySet<string>; showDays: boolean; virtualized: boolean;
  /** Changes whenever totals rows appear or disappear, so sticky boundaries are collected again. */
  totalsLayout: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const [context, setContext] = useState<StickyContext>({});
  const lastContext = useRef(context);
  const [visibleBlocks, setVisibleBlocks] = useState<ReadonlySet<number>>(() => new Set());
  const [measurements, setMeasurements] = useState<BlockMeasurements>();
  // Keep the activated heading at the same visual offset while virtual blocks settle.
  // Manual scrolling owns the viewport again from the next wheel, touch or key gesture.
  const anchor = useRef<{ heading: HTMLElement; belowHead: number } | null>(null);
  const pendingJump = useRef<string | null>(null);
  const alignedScrollTop = useRef(0);
  function alignAnchor() {
    const scroll = viewport.current, target = anchor.current;
    if (!target) return;
    const { heading, belowHead } = target;
    if (!scroll || !heading || !scroll.contains(heading)) return;
    const offset = heading.getBoundingClientRect().top - scroll.getBoundingClientRect().top
      - scroll.clientTop - (table.current?.tHead?.getBoundingClientRect().height ?? 0) - belowHead;
    if (Math.abs(offset) > 1) scroll.scrollTop += offset;
    alignedScrollTop.current = scroll.scrollTop;
  }
  function jumpToStore(id: string) {
    const heading = document.getElementById(id);
    if (heading) anchor.current = { heading, belowHead: 0 };
    alignAnchor();
  }
  function jumpToCategory(id: string) {
    const button = document.getElementById(id);
    if (!button) {
      pendingJump.current = id; // A jump from a collapsed category expands it first.
      return;
    }
    pendingJump.current = null;
    // Reserve space for the destination's store even if it isn't pinned yet.
    const storeId = button.dataset.storeHeading;
    const belowHead = storeId ? document.getElementById(storeId)?.getBoundingClientRect().height ?? 0 : 0;
    anchor.current = { heading: button.closest("tr") ?? button, belowHead };
    button.focus({ preventScroll: true });
    alignAnchor();
  }
  function anchorCategory(source: HTMLButtonElement, trigger: HTMLButtonElement) {
    const scroll = viewport.current;
    if (!scroll) return;
    const headHeight = table.current?.tHead?.getBoundingClientRect().height ?? 0;
    const top = scroll.getBoundingClientRect().top + scroll.clientTop + headHeight;
    const storeHeight = scroll.querySelector(".turnover-preview-sticky .turnover-preview-store")?.getBoundingClientRect().height ?? 0;
    const rect = trigger.getBoundingClientRect();
    const belowHead = Math.max(storeHeight, Math.min(rect.top - top, scroll.clientHeight - headHeight - rect.height));
    anchor.current = { heading: source, belowHead };
    if (source !== trigger) source.focus({ preventScroll: true });
  }
  function releaseAnchor() { anchor.current = pendingJump.current = null; }
  function scrollToStart() {
    releaseAnchor();
    if (viewport.current) viewport.current.scrollTop = 0;
  }

  useLayoutEffect(() => {
    viewport.current?.scrollTo(0, 0);
    releaseAnchor();
    setVisibleBlocks((previous) => previous.size ? new Set() : previous);
  }, [rows]);

  useLayoutEffect(() => {
    releaseAnchor();
    setMeasurements(undefined);
  }, [rows, showDays]);

  useLayoutEffect(() => {
    const scroll = viewport.current;
    const grid = table.current;
    const head = grid?.tHead;
    if (!open || !scroll || !grid || !head) {
      releaseAnchor();
      return;
    }

    const markers = grid.querySelectorAll<HTMLElement>("[data-turnover-boundary]");
    const blocks = new Map<Element, number>();
    if (virtualized) {
      for (const block of grid.querySelectorAll<HTMLTableSectionElement>("[data-turnover-block]")) {
        blocks.set(block, Number(block.dataset.turnoverBlock));
      }
    }
    let all: ContextBoundary[] = [];
    let stores: ContextBoundary[] = [];
    let headHeight = 0;
    let frame: number | null = null;
    let needsMeasure = true;
    let intersections: IntersectionObserver | undefined;
    let margin = 0;

    function watchBlocks(height: number) {
      if (!blocks.size || height <= 0 || height === margin) return;
      margin = height;
      intersections?.disconnect();
      intersections = new IntersectionObserver((entries, observer) => {
        if (observer !== intersections) return;
        setVisibleBlocks((previous) => {
          let next: Set<number> | undefined;
          for (const { target, isIntersecting } of entries) {
            const start = blocks.get(target)!;
            if ((next ?? previous).has(start) === isIntersecting) continue;
            next ??= new Set(previous);
            if (isIntersecting) next.add(start);
            else next.delete(start);
          }
          return next ?? previous;
        });
      }, { root: scroll, rootMargin: `${height}px 0px` });
      for (const block of blocks.keys()) intersections.observe(block);
    }

    const blockStarts = new Set(blocks.values());
    setVisibleBlocks((previous) => {
      let next: Set<number> | undefined;
      for (const start of previous) if (!blockStarts.has(start)) (next ??= new Set(previous)).delete(start);
      return next ?? previous;
    });

    const update = () => {
      frame = null;
      if (!scroll.clientWidth) return;
      if (needsMeasure) {
        needsMeasure = false;
        if (anchor.current) alignAnchor();
        const origin = scroll.getBoundingClientRect().top + scroll.clientTop - scroll.scrollTop;
        const height = head.getBoundingClientRect().height;
        if (height !== headHeight) {
          headHeight = height;
          scroll.style.setProperty("--turnover-head-height", `${height}px`);
        }
        all = Array.from(markers, (marker) => {
          const rect = marker.getBoundingClientRect();
          return { kind: marker.dataset.turnoverBoundary!, top: rect.top - origin, height: rect.height,
            groupStart: marker.dataset.groupStart === undefined ? undefined : Number(marker.dataset.groupStart),
            label: marker.dataset.turnoverBoundary === "store" ? marker.textContent ?? "" : "" };
        });
        stores = all.filter(({ kind }) => kind === "store" || kind === "overall");
        watchBlocks(scroll.clientHeight);
      }
      const edge = scroll.scrollTop + headHeight;
      const store = contextAt(stores, edge, "store");
      const group = contextAt(all, edge + (store?.height ?? 0), "group");
      if (store?.label !== lastContext.current.store || group?.groupStart !== lastContext.current.groupStart) {
        if (group?.groupStart === undefined && document.activeElement?.closest(".turnover-preview-sticky")) {
          scroll.focus({ preventScroll: true });
        }
        lastContext.current = { store: store?.label, groupStart: group?.groupStart };
        setContext(lastContext.current);
      }
    };

    function schedule() {
      frame ??= requestAnimationFrame(update);
    }

    function onScroll() {
      // Browser Find and assistive navigation can scroll without a preceding input event.
      if (anchor.current && scroll!.scrollTop !== alignedScrollTop.current) releaseAnchor();
      schedule();
    }

    const resize = new ResizeObserver((entries) => {
      const width = scroll.clientWidth;
      if (width) {
        const changed: Array<[number, number]> = [];
        for (const entry of entries) {
          const start = blocks.get(entry.target);
          if (start === undefined || !entry.target.hasAttribute("data-turnover-live")) continue;
          const height = entry.borderBoxSize[0]?.blockSize ?? entry.target.getBoundingClientRect().height;
          if (height > 0) changed.push([start, height]);
        }
        setMeasurements((previous) => {
          const currentLayout = previous?.rows === rows && previous.showDays === showDays && previous.width === width;
          if (currentLayout && !changed.some(([start, height]) => previous.heights.get(start) !== height)) return previous;
          const heights = new Map(currentLayout ? previous.heights : undefined);
          for (const [start, height] of changed) heights.set(start, height);
          return { rows, showDays, width, heights };
        });
      }
      needsMeasure = true;
      schedule();
    });
    resize.observe(scroll);
    resize.observe(grid);
    resize.observe(head);
    for (const marker of markers) resize.observe(marker);
    for (const block of blocks.keys()) resize.observe(block);
    scroll.addEventListener("scroll", onScroll, { passive: true });
    if (pendingJump.current) jumpToCategory(pendingJump.current);
    if (anchor.current) update(); // Compensate for removed/inserted rows before the first paint.
    else schedule(); // The parent may call showModal() after this layout effect.
    return () => {
      resize.disconnect();
      intersections?.disconnect();
      intersections = undefined;
      scroll.removeEventListener("scroll", onScroll);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [open, rows, expanded, showDays, virtualized, totalsLayout]);

  return {
    viewport, table, context, visibleBlocks, jumpToStore, jumpToCategory, anchorCategory, releaseAnchor, scrollToStart,
    blockHeights: measurements?.rows === rows && measurements.showDays === showDays ? measurements.heights : undefined
  };
}
