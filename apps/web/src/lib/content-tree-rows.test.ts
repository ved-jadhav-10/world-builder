import { describe, expect, it } from 'vitest';
import { flattenGroups } from './content-tree-rows';

const groups = [
  { key: 'a', items: [{ id: '1' }, { id: '2' }] },
  { key: 'b', items: [{ id: '2' }] },
  { key: 'c', items: [{ id: '3' }] },
];

describe('flattenGroups', () => {
  it('lists each open group heading followed by its articles', () => {
    const rows = flattenGroups(groups, () => true);
    expect(rows.map((row) => row.key)).toEqual([
      'g:a',
      'i:a:1',
      'i:a:2',
      'g:b',
      'i:b:2',
      'g:c',
      'i:c:3',
    ]);
  });

  it('gives a closed group only its heading', () => {
    const rows = flattenGroups(groups, (key) => key !== 'a');
    expect(rows.map((row) => row.key)).toEqual(['g:a', 'g:b', 'i:b:2', 'g:c', 'i:c:3']);
    expect(rows[0]).toMatchObject({ kind: 'group', open: false, count: 2 });
  });

  it('marks the last article of each group and keeps keys unique across groups', () => {
    const rows = flattenGroups(groups, () => true);
    expect(rows.filter((row) => row.kind === 'item' && row.last).map((row) => row.key)).toEqual([
      'i:a:2',
      'i:b:2',
      'i:c:3',
    ]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });
});
