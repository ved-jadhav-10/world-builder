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

export interface PlacedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const overlapsWithGap = (a: PlacedBox, b: PlacedBox, gap: number) =>
  a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;

/**
 * The free place nearest to `want` (a top-left corner) for a box of this size, so a new card never
 * lands on an old one. `want` itself when it is free; otherwise the nearest of the places a whole
 * card away in steps (to the right and below before left and above); and when everything near is
 * taken, just right of everything on the board.
 */
export function nearestFreeSpot(
  want: { x: number; y: number },
  size: { w: number; h: number },
  taken: readonly PlacedBox[],
  gap = 24,
  reach = 5,
): { x: number; y: number } {
  const free = (x: number, y: number) =>
    !taken.some((box) => overlapsWithGap({ x, y, ...size }, box, gap));
  if (free(want.x, want.y)) return { x: want.x, y: want.y };
  const steps: [number, number][] = [];
  for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= reach; j++) steps.push([i, j]);
  steps.sort(
    (p, q) =>
      Math.abs(p[0]) + Math.abs(p[1]) - (Math.abs(q[0]) + Math.abs(q[1])) ||
      q[0] + q[1] - (p[0] + p[1]),
  );
  for (const [i, j] of steps) {
    const x = want.x + i * (size.w + gap);
    const y = want.y + j * (size.h + gap);
    if (free(x, y)) return { x, y };
  }
  const right = Math.max(...taken.map((box) => box.x + box.w));
  return { x: right + gap, y: want.y };
}

/**
 * Settles cards of one size on free places: each goes where it was wanted, or the nearest free
 * spot to that, and counts as taken for the ones after it, so the new cards clear the old ones and
 * each other.
 */
export function placeOnFreeSpace(
  wanted: readonly { x: number; y: number }[],
  size: { w: number; h: number },
  taken: readonly PlacedBox[],
  gap = 24,
): { x: number; y: number }[] {
  const all = [...taken];
  return wanted.map((want) => {
    const spot = nearestFreeSpot(want, size, all, gap);
    all.push({ ...spot, ...size });
    return spot;
  });
}
