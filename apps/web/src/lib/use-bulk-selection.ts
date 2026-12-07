import { useState } from 'react';

/**
 * Picking entries in a list: whether picking is on, and which of the entries on screen are picked.
 * Only what is on screen counts, so changing a filter or a search never changes hidden entries.
 */
export function useBulkSelection(items: readonly { id: string; typeId: string }[]) {
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const pickedItems = items.filter((item) => picked.has(item.id));
  const typeIds = new Set(pickedItems.map((item) => item.typeId));
  const stop = () => {
    setSelecting(false);
    setPicked(new Set());
  };
  return {
    selecting,
    toggleSelecting: () => (selecting ? stop() : setSelecting(true)),
    stop,
    pickedIds: pickedItems.map((item) => item.id),
    /** The one type all the picked entries have; null when they differ or none is picked. */
    pickedTypeId: typeIds.size === 1 ? [...typeIds][0]! : null,
    allPicked: items.length > 0 && pickedItems.length === items.length,
    isPicked: (id: string) => picked.has(id),
    toggle: (id: string) =>
      setPicked((current) => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    toggleAll: () =>
      setPicked(pickedItems.length === items.length ? new Set() : new Set(items.map((i) => i.id))),
  };
}
export type BulkSelection = ReturnType<typeof useBulkSelection>;
