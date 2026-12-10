import {
  defaultRangeExtractor,
  useVirtualizer,
  useWindowVirtualizer,
} from '@tanstack/react-virtual';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/utils';

/** How many rows past the ends of the window are drawn, so scrolling never shows a gap. */
const OVERSCAN = 8;

interface VirtualListProps<T> {
  items: readonly T[];
  getKey: (item: T, index: number) => string;
  /** About how tall a row is before it has been drawn; rows are measured once they appear. */
  estimateSize: number;
  /** Draws what is inside one row; the row's own box is made here. */
  renderItem: (item: T, index: number) => ReactNode;
  /** Called when the last rows come near, to ask for more (a next page). */
  onNearEnd?: () => void;
  /** Used for the list's own element. */
  className?: string;
  /** Names the list for screen readers. */
  label?: string;
  /** Classes for every row's box (borders and the like). */
  rowClassName?: (index: number) => string | undefined;
}

/** Where on the page a list starts, so rows are placed from the top of the list, not the page. */
function useListStart(ref: React.RefObject<HTMLElement | null>) {
  const [start, setStart] = useState(0);
  useLayoutEffect(() => {
    const measure = () => {
      const element = ref.current;
      if (element) setStart(element.getBoundingClientRect().top + window.scrollY);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [ref]);
  return start;
}

/**
 * A long list drawn a window at a time: only the rows near the screen are in the page, however
 * many there are. The page itself scrolls, as it does for an ordinary list. Rows may differ in
 * height; each is measured when it appears.
 */
export function VirtualList<T>({
  items,
  getKey,
  estimateSize,
  renderItem,
  onNearEnd,
  className,
  label,
  rowClassName,
}: VirtualListProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  const scrollMargin = useListStart(listRef);
  const virtualizer = useWindowVirtualizer({
    count: items.length,
    estimateSize: () => estimateSize,
    overscan: OVERSCAN,
    scrollMargin,
    getItemKey: (index) => getKey(items[index]!, index),
  });
  const rows = virtualizer.getVirtualItems();

  const last = rows.at(-1)?.index ?? -1;
  useEffect(() => {
    if (onNearEnd && items.length > 0 && last >= items.length - 4) onNearEnd();
  }, [last, items.length, onNearEnd]);

  return (
    <div
      ref={listRef}
      role="list"
      aria-label={label}
      className={cn('relative', className)}
      style={{ height: virtualizer.getTotalSize() }}
    >
      {rows.map((row) => (
        <div
          key={row.key}
          role="listitem"
          data-index={row.index}
          ref={virtualizer.measureElement}
          className={rowClassName?.(row.index)}
          style={rowStyle(row.start - virtualizer.options.scrollMargin)}
        >
          {renderItem(items[row.index]!, row.index)}
        </div>
      ))}
    </div>
  );
}

const rowStyle = (top: number): CSSProperties => ({
  position: 'absolute',
  top: 0,
  left: 0,
  width: '100%',
  transform: `translateY(${top}px)`,
});

interface VirtualScrollListProps<T> extends Omit<VirtualListProps<T>, 'onNearEnd'> {
  /** A row to keep drawn even when it scrolls out of view (the one being dragged). */
  keepIndex?: number;
  /** The scrolling box's own classes: it needs a height limit so that it can scroll. */
  scrollClassName?: string;
}

/**
 * The same, for a list that scrolls inside its own box (the manuscript contents in the sidebar),
 * not the whole page.
 */
export function VirtualScrollList<T>({
  items,
  getKey,
  estimateSize,
  renderItem,
  className,
  scrollClassName,
  label,
  rowClassName,
  keepIndex,
}: VirtualScrollListProps<T>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- the list is drawn only from this
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estimateSize,
    overscan: OVERSCAN,
    getItemKey: (index) => getKey(items[index]!, index),
    rangeExtractor: (range) => {
      const shown = defaultRangeExtractor(range);
      // A dragged row that is removed from the page ends the drag, so it stays.
      if (keepIndex === undefined || keepIndex < 0 || shown.includes(keepIndex)) return shown;
      return [...shown, keepIndex].sort((a, b) => a - b);
    },
  });
  return (
    <div ref={scrollRef} className={cn('overflow-y-auto', scrollClassName)}>
      <div
        role="list"
        aria-label={label}
        className={cn('relative', className)}
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((row) => (
          <div
            key={row.key}
            role="listitem"
            data-index={row.index}
            ref={virtualizer.measureElement}
            className={rowClassName?.(row.index)}
            style={rowStyle(row.start)}
          >
            {renderItem(items[row.index]!, row.index)}
          </div>
        ))}
      </div>
    </div>
  );
}
