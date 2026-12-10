import { describe, expect, it } from 'vitest';
import { visibleBinderRows } from './binder-rows';

const kids: Record<string, { id: string }[]> = {
  root: [{ id: 'book1' }, { id: 'book2' }],
  book1: [{ id: 'ch1' }, { id: 'ch2' }],
  ch1: [{ id: 's1' }, { id: 's2' }],
  ch2: [{ id: 's3' }],
};
const childrenOf = (parentId: string | null) => kids[parentId ?? 'root'] ?? [];

describe('visibleBinderRows', () => {
  it('lists everything in reading order with its depth', () => {
    const rows = visibleBinderRows(childrenOf, new Set());
    expect(rows.map((row) => `${row.node.id}@${row.depth}`)).toEqual([
      'book1@0',
      'ch1@1',
      's1@2',
      's2@2',
      'ch2@1',
      's3@2',
      'book2@0',
    ]);
  });

  it('leaves out what is inside a collapsed node', () => {
    const rows = visibleBinderRows(childrenOf, new Set(['ch1']));
    expect(rows.map((row) => row.node.id)).toEqual(['book1', 'ch1', 'ch2', 's3', 'book2']);
    expect(visibleBinderRows(childrenOf, new Set(['book1'])).map((row) => row.node.id)).toEqual([
      'book1',
      'book2',
    ]);
  });

  it('is empty for an empty manuscript', () => {
    expect(visibleBinderRows(() => [], new Set())).toEqual([]);
  });
});
