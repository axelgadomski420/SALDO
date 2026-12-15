"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

/**
 * Windowed list rendering (Premium Masterpiece): above
 * VIRTUALIZE_THRESHOLD rows only the visible window (plus overscan)
 * is mounted, with spacer items preserving the full scroll height.
 * Row heights are measured after render, so variable-height rows
 * (invoice cards with action buttons) window correctly. Rows keep
 * real <li> semantics inside a real <ul>; off-screen rows are simply
 * not in the DOM — the standard virtualization trade-off, documented
 * in docs/PREMIUM_EXPERIENCE.md. At or below the threshold the list
 * renders in full, exactly as before.
 */
export const VIRTUALIZE_THRESHOLD = 200;

export function shouldVirtualize(count: number): boolean {
  return count > VIRTUALIZE_THRESHOLD;
}

interface VirtualListProps<T> {
  items: readonly T[];
  getKey: (item: T) => string;
  /** Fallback height before a row has been measured (px). */
  estimatedRowHeight?: number;
  /** Extra pixels rendered above and below the viewport. */
  overscanPx?: number;
  className?: string;
  ariaLabel?: string;
  renderItem: (item: T) => ReactNode;
}

interface Window {
  start: number;
  end: number; // exclusive
  topSpacer: number;
  bottomSpacer: number;
}

export default function VirtualList<T>({
  items,
  getKey,
  estimatedRowHeight = 96,
  overscanPx = 600,
  className = "modules",
  ariaLabel,
  renderItem,
}: VirtualListProps<T>) {
  const listRef = useRef<HTMLUListElement | null>(null);
  const heightsRef = useRef(new Map<string, number>());
  const [range, setRange] = useState<Window>({
    start: 0,
    end: items.length,
    topSpacer: 0,
    bottomSpacer: 0,
  });
  const [measureVersion, setMeasureVersion] = useState(0);
  const virtual = shouldVirtualize(items.length);

  const heightOf = useCallback(
    (item: T) => heightsRef.current.get(getKey(item)) ?? estimatedRowHeight,
    [getKey, estimatedRowHeight],
  );

  const updateRange = useCallback(() => {
    const list = listRef.current;
    if (!list || !virtual) return;
    const rect = list.getBoundingClientRect();
    const listTop = rect.top + window.scrollY;
    const viewTop = window.scrollY - listTop - overscanPx;
    const viewBottom =
      window.scrollY + window.innerHeight - listTop + overscanPx;
    let offset = 0;
    let start = 0;
    let end = items.length;
    let topSpacer = 0;
    let bottomSpacer = 0;
    let started = false;
    for (let i = 0; i < items.length; i += 1) {
      const height = heightOf(items[i]);
      const rowTop = offset;
      const rowBottom = offset + height;
      if (!started && rowBottom > viewTop) {
        start = i;
        topSpacer = rowTop;
        started = true;
      }
      if (started && rowTop >= viewBottom) {
        end = i;
        bottomSpacer = items
          .slice(i)
          .reduce((sum, item) => sum + heightOf(item), 0);
        break;
      }
      offset = rowBottom;
    }
    if (!started) {
      start = items.length;
      end = items.length;
      topSpacer = offset;
    }
    setRange((previous) =>
      previous.start === start &&
      previous.end === end &&
      previous.topSpacer === topSpacer &&
      previous.bottomSpacer === bottomSpacer
        ? previous
        : { start, end, topSpacer, bottomSpacer },
    );
  }, [heightOf, items, overscanPx, virtual]);

  useEffect(() => {
    if (!virtual) return;
    updateRange();
    let frame = 0;
    const onScrollOrResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateRange);
    };
    window.addEventListener("scroll", onScrollOrResize, { passive: true });
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScrollOrResize);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [updateRange, virtual, measureVersion]);

  // Measure the mounted rows and feed real heights back into the
  // windowing math; a second pass corrects the spacers. Mounted rows
  // are the list children between the two spacers, in item order.
  useLayoutEffect(() => {
    if (!virtual) return;
    const list = listRef.current;
    if (!list) return;
    let changed = false;
    let itemIndex = range.start;
    for (const child of Array.from(list.children)) {
      if ((child as HTMLElement).classList.contains("virtual-spacer")) {
        continue;
      }
      const item = items[itemIndex];
      itemIndex += 1;
      if (!item) break;
      const height = Math.round(
        (child as HTMLElement).getBoundingClientRect().height,
      );
      const key = getKey(item);
      if (height > 0 && heightsRef.current.get(key) !== height) {
        heightsRef.current.set(key, height);
        changed = true;
      }
    }
    if (changed) setMeasureVersion((version) => version + 1);
  });

  if (!virtual) {
    return (
      <ul className={className} aria-label={ariaLabel} ref={listRef}>
        {items.map((item) => renderItem(item))}
      </ul>
    );
  }

  const visible = items.slice(range.start, range.end);
  return (
    <ul className={className} aria-label={ariaLabel} ref={listRef}>
      {range.topSpacer > 0 ? (
        <li
          aria-hidden="true"
          className="virtual-spacer"
          style={{ height: range.topSpacer }}
        />
      ) : null}
      {visible.map((item) => renderItem(item))}
      {range.bottomSpacer > 0 ? (
        <li
          aria-hidden="true"
          className="virtual-spacer"
          style={{ height: range.bottomSpacer }}
        />
      ) : null}
    </ul>
  );
}
