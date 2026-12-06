import { useMemo } from 'react';
import { POSSESSIONS_FIELD_KEY, type ShopItem } from '@atlas/shared';
import { useEntityIndex } from '@/api/queries';
import { useWorld } from '@/lib/world-context';

/** True for the list of things a character owns, where `stock` means "how many". */
export const isPossessions = (fieldKey: string) => fieldKey === POSSESSIONS_FIELD_KEY;

/** How many of something a character owns; an item with no count is one thing. */
export const countOf = (item: ShopItem) => item.stock ?? 1;

/** The entries a list can link to, by id. A link to an entry the viewer can't see has no match. */
export function useLinkedEntries() {
  const { world } = useWorld();
  const index = useEntityIndex(world.id);
  return useMemo(() => new Map((index.data ?? []).map((entry) => [entry.id, entry])), [index.data]);
}
