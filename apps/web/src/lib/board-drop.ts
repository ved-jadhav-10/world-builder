/*
 * Dragging entries from a list onto a board: what is carried, and where the cards land.
 */

/** The drag data type that carries entries from the "Add entries" list to the board. */
export const ENTRY_DRAG_TYPE = 'application/x-atlas-entries';

/** An entry as the list hands it to the board. Summary and visibility are known only from the list. */
export interface DraggedEntry {
  id: string;
  name: string;
  typeId: string;
  summary?: string;
  visibility?: 'gm' | 'player' | 'reader' | 'public';
}

const VISIBILITIES = ['gm', 'player', 'reader', 'public'];

export const MAX_DRAGGED_ENTRIES = 50;

/** What the drag data holds, or an empty list when it is anything else (nothing is trusted). */
export function readDraggedEntries(raw: string): DraggedEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  const entries: DraggedEntry[] = [];
  for (const value of data.slice(0, MAX_DRAGGED_ENTRIES)) {
    if (!value || typeof value !== 'object') continue;
    const { id, name, typeId, summary, visibility } = value as Record<string, unknown>;
    if (typeof id !== 'string' || typeof name !== 'string' || typeof typeId !== 'string') continue;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    entries.push({
      id,
      name,
      typeId,
      ...(typeof summary === 'string' ? { summary } : {}),
      ...(typeof visibility === 'string' && VISIBILITIES.includes(visibility)
        ? { visibility: visibility as DraggedEntry['visibility'] }
        : {}),
    });
  }
  return entries;
}

/**
 * Where the top-left corners of `count` cards of one size go when dropped at a point: one card is
 * centred on the point; several make a block of up to four columns, centred on it too.
 */
export function dropPositions(
  count: number,
  at: { x: number; y: number },
  card: { w: number; h: number; gap?: number; maxColumns?: number },
): { x: number; y: number }[] {
  if (count <= 0) return [];
  const gap = card.gap ?? 24;
  const columns = Math.max(1, Math.min(count, card.maxColumns ?? 4, Math.ceil(Math.sqrt(count))));
  const rows = Math.ceil(count / columns);
  const width = columns * card.w + (columns - 1) * gap;
  const height = rows * card.h + (rows - 1) * gap;
  const left = at.x - width / 2;
  const top = at.y - height / 2;
  return Array.from({ length: count }, (_, index) => ({
    x: Math.round(left + (index % columns) * (card.w + gap)),
    y: Math.round(top + Math.floor(index / columns) * (card.h + gap)),
  }));
}
