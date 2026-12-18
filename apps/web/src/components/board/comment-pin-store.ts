import type { Comment } from '@atlas/shared';

/** How many threads on the board are pinned to one item, and how many of them are still open. */
export interface PinCount {
  threads: number;
  open: number;
}

export const NONE_PINNED: PinCount = { threads: 0, open: 0 };

/**
 * Where the markers on the board get their numbers. It lives outside React state on purpose: a
 * comment arriving changes the marker of one item, and each marker listens only to its own, so the
 * canvas and the other items are not drawn again.
 */
export interface PinStore {
  get(itemId: string): PinCount;
  subscribe(listener: () => void): () => void;
  /** Replaces all the counts. Items whose count did not change keep the same value. */
  set(counts: ReadonlyMap<string, PinCount>): void;
}

export function createPinStore(): PinStore {
  let counts = new Map<string, PinCount>();
  const listeners = new Set<() => void>();
  return {
    get: (itemId) => counts.get(itemId) ?? NONE_PINNED,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      const merged = new Map<string, PinCount>();
      let changed = next.size !== counts.size;
      for (const [id, count] of next) {
        const before = counts.get(id);
        if (before && before.threads === count.threads && before.open === count.open) {
          merged.set(id, before);
        } else {
          merged.set(id, count);
          changed = true;
        }
      }
      if (!changed) return;
      counts = merged;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** Counts the threads (comments that answer nothing) pinned to each item. */
export function pinCounts(list: readonly Comment[]): Map<string, PinCount> {
  const counts = new Map<string, PinCount>();
  for (const comment of list) {
    if (comment.parentId !== null || comment.itemId === null) continue;
    const now = counts.get(comment.itemId) ?? { threads: 0, open: 0 };
    counts.set(comment.itemId, {
      threads: now.threads + 1,
      open: now.open + (comment.resolvedAt === null ? 1 : 0),
    });
  }
  return counts;
}
