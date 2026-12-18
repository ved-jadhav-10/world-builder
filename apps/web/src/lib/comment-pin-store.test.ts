import { describe, expect, it, vi } from 'vitest';
import type { Comment } from '@atlas/shared';
import { createPinStore, NONE_PINNED, pinCounts } from '@/components/board/comment-pin-store';

const comment = (id: string, extra: Partial<Comment> = {}): Comment => ({
  id,
  parentId: null,
  entityId: null,
  nodeId: null,
  boardId: 'b',
  itemId: null,
  author: { id: 'u', name: 'Ann' },
  body: id,
  anchor: null,
  resolvedAt: null,
  editedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});

describe('pinCounts', () => {
  it('counts threads per item, open ones apart, and ignores replies and board-wide threads', () => {
    const counts = pinCounts([
      comment('a', { itemId: 'n1' }),
      comment('b', { itemId: 'n1', resolvedAt: '2026-01-02T00:00:00.000Z' }),
      comment('c', { itemId: 'n1', parentId: 'a' }),
      comment('d', { itemId: 'n2' }),
      comment('e'),
    ]);
    expect(counts.get('n1')).toEqual({ threads: 2, open: 1 });
    expect(counts.get('n2')).toEqual({ threads: 1, open: 1 });
    expect(counts.size).toBe(2);
  });
});

describe('pin store', () => {
  it('answers with the same value for an item whose count did not change', () => {
    const store = createPinStore();
    store.set(new Map([['n1', { threads: 1, open: 1 }]]));
    const before = store.get('n1');
    store.set(
      new Map([
        ['n1', { threads: 1, open: 1 }],
        ['n2', { threads: 1, open: 0 }],
      ]),
    );
    expect(store.get('n1')).toBe(before);
    expect(store.get('n2')).toEqual({ threads: 1, open: 0 });
    expect(store.get('nothing')).toBe(NONE_PINNED);
  });

  it('tells listeners only when something changed, and stops after unsubscribing', () => {
    const store = createPinStore();
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    store.set(new Map([['n1', { threads: 1, open: 1 }]]));
    expect(listener).toHaveBeenCalledTimes(1);
    store.set(new Map([['n1', { threads: 1, open: 1 }]]));
    expect(listener).toHaveBeenCalledTimes(1);
    store.set(new Map());
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.get('n1')).toBe(NONE_PINNED);
    stop();
    store.set(new Map([['n1', { threads: 3, open: 3 }]]));
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
