import { describe, expect, it } from 'vitest';
import { MAX_BOOK_ENTRIES } from '@atlas/shared';
import { addEntries, keepExisting, moveEntry, removeEntry, sortByName } from './book-picker';

describe('choosing entries for a book', () => {
  it('adds to the end without repeats', () => {
    expect(addEntries(['a', 'b'], ['b', 'c', 'c', 'd'])).toEqual(['a', 'b', 'c', 'd']);
    expect(addEntries([], [])).toEqual([]);
  });
  it('stops at the limit', () => {
    const many = Array.from({ length: MAX_BOOK_ENTRIES + 5 }, (_, i) => `e${i}`);
    expect(addEntries([], many)).toHaveLength(MAX_BOOK_ENTRIES);
  });
  it('removes and moves entries', () => {
    expect(removeEntry(['a', 'b', 'c'], 'b')).toEqual(['a', 'c']);
    expect(moveEntry(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moveEntry(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b']);
    expect(moveEntry(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c']);
    expect(moveEntry(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c']);
    expect(moveEntry(['a', 'b'], 'zzz', 1)).toEqual(['a', 'b']);
  });
  it('drops entries that no longer exist', () => {
    expect(keepExisting(['a', 'b', 'c'], new Set(['a', 'c']))).toEqual(['a', 'c']);
  });
  it('sorts by name without regard to case', () => {
    const names: Record<string, string> = { a: 'orlo', b: 'Mira', c: 'Vesh' };
    expect(sortByName(['a', 'b', 'c'], (id) => names[id]!)).toEqual(['b', 'a', 'c']);
  });
});
