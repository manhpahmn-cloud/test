import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface UseVirtualListOptions {
  itemHeight: number;
  overscan?: number;
  initialCount?: number;
}

export interface VirtualListItem<T> {
  item: T;
  index: number;
}

export interface UseVirtualListResult<T> {
  containerRef: RefObject<HTMLDivElement | null>;
  virtualItems: VirtualListItem<T>[];
  totalHeight: number;
  topPadding: number;
  bottomPadding: number;
  startIndex: number;
  endIndex: number;
  onScroll: () => void;
}

/**
 * Lightweight zero-dependency windowing hook for long tables and mobile card lists.
 */
export function useVirtualList<T>(
  items: readonly T[],
  options: UseVirtualListOptions
): UseVirtualListResult<T> {
  const { itemHeight, overscan = 6, initialCount = 40 } = options;
  const safeItemHeight = Math.max(1, itemHeight);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);

  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(safeItemHeight * initialCount);

  const syncMeasurements = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
    if (el.clientHeight > 0) {
      setViewportHeight(el.clientHeight);
    }
  }, []);

  const onScroll = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      syncMeasurements();
    });
  }, [syncMeasurements]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    syncMeasurements();

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => syncMeasurements());
      ro.observe(el);
      return () => {
        ro.disconnect();
      };
    }
    return undefined;
  }, [syncMeasurements, items.length]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  return useMemo(() => {
    const count = items.length;
    const totalHeight = count * safeItemHeight;
    if (count === 0) {
      return {
        containerRef,
        virtualItems: [],
        totalHeight: 0,
        topPadding: 0,
        bottomPadding: 0,
        startIndex: 0,
        endIndex: 0,
        onScroll,
      };
    }

    const maxScroll = Math.max(0, totalHeight - viewportHeight);
    const clampedScrollTop = Math.min(scrollTop, maxScroll);
    const rawStart = Math.floor(clampedScrollTop / safeItemHeight);
    const visibleCount = Math.ceil(viewportHeight / safeItemHeight);

    const startIndex = Math.max(0, rawStart - overscan);
    const endIndex = Math.min(count, rawStart + visibleCount + overscan);

    const virtualItems: VirtualListItem<T>[] = [];
    for (let i = startIndex; i < endIndex; i++) {
      virtualItems.push({ item: items[i], index: i });
    }

    const topPadding = startIndex * safeItemHeight;
    const bottomPadding = Math.max(0, (count - endIndex) * safeItemHeight);

    return {
      containerRef,
      virtualItems,
      totalHeight,
      topPadding,
      bottomPadding,
      startIndex,
      endIndex,
      onScroll,
    };
  }, [items, onScroll, overscan, safeItemHeight, scrollTop, viewportHeight]);
}
